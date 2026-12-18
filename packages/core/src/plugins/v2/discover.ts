import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { PACKAGE_FILE_NAME, PACKAGE_HEADER_MAX_BYTES, PACKAGE_MAGIC, parsePackageHeader, type PackageHeader } from './container'
import { manifestApiVersion, validateManifestV2, type PluginManifestV2 } from './manifest'
import { SCRIPT_MAX_BYTES, scriptDigest } from './script'

/**
 * Quét thư mục plugins tìm plugin v2 (manifest có `apiVersion`). Plugin v1 (không có `apiVersion`)
 * do `plugins/discover.ts` lo — hai bên không giẫm lên nhau. Không throw.
 *
 * Kiểm tường minh những thứ mà nếu thiếu sẽ thành "xanh nhưng không chạy": file entry của tab, trang
 * nền, icon và script phải có thật trên đĩa; script không quá trần. Digest script đọc ở đây là để
 * so với bản đồng ý (đổi nội dung → phải duyệt lại); lúc chạy, broker đọc và so LẠI lần nữa.
 */

export interface DiscoveredPluginV2 {
  id: string
  /** Đường dẫn tuyệt đối thư mục plugin. */
  dir: string
  manifest: PluginManifestV2
  /** id script → sha256 nội dung lúc quét. */
  scriptDigests: Record<string, string>
  /** Lần sửa manifest.json (ms) — trang Plugins hiện "Cập nhật: … trước" khi không có lịch sử cài. */
  modifiedAt: number
  /**
   * Gói mã hoá (`package.ipkg`, plugin hạn chế của một nguồn): file chỉ đọc được bằng khoá nội dung
   * trong vault. false = thư mục thường.
   */
  encrypted: boolean
}

export interface InvalidPluginV2 {
  id: string
  dir: string
  errors: string[]
}

export interface DiscoverV2Result {
  valid: DiscoveredPluginV2[]
  invalid: InvalidPluginV2[]
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * Chỉ đọc phần đầu gói tới hết header (quét chạy thường xuyên, gói có thể vài chục MB). Lỗi đọc →
 * chuỗi lỗi để báo plugin hỏng, không throw.
 */
export function readPackageHeaderFile(path: string): { ok: true; header: PackageHeader } | { ok: false; error: string } {
  let fd: number | null = null
  try {
    fd = openSync(path, 'r')
    const prefix = Buffer.alloc(PACKAGE_MAGIC.length + 5)
    if (readSync(fd, prefix, 0, prefix.length, 0) !== prefix.length) return { ok: false, error: 'gói cụt' }
    const headerLength = prefix.readUInt32BE(PACKAGE_MAGIC.length + 1)
    if (headerLength > PACKAGE_HEADER_MAX_BYTES) return { ok: false, error: 'header hỏng' }
    const head = Buffer.alloc(prefix.length + headerLength)
    prefix.copy(head)
    if (readSync(fd, head, prefix.length, headerLength, prefix.length) !== headerLength) return { ok: false, error: 'gói cụt' }
    return parsePackageHeader(head)
  } catch {
    return { ok: false, error: 'không đọc được gói' }
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** Đường dẫn tương đối (đã chuẩn hoá bởi manifest) → tuyệt đối, phòng thủ thêm chuyện thoát thư mục. */
export function pluginFilePath(dir: string, rel: string): string | null {
  const base = resolve(dir)
  const full = resolve(base, ...rel.split('/'))
  return full.startsWith(base + sep) ? full : null
}

export function discoverPluginsV2(pluginsDir: string): DiscoverV2Result {
  const valid: DiscoveredPluginV2[] = []
  const invalid: InvalidPluginV2[] = []
  let names: string[]
  try {
    names = readdirSync(pluginsDir)
  } catch {
    return { valid, invalid }
  }

  for (const name of names.sort()) {
    const dir = resolve(join(pluginsDir, name))
    try {
      if (!statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    let text: string
    let modifiedAt: number
    try {
      const manifestPath = join(dir, 'manifest.json')
      text = readFileSync(manifestPath, 'utf8')
      modifiedAt = statSync(manifestPath).mtimeMs
    } catch {
      continue // không có manifest: không phải plugin v2 (v1 sẽ báo nếu là của nó)
    }
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      continue // JSON hỏng không có apiVersion để biết là của ai — v1 báo lỗi như cũ
    }
    const api = manifestApiVersion(raw)
    if (api === 1) continue
    if (api === null) {
      invalid.push({ id: name, dir, errors: ['apiVersion không hỗ trợ ở phiên bản app này'] })
      continue
    }

    const res = validateManifestV2(raw, name)
    if (!res.ok) {
      invalid.push({ id: name, dir, errors: res.errors })
      continue
    }
    const m = res.manifest

    // Gói mã hoá: danh sách file + dấu script lấy từ header (không cần khoá). manifest.json để trần
    // phải trùng từng byte với bản trong header — bản trong header là bản khoá nội dung gắn vào.
    const packagePath = join(dir, PACKAGE_FILE_NAME)
    let header: PackageHeader | null = null
    if (isFile(packagePath)) {
      const h = readPackageHeaderFile(packagePath)
      if (!h.ok) {
        invalid.push({ id: name, dir, errors: [`gói mã hoá hỏng: ${h.error}`] })
        continue
      }
      if (h.header.manifest !== text || h.header.id !== m.id || h.header.version !== m.version) {
        invalid.push({ id: name, dir, errors: ['manifest.json không khớp gói mã hoá'] })
        continue
      }
      header = h.header
    }
    const inPackage = (rel: string): boolean => {
      if (header) return header.files.some((f) => f.path === rel)
      const full = pluginFilePath(dir, rel)
      return !!full && isFile(full)
    }

    const errors: string[] = []
    const needed = [
      ...m.contributes.tabs.map((t) => t.entry),
      ...m.contributes.tabs.flatMap((t) => (t.icon?.kind === 'file' ? [t.icon.value] : [])),
      ...(m.background ? [m.background] : []),
      ...(m.icon?.kind === 'file' ? [m.icon.value] : [])
    ]
    for (const rel of needed) {
      if (!inPackage(rel)) errors.push(`thiếu file "${rel}" trong gói`)
    }
    const scriptDigests: Record<string, string> = {}
    for (const s of header ? [] : m.contributes.scripts) {
      const full = pluginFilePath(dir, s.file)
      let source: string
      try {
        if (!full) throw new Error('path')
        source = readFileSync(full, 'utf8')
      } catch {
        errors.push(`thiếu script "${s.file}"`)
        continue
      }
      if (Buffer.byteLength(source, 'utf8') > SCRIPT_MAX_BYTES) {
        errors.push(`script "${s.file}" lớn quá ${SCRIPT_MAX_BYTES / 1024} KiB`)
        continue
      }
      scriptDigests[s.id] = scriptDigest(source)
    }
    // sha256 trong header là của byte đã giải mã; lúc cài app đã kiểm script là UTF-8 chuẩn, nên
    // trùng với scriptDigest(chuỗi) mà broker tính lại lúc chạy.
    for (const s of header ? m.contributes.scripts : []) {
      const f = header!.files.find((x) => x.path === s.file)
      if (!f) errors.push(`thiếu script "${s.file}"`)
      else if (f.size > SCRIPT_MAX_BYTES) errors.push(`script "${s.file}" lớn quá ${SCRIPT_MAX_BYTES / 1024} KiB`)
      else scriptDigests[s.id] = f.sha256
    }
    if (errors.length > 0) {
      invalid.push({ id: name, dir, errors })
      continue
    }
    valid.push({ id: m.id, dir, manifest: m, scriptDigests, modifiedAt, encrypted: header !== null })
  }
  return { valid, invalid }
}
