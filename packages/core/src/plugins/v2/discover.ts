import { createHash } from 'node:crypto'
import { closeSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { THEME_ASSET_EXTENSIONS, assetExtension, normalizeAssetPath } from './assets'
import { PACKAGE_FILE_NAME, PACKAGE_HEADER_MAX_BYTES, PACKAGE_MAGIC, parsePackageHeader, type PackageHeader } from './container'
import { manifestApiVersion, validateManifestV2, type PluginManifestV2, type PluginThemeV2 } from './manifest'
import { SCRIPT_MAX_BYTES, scriptDigest } from './script'
import { THEME_SCOPE_MAX_BYTES, THEME_SCOPE_MAX_FILES, THEME_STYLE_MAX_BYTES, themeDigest, themeScopeDir, themeScopeFiles, type ThemeFileEntry } from './theme'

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
  /**
   * id theme → mọi file trang app được nạp cho theme đó (CSS, font, ảnh) kèm sha256 lúc quét. Main
   * so lại sha256 lúc phục vụ: trang app chỉ bao giờ nhận đúng byte đã ghim.
   */
  themeFiles: Record<string, ThemeFileEntry[]>
  /** id theme → `themeDigest(themeFiles[id])`, so với bản đồng ý như digest script. */
  themeDigests: Record<string, string>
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

/**
 * File CSS / font / ảnh trong thư mục `sub` của plugin (đệ quy, đường dẫn tương đối kiểu
 * `theme/a.css`). Chỉ lấy tên hợp lệ theo `normalizeAssetPath` (không file ẩn, tối đa 4 cấp), bỏ
 * symlink trỏ ra ngoài thư mục plugin — đúng tập scheme `infra-plugin:` chịu phục vụ. Ngừng khi đã
 * quá `limit` file (người gọi báo lỗi quá trần, không ghim thiếu).
 */
function listPlainFiles(dir: string, sub: string, limit: number): string[] {
  const out: string[] = []
  let base: string
  try {
    base = realpathSync(dir)
  } catch {
    return out
  }
  const walk = (rel: string): void => {
    let entries: string[]
    try {
      entries = readdirSync(join(dir, ...rel.split('/').filter(Boolean)))
    } catch {
      return
    }
    for (const name of entries.sort()) {
      if (out.length > limit) return
      const path = `${rel}${name}`
      if (normalizeAssetPath(path) !== path) continue
      const full = join(dir, ...path.split('/'))
      let st
      try {
        st = statSync(full)
        if (!realpathSync(full).startsWith(base + sep)) continue
      } catch {
        continue
      }
      if (st.isDirectory()) walk(`${path}/`)
      else if (st.isFile() && (THEME_ASSET_EXTENSIONS as readonly string[]).includes(assetExtension(path))) out.push(path)
    }
  }
  walk(sub)
  return out
}

type ThemeScan = { ok: true; files: ThemeFileEntry[] } | { ok: false; error: string }

/**
 * Mọi file thuộc một theme kèm sha256. Gói mã hoá: lấy từ header (sha256 của byte đã giải mã, kiểm
 * lúc cài). Thư mục thường: đọc từng file. Quá trần → lỗi, plugin không nạp (tốt hơn là ghim thiếu).
 */
function scanTheme(dir: string, theme: PluginThemeV2, header: PackageHeader | null): ThemeScan {
  const scope = themeScopeDir(theme.style)
  const listed = header ? header.files.map((f) => f.path) : [...listPlainFiles(dir, scope, THEME_SCOPE_MAX_FILES), ...(theme.preview ? [theme.preview] : [])]
  const paths = themeScopeFiles(theme, listed)
  if (paths.length > THEME_SCOPE_MAX_FILES) return { ok: false, error: `theme "${theme.id}" có quá ${THEME_SCOPE_MAX_FILES} file trong thư mục "${scope || '.'}"` }
  const files: ThemeFileEntry[] = []
  let total = 0
  for (const path of paths) {
    let entry: ThemeFileEntry
    if (header) {
      const f = header.files.find((x) => x.path === path)!
      entry = { path, size: f.size, sha256: f.sha256 }
    } else {
      const full = pluginFilePath(dir, path)
      let data: Buffer
      try {
        if (!full) throw new Error('path')
        data = readFileSync(full)
      } catch {
        if (path === theme.preview) continue // báo thiếu ở bước kiểm file cần có
        return { ok: false, error: `không đọc được "${path}" của theme "${theme.id}"` }
      }
      entry = { path, size: data.length, sha256: createHash('sha256').update(data).digest('hex') }
    }
    if (assetExtension(path) === '.css' && entry.size > THEME_STYLE_MAX_BYTES) {
      return { ok: false, error: `CSS "${path}" lớn quá ${THEME_STYLE_MAX_BYTES / 1024} KiB` }
    }
    total += entry.size
    if (total > THEME_SCOPE_MAX_BYTES) return { ok: false, error: `theme "${theme.id}" lớn quá ${THEME_SCOPE_MAX_BYTES / 1024 / 1024} MiB` }
    files.push(entry)
  }
  return { ok: true, files }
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
      ...(m.icon?.kind === 'file' ? [m.icon.value] : []),
      ...m.contributes.themes.flatMap((t) => [t.style, ...(t.preview ? [t.preview] : [])])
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
    const themeFiles: Record<string, ThemeFileEntry[]> = {}
    const themeDigests: Record<string, string> = {}
    if (errors.length === 0) {
      for (const t of m.contributes.themes) {
        const scanned = scanTheme(dir, t, header)
        if (!scanned.ok) {
          errors.push(scanned.error)
          continue
        }
        themeFiles[t.id] = scanned.files
        themeDigests[t.id] = themeDigest(scanned.files)
      }
    }
    if (errors.length > 0) {
      invalid.push({ id: name, dir, errors })
      continue
    }
    valid.push({ id: m.id, dir, manifest: m, scriptDigests, themeFiles, themeDigests, modifiedAt, encrypted: header !== null })
  }
  return { valid, invalid }
}
