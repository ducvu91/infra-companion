import { semverGt } from '../registry'
import { b64urlDecode, unwrapContentKey, verifyEd25519 } from './distCodec'
import { isAllowedCatalogUrl, type LicenseV1 } from './license'
import { PLUGIN_CATEGORIES, PLUGIN_PERMISSIONS, parsePluginTags, type PluginCategory, type PluginPermission } from './manifest'

/**
 * Danh mục plugin của một nguồn (docs/PLUGIN-V2.md, mục "Phân phối"). Dùng chung cho Marketplace
 * chính thức và nguồn riêng của bất kỳ người phát hành nào.
 *
 * File `catalog.json` = `{ format, payload, signature }`: `payload` là CHUỖI JSON, chữ ký ed25519
 * phủ đúng các byte đó (không phải chuẩn hoá JSON — hai bên khỏi phải thống nhất cách in JSON).
 *
 * Khác registry v1: entry hỏng (vd của bản app mới hơn) chỉ bị bỏ riêng entry đó; chữ ký sai, khoá
 * khác nguồn hay `sequence` lùi thì bỏ CẢ danh mục — đó là dấu hiệu danh mục bị thay.
 */

export const CATALOG_FORMAT = 'infra-plugin-catalog'
const CATALOG_SIGNING_PREFIX = 'infra-plugin-catalog-v1\n'
export const CATALOG_MAX_BYTES = 2 * 1024 * 1024
export const PACKAGE_MAX_BYTES = 64 * 1024 * 1024
const MAX_PLUGINS = 500
const MAX_KEYS_PER_PLUGIN = 5000
const MAX_REVOKED = 10000

const PLUGIN_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?$/
const SHA256_RE = /^[0-9a-f]{64}$/
const LICENSE_ID_RE = /^[0-9A-Z]{8,26}$/
const GITHUB_REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/
const TOKEN_RE = /^[A-Za-z0-9._-]{1,64}$/

export type CatalogAccess = 'public' | 'restricted'

/** Người có quyền đọc repo GitHub riêng này được dùng plugin hạn chế (đăng nhập GitHub trong app). */
export interface CatalogGithubAccess {
  repo: string
  /** Client ID của GitHub App (công khai — device flow không cần client secret). */
  clientId: string
  /** Release trong repo riêng chứa file khoá nội dung `<id>-<version>.ck`. */
  keysTag: string
}

export interface CatalogPluginEntry {
  id: string
  name: string
  version: string
  description: string | null
  author: string | null
  category: PluginCategory
  tags: string[]
  permissions: PluginPermission[]
  minAppVersion: string | null
  access: CatalogAccess
  package: { url: string; sha256: string; size: number }
  /** `public`: khoá nội dung để trần (gói công khai, mã hoá chỉ để dùng chung một định dạng). */
  ck: string | null
  /** `restricted`: mã giấy phép → khoá nội dung đã bọc bằng khoá của giấy phép đó. */
  keys: Record<string, string>
}

export interface CatalogV1 {
  name: string
  key: string
  sequence: number
  issuedAt: string
  github: CatalogGithubAccess | null
  revoked: string[]
  plugins: CatalogPluginEntry[]
  /** Entry bị bỏ và vì sao — để Marketplace báo, không im lặng mất plugin. */
  dropped: Array<{ id: string | null; errors: string[] }>
}

export type CatalogError = 'json' | 'format' | 'signature' | 'key' | 'version'
export type CatalogResult = { ok: true; catalog: CatalogV1 } | { ok: false; error: CatalogError; detail?: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const optText = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null)

function parseGithub(raw: unknown): CatalogGithubAccess | null | 'bad' {
  if (raw === undefined || raw === null) return null
  if (!isObj(raw)) return 'bad'
  const { repo, clientId, keysTag } = raw
  if (typeof repo !== 'string' || !GITHUB_REPO_RE.test(repo)) return 'bad'
  if (typeof clientId !== 'string' || !TOKEN_RE.test(clientId)) return 'bad'
  if (typeof keysTag !== 'string' || !TOKEN_RE.test(keysTag)) return 'bad'
  return { repo, clientId, keysTag }
}

function parseEntry(raw: unknown): { ok: true; entry: CatalogPluginEntry } | { ok: false; id: string | null; errors: string[] } {
  if (!isObj(raw)) return { ok: false, id: null, errors: ['entry không phải object'] }
  const errors: string[] = []
  const id = typeof raw.id === 'string' && raw.id.length <= 64 && PLUGIN_ID_RE.test(raw.id) ? raw.id : null
  if (!id) errors.push('id không hợp lệ')
  const name = optText(raw.name, 80)
  if (!name) errors.push('thiếu name')
  const version = typeof raw.version === 'string' && SEMVER_RE.test(raw.version) ? raw.version : null
  if (!version) errors.push('version phải đúng semver')
  const minAppVersion = raw.minAppVersion === undefined || raw.minAppVersion === null ? null : raw.minAppVersion
  if (minAppVersion !== null && (typeof minAppVersion !== 'string' || !SEMVER_RE.test(minAppVersion))) errors.push('minAppVersion sai')
  const category = (PLUGIN_CATEGORIES as readonly unknown[]).includes(raw.category) ? (raw.category as PluginCategory) : 'other'
  const tags = parsePluginTags(raw.tags, 'tags', errors)
  const perms = raw.permissions
  let permissions: PluginPermission[] = []
  if (!Array.isArray(perms) || !perms.every((p) => (PLUGIN_PERMISSIONS as readonly unknown[]).includes(p))) {
    // Quyền lạ (của app mới hơn): không cài được ở app này — bỏ entry thay vì hiện thiếu quyền
    errors.push('permissions có quyền app này không biết')
  } else permissions = [...new Set(perms as PluginPermission[])]

  const access = raw.access === 'public' || raw.access === 'restricted' ? raw.access : null
  if (!access) errors.push('access phải là public hoặc restricted')
  const pkg = raw.package
  let packageInfo: CatalogPluginEntry['package'] | null = null
  if (!isObj(pkg)) errors.push('thiếu package')
  else {
    const { url, sha256, size } = pkg
    if (!isAllowedCatalogUrl(url)) errors.push('package.url phải là https')
    else if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) errors.push('package.sha256 sai')
    else if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > PACKAGE_MAX_BYTES) errors.push('package.size sai')
    else packageInfo = { url, sha256, size }
  }

  let ck: string | null = null
  const keys: Record<string, string> = {}
  if (access === 'public') {
    const raw32 = b64urlDecode(raw.ck)
    if (!raw32 || raw32.length !== 32) errors.push('gói công khai thiếu ck')
    else ck = raw.ck as string
  } else if (access === 'restricted') {
    const k = raw.keys ?? {}
    if (!isObj(k)) errors.push('keys phải là object')
    else {
      const entries = Object.entries(k)
      if (entries.length > MAX_KEYS_PER_PLUGIN) errors.push('keys quá nhiều')
      for (const [lid, wrapped] of entries) {
        if (LICENSE_ID_RE.test(lid) && typeof wrapped === 'string' && wrapped.length <= 128) keys[lid] = wrapped
      }
    }
  }

  if (errors.length > 0 || !id || !name || !version || !access || !packageInfo) return { ok: false, id, errors }
  return {
    ok: true,
    entry: {
      id,
      name,
      version,
      description: optText(raw.description, 400),
      author: optText(raw.author, 80),
      category,
      tags,
      permissions,
      minAppVersion: minAppVersion as string | null,
      access,
      package: packageInfo,
      ck,
      keys
    }
  }
}

/**
 * Đọc + kiểm `catalog.json` của nguồn có khoá `expectedKey`. Không throw.
 * `minSequence`: số `sequence` cao nhất đã từng thấy của nguồn này — danh mục lùi lại bị từ chối
 * (chống đưa lại danh mục cũ còn chứa giấy phép đã thu hồi).
 */
export function parseCatalog(text: string, expectedKey: string, minSequence = 0): CatalogResult {
  if (text.length > CATALOG_MAX_BYTES) return { ok: false, error: 'format', detail: 'quá lớn' }
  let envelope: unknown
  try {
    envelope = JSON.parse(text)
  } catch {
    return { ok: false, error: 'json' }
  }
  if (!isObj(envelope) || envelope.format !== CATALOG_FORMAT || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') {
    return { ok: false, error: 'format' }
  }
  if (!verifyEd25519(expectedKey, Buffer.from(CATALOG_SIGNING_PREFIX + envelope.payload, 'utf8'), envelope.signature)) {
    return { ok: false, error: 'signature' }
  }
  let p: unknown
  try {
    p = JSON.parse(envelope.payload)
  } catch {
    return { ok: false, error: 'json' }
  }
  if (!isObj(p) || p.version !== 1) return { ok: false, error: 'format', detail: 'version' }
  if (p.key !== expectedKey) return { ok: false, error: 'key' }
  const name = optText(p.name, 80)
  const sequence = p.sequence
  if (!name || typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 0) return { ok: false, error: 'format' }
  if (sequence < minSequence) return { ok: false, error: 'version', detail: `${sequence} < ${minSequence}` }
  const github = parseGithub(p.github)
  if (github === 'bad') return { ok: false, error: 'format', detail: 'github' }
  const revoked = Array.isArray(p.revoked) ? p.revoked.filter((x): x is string => typeof x === 'string' && LICENSE_ID_RE.test(x)).slice(0, MAX_REVOKED) : []
  if (!Array.isArray(p.plugins) || p.plugins.length > MAX_PLUGINS) return { ok: false, error: 'format', detail: 'plugins' }

  const plugins: CatalogPluginEntry[] = []
  const dropped: CatalogV1['dropped'] = []
  const seen = new Set<string>()
  for (const raw of p.plugins) {
    const r = parseEntry(raw)
    if (!r.ok) dropped.push({ id: r.id, errors: r.errors })
    else if (seen.has(r.entry.id)) dropped.push({ id: r.entry.id, errors: ['id trùng'] })
    else {
      seen.add(r.entry.id)
      plugins.push(r.entry)
    }
  }
  return {
    ok: true,
    catalog: {
      name,
      key: expectedKey,
      sequence,
      issuedAt: typeof p.issuedAt === 'string' ? p.issuedAt.slice(0, 40) : '',
      github,
      revoked,
      plugins,
      dropped
    }
  }
}

/**
 * Khoá nội dung (CK) của bản plugin trong danh mục, mở bằng giấy phép (nếu là plugin hạn chế).
 * null = giấy phép này không có bản bọc cho bản đó (chưa được cấp, hoặc người phát hành chưa đăng
 * lại danh mục sau khi cấp mã).
 */
export function contentKeyFromCatalog(entry: CatalogPluginEntry, license: LicenseV1 | null): Buffer | null {
  if (entry.access === 'public') {
    const ck = b64urlDecode(entry.ck)
    return ck && ck.length === 32 ? ck : null
  }
  if (!license) return null
  const wrapped = entry.keys[license.lid]
  if (!wrapped) return null
  return unwrapContentKey(license.licenseKey, wrapped, entry.id, entry.version, license.lid)
}

/** Bản trong danh mục mới hơn bản đang cài? */
export function catalogHasUpdate(entry: Pick<CatalogPluginEntry, 'version'>, installedVersion: string): boolean {
  return semverGt(entry.version, installedVersion)
}

/** Tên file khoá nội dung trong release riêng (đường GitHub). */
export function contentKeyAssetName(pluginId: string, version: string): string {
  return `${pluginId}-${version}.ck`
}
