import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from 'node:crypto'
import { safeUrl } from '../registry'
import { isPackageFile, normalizeAssetPath } from './assets'
import { PLUGIN_CATEGORIES, PLUGIN_PERMISSIONS, parsePluginTags, type PluginCategory, type PluginManifestV2, type PluginPermission } from './manifest'

/**
 * Registry plugin v2: file RIÊNG (`registry/plugins-v2.json`). App cũ đọc `plugins.json` và loại
 * CẢ registry khi gặp một entry lạ, nên plugin v2 không được trộn vào file cũ.
 *
 * Khác v1:
 *  - file có thư mục con, đuôi theo danh sách cho phép của gói v2, tối đa 64 file;
 *  - entry lỗi chỉ bị bỏ RIÊNG nó (registry có plugin của nhiều người, một entry hỏng không được
 *    làm mất cả marketplace) — lỗi trả về để log;
 *  - chữ ký dùng tiền tố `infra-plugin-v2` → chữ ký v1 không dùng lại được cho v2 và ngược lại.
 */

export interface RegistryFileV2 {
  path: string
  url: string
  sha256: string
}

export interface RegistryPluginEntryV2 {
  id: string
  name: string
  version: string
  apiVersion: 2
  description: string | null
  author: string | null
  category: PluginCategory
  tags: string[]
  /** Hiện cho người dùng TRƯỚC khi cài; lúc cài phải khớp manifest đã tải (`entryMatchesManifest`). */
  permissions: PluginPermission[]
  minAppVersion: string | null
  files: RegistryFileV2[]
  signature: string | null
}

export type RegistryV2Result = { ok: true; plugins: RegistryPluginEntryV2[]; errors: string[] } | { ok: false; errors: string[] }

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?$/
const PLAIN_SEMVER_RE = /^\d+\.\d+\.\d+$/
const SHA256_RE = /^[0-9a-f]{64}$/
const SIGNATURE_RE = /^[A-Za-z0-9+/]{80,100}={0,2}$/
export const REGISTRY_V2_MAX_FILES = 64

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function parseEntry(raw: unknown, where: string): { entry: RegistryPluginEntryV2 } | { error: string } {
  if (!isObject(raw)) return { error: `${where} phải là object` }
  const id = raw.id
  if (typeof id !== 'string' || !ID_RE.test(id) || id.length > 64) return { error: `${where}.id phải là kebab-case, tối đa 64 ký tự` }
  const at = `${where} ("${id}")`
  if (raw.apiVersion !== 2) return { error: `${at}.apiVersion phải là 2` }
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (name === '' || name.length > 100) return { error: `${at}.name phải là chuỗi không rỗng, tối đa 100 ký tự` }
  if (typeof raw.version !== 'string' || !SEMVER_RE.test(raw.version)) return { error: `${at}.version phải đúng semver` }
  const description = typeof raw.description === 'string' ? raw.description.slice(0, 1000) : null
  const author = typeof raw.author === 'string' ? raw.author.slice(0, 100) : null
  const category = (PLUGIN_CATEGORIES as readonly unknown[]).includes(raw.category) ? (raw.category as PluginCategory) : 'other'
  const tagErrors: string[] = []
  const tags = parsePluginTags(raw.tags, `${at}.tags`, tagErrors)
  if (tagErrors.length > 0) return { error: tagErrors[0]! }

  if (!Array.isArray(raw.permissions)) return { error: `${at}.permissions phải là mảng` }
  const permissions: PluginPermission[] = []
  for (const p of raw.permissions) {
    if (!(PLUGIN_PERMISSIONS as readonly unknown[]).includes(p)) return { error: `${at}: quyền "${String(p)}" không hỗ trợ` }
    if (!permissions.includes(p as PluginPermission)) permissions.push(p as PluginPermission)
  }

  let minAppVersion: string | null = null
  if (raw.minAppVersion !== undefined && raw.minAppVersion !== null) {
    if (typeof raw.minAppVersion !== 'string' || !PLAIN_SEMVER_RE.test(raw.minAppVersion)) return { error: `${at}.minAppVersion phải dạng X.Y.Z` }
    minAppVersion = raw.minAppVersion
  }

  if (!Array.isArray(raw.files) || raw.files.length === 0 || raw.files.length > REGISTRY_V2_MAX_FILES) {
    return { error: `${at}.files phải là mảng 1–${REGISTRY_V2_MAX_FILES} file` }
  }
  const files: RegistryFileV2[] = []
  const seen = new Set<string>()
  for (const [i, f] of raw.files.entries()) {
    const fw = `${at}.files[${i}]`
    if (!isObject(f)) return { error: `${fw} phải là object` }
    const path = normalizeAssetPath(f.path)
    if (!path || !isPackageFile(path)) return { error: `${fw}.path không hợp lệ hoặc đuôi file không được phép` }
    // So không phân biệt hoa thường: trên Windows `Index.html` và `index.html` là một file
    const key = path.toLowerCase()
    if (seen.has(key)) return { error: `${fw}.path trùng: "${path}"` }
    seen.add(key)
    if (typeof f.url !== 'string' || !safeUrl(f.url)) return { error: `${fw}.url phải là https (hoặc http://localhost khi dev)` }
    const sha = typeof f.sha256 === 'string' ? f.sha256.toLowerCase() : ''
    if (!SHA256_RE.test(sha)) return { error: `${fw}.sha256 phải là hex 64 ký tự` }
    files.push({ path, url: f.url, sha256: sha })
  }
  if (!seen.has('manifest.json')) return { error: `${at}.files phải chứa manifest.json ở gốc gói` }

  let signature: string | null = null
  if (raw.signature !== undefined && raw.signature !== null) {
    if (typeof raw.signature !== 'string' || !SIGNATURE_RE.test(raw.signature)) return { error: `${at}.signature phải là chữ ký ed25519 base64` }
    signature = raw.signature
  }

  return {
    entry: { id, name, version: raw.version, apiVersion: 2, description, author, category, tags, permissions, minAppVersion, files, signature }
  }
}

/** Validate registry v2. Chỉ lỗi ở cấp file (không phải object, sai version) mới làm hỏng cả registry. */
export function validateRegistryV2(raw: unknown): RegistryV2Result {
  if (!isObject(raw)) return { ok: false, errors: ['registry phải là một object JSON'] }
  if (raw.version !== 2) return { ok: false, errors: ['registry.version phải là 2'] }
  if (!Array.isArray(raw.plugins)) return { ok: false, errors: ['registry.plugins phải là mảng'] }
  const plugins: RegistryPluginEntryV2[] = []
  const errors: string[] = []
  const ids = new Set<string>()
  raw.plugins.forEach((item, i) => {
    const res = parseEntry(item, `plugins[${i}]`)
    if ('error' in res) {
      errors.push(res.error)
      return
    }
    // Trùng id: giữ entry đầu, bỏ entry sau — không để một entry đến sau thay được plugin đã có
    if (ids.has(res.entry.id)) {
      errors.push(`plugins[${i}]: id trùng "${res.entry.id}", bỏ entry này`)
      return
    }
    ids.add(res.entry.id)
    plugins.push(res.entry)
  })
  return { ok: true, plugins, errors }
}

export function parseRegistryV2(text: string): RegistryV2Result {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    return { ok: false, errors: [`registry không phải JSON hợp lệ: ${(e as Error).message}`] }
  }
  return validateRegistryV2(raw)
}

type SignableV2 = Pick<RegistryPluginEntryV2, 'id' | 'version' | 'files'>

/**
 * Payload canonical đem ký: `infra-plugin-v2 \n id \n version \n path:sha256…` (theo path tăng dần,
 * so từng byte), không newline cuối. Quyền không cần nằm trong payload: chúng nằm trong
 * manifest.json, mà sha256 của manifest.json đã được ký.
 */
export function pluginSigningPayloadV2(entry: SignableV2): Buffer {
  const files = [...entry.files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const lines = ['infra-plugin-v2', entry.id, entry.version, ...files.map((f) => `${f.path}:${f.sha256}`)]
  return Buffer.from(lines.join('\n'), 'utf8')
}

/** Ký entry → base64. Throw nếu PEM sai — chỉ dùng phía người duy trì registry và test. */
export function signPluginEntryV2(entry: SignableV2, privateKeyPem: string): string {
  return cryptoSign(null, pluginSigningPayloadV2(entry), createPrivateKey(privateKeyPem)).toString('base64')
}

/** Verify chữ ký. Không throw: thiếu chữ ký, PEM hỏng, chữ ký sai → false. */
export function verifyPluginEntryV2(entry: RegistryPluginEntryV2, publicKeyPem: string): boolean {
  if (!entry.signature) return false
  try {
    return cryptoVerify(null, pluginSigningPayloadV2(entry), createPublicKey(publicKeyPem), Buffer.from(entry.signature, 'base64'))
  } catch {
    return false
  }
}

/**
 * Lúc cài: manifest vừa tải (sha256 đã khớp) có đúng là thứ người dùng đã thấy trong registry
 * không. Người dùng đồng ý dựa trên danh sách quyền hiện trong registry, nên lệch quyền là DỪNG cài.
 */
export function entryMatchesManifest(entry: RegistryPluginEntryV2, manifest: PluginManifestV2): string[] {
  const errors: string[] = []
  if (manifest.id !== entry.id) errors.push(`id lệch: registry "${entry.id}" ≠ manifest "${manifest.id}"`)
  if (manifest.version !== entry.version) errors.push(`version lệch: registry ${entry.version} ≠ manifest ${manifest.version}`)
  const a = [...entry.permissions].sort()
  const b = [...manifest.permissions].sort()
  if (a.length !== b.length || a.some((p, i) => p !== b[i])) {
    errors.push(`quyền lệch: registry [${a.join(', ')}] ≠ manifest [${b.join(', ')}]`)
  }
  const paths = new Set(entry.files.map((f) => f.path))
  const needed = [
    ...manifest.contributes.tabs.map((t) => t.entry),
    ...manifest.contributes.tabs.flatMap((t) => (t.icon?.kind === 'file' ? [t.icon.value] : [])),
    ...manifest.contributes.scripts.map((s) => s.file),
    ...(manifest.background ? [manifest.background] : []),
    ...(manifest.icon?.kind === 'file' ? [manifest.icon.value] : [])
  ]
  for (const p of needed) if (!paths.has(p)) errors.push(`manifest cần "${p}" nhưng registry không có file này`)
  return errors
}
