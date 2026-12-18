import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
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
    const errors: string[] = []
    const needed = [
      ...m.contributes.tabs.map((t) => t.entry),
      ...m.contributes.tabs.flatMap((t) => (t.icon?.kind === 'file' ? [t.icon.value] : [])),
      ...(m.background ? [m.background] : []),
      ...(m.icon?.kind === 'file' ? [m.icon.value] : [])
    ]
    for (const rel of needed) {
      const full = pluginFilePath(dir, rel)
      if (!full || !isFile(full)) errors.push(`thiếu file "${rel}" trong gói`)
    }
    const scriptDigests: Record<string, string> = {}
    for (const s of m.contributes.scripts) {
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
    if (errors.length > 0) {
      invalid.push({ id: name, dir, errors })
      continue
    }
    valid.push({ id: m.id, dir, manifest: m, scriptDigests, modifiedAt })
  }
  return { valid, invalid }
}
