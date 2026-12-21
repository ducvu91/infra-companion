import { semverGt } from '../registry'
import { b64urlDecode, ed25519PublicKey, unwrapContentKey, verifyEd25519 } from './distCodec'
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
/** Số nguồn đề xuất tối đa một danh mục được ghi (chỉ danh mục chính thức được app nghe theo). */
export const MAX_FEATURED_SOURCES = 8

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
  /** Giá người phát hành ghi (chữ tự do, vd "199.000đ / năm"). null = không ghi giá. */
  price: string | null
  /** Trang mua riêng của plugin này (mẫu URL, xem `buildContactUrl`); thắng `contact` của nguồn. */
  buyUrl: string | null
}

/** Nơi người mua liên hệ người phát hành để xin / mua mã kích hoạt (cấp nguồn). */
export interface CatalogContact {
  /** Mẫu URL `https:` / `mailto:`, có thể chứa {machine} {plugin} {name} {version}. */
  url: string
  /** Tên ngắn hiện trên nút (vd "Trang mua", "Email"). */
  label: string | null
}

export interface CatalogV1 {
  name: string
  key: string
  sequence: number
  issuedAt: string
  github: CatalogGithubAccess | null
  contact: CatalogContact | null
  revoked: string[]
  plugins: CatalogPluginEntry[]
  /** Entry bị bỏ và vì sao — để Marketplace báo, không im lặng mất plugin. */
  dropped: Array<{ id: string | null; errors: string[] }>
  /**
   * Nguồn của người phát hành khác mà danh mục này đề xuất. App CHỈ nghe theo trường này ở danh mục
   * chính thức (nguồn cài sẵn): nhờ đó người mới mở Market đã thấy plugin của các nguồn đó (khoá,
   * kèm nút Mua / Xin mã) mà không cần ai gửi link. Danh mục khác ghi thì bị bỏ qua.
   */
  featured: CatalogFeaturedSource[]
}

export interface CatalogFeaturedSource {
  name: string
  catalogUrl: string
  /** Khoá công khai ed25519 (base64url) của nguồn — danh mục của nguồn đó phải ký bằng khoá này. */
  key: string
}

/**
 * Đọc danh sách nguồn đề xuất. Entry sai (URL không https, khoá hỏng, trùng, hay chính là nguồn này)
 * bị bỏ riêng lẻ: trường này sai không làm hỏng cả danh mục (app cũ còn không đọc nó).
 */
export function parseFeaturedSources(raw: unknown, ownKey: string): CatalogFeaturedSource[] {
  if (!Array.isArray(raw)) return []
  const out: CatalogFeaturedSource[] = []
  const seen = new Set<string>([ownKey])
  for (const e of raw) {
    if (out.length >= MAX_FEATURED_SOURCES) break
    if (!isObj(e)) continue
    const name = optText(e.name, 80)
    const { catalogUrl, key } = e
    if (!name || !isAllowedCatalogUrl(catalogUrl) || typeof key !== 'string' || !ed25519PublicKey(key) || seen.has(key)) continue
    seen.add(key)
    out.push({ name, catalogUrl, key })
  }
  return out
}

export type CatalogError = 'json' | 'format' | 'signature' | 'key' | 'version'
export type CatalogResult = { ok: true; catalog: CatalogV1 } | { ok: false; error: CatalogError; detail?: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const optText = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : null)

// ---------------------------------------------------------------------------------------------
// Liên hệ / mua (docs/PLUGIN-V2.md, mục "Mua / xin mã"). App KHÔNG xử lý thanh toán: nó chỉ đưa
// người mua tới đúng trang của người phát hành, kèm mã máy. Mở link bằng `shell.openExternal` nên
// chỉ nhận đúng hai scheme an toàn — scheme khác (file:, smb:, scheme của app khác…) có thể chạy
// chương trình trên máy người dùng.
// ---------------------------------------------------------------------------------------------

/** Mẫu URL trong danh mục (trước khi thay chỗ trống). */
export const CONTACT_URL_MAX = 500
/** URL cuối sau khi thay: tên plugin dài có dấu mã hoá ra gấp nhiều lần, nên trần rộng hơn mẫu. */
export const CONTACT_FINAL_URL_MAX = 2000
export const CONTACT_LABEL_MAX = 40
export const PRICE_MAX = 40
export const CONTACT_PLACEHOLDERS = ['machine', 'plugin', 'name', 'version'] as const
export type ContactPlaceholder = (typeof CONTACT_PLACEHOLDERS)[number]

const PLACEHOLDER_RE = /\{(machine|plugin|name|version)\}/g
/**
 * Ký tự điều khiển, khoảng trắng vô hình, ký tự đổi chiều chữ (bidi): làm chữ / URL hiện ra khác
 * thứ thật sự có (vd đảo đuôi tên miền trên hộp xem trước). Gặp là bỏ cả trường.
 */
const UNSAFE_TEXT_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/
/** Trong URL thêm cả khoảng trắng thường: trình phân tích URL tự bỏ / mã hoá, nên mẫu phải viết sẵn %20. */
const UNSAFE_URL_RE = /[\s\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/

/** Chữ ngắn người phát hành ghi (giá, tên nút): sai thì null, không cắt bớt (cắt giá là đổi nghĩa giá). */
export function cleanCatalogText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  if (s === '' || s.length > max || UNSAFE_TEXT_RE.test(s)) return null
  return s
}

/** URL đã thay xong → dạng chuẩn để mở, hoặc null nếu không được phép mở. */
function finalContactUrl(text: string): string | null {
  let u: URL
  try {
    u = new URL(text)
  } catch {
    return null
  }
  if (u.protocol === 'https:') {
    // `https://example.com@evil.example/`: chữ trước @ là user, máy thật là phần sau
    if (u.username || u.password || !u.hostname) return null
  } else if (u.protocol === 'mailto:') {
    if (!u.pathname.includes('@')) return null
  } else return null
  // href = dạng chuẩn (tên miền quốc tế → punycode): hộp xem trước hiện đúng thứ sẽ mở
  return u.href.length <= CONTACT_FINAL_URL_MAX ? u.href : null
}

/**
 * Mẫu URL liên hệ hợp lệ: `https:` (không user:pass) hoặc `mailto:` (có địa chỉ), ≤ 500 ký tự, không
 * khoảng trắng / ký tự vô hình, chỉ các chỗ trống {machine} {plugin} {name} {version}. Ngoặc nhọn lẻ
 * (gõ sai tên chỗ trống) → sai, để người phát hành biết ngay thay vì người mua nhận link hỏng.
 */
export function isValidContactUrl(template: unknown): template is string {
  if (typeof template !== 'string' || template.length === 0 || template.length > CONTACT_URL_MAX) return false
  if (UNSAFE_URL_RE.test(template)) return false
  if (/[{}]/.test(template.replace(PLACEHOLDER_RE, ''))) return false
  return finalContactUrl(template.replace(PLACEHOLDER_RE, 'x')) !== null
}

/**
 * URL cuối từ mẫu: mỗi chỗ trống thay bằng giá trị đã `encodeURIComponent` (không chèn được `/`, `@`,
 * `?`, `#` để đổi máy đích), thiếu giá trị thì để rỗng. Chỉ nhận đúng 4 giá trị này: mã kích hoạt,
 * token… không bao giờ đi vào URL. null = mẫu sai hoặc URL cuối không được phép mở.
 */
export function buildContactUrl(template: string, values: Partial<Record<ContactPlaceholder, string | null>>): string | null {
  if (!isValidContactUrl(template)) return null
  const filled = template.replace(PLACEHOLDER_RE, (_m, key: ContactPlaceholder) => encodeURIComponent(values[key] ?? ''))
  return finalContactUrl(filled)
}

function parseContact(raw: unknown): CatalogContact | null {
  if (!isObj(raw) || !isValidContactUrl(raw.url)) return null
  return { url: raw.url, label: cleanCatalogText(raw.label, CONTACT_LABEL_MAX) }
}

export type ContactError = 'not-found' | 'no-link' | 'invalid-url'

export interface ResolvedContact {
  url: string
  scheme: 'https' | 'mailto'
  /** `buy` khi plugin có giá (nút "Mua"), còn lại `contact` (nút "Xin mã"). */
  kind: 'buy' | 'contact'
  label: string | null
  price: string | null
}

/**
 * Link liên hệ cho một plugin (hoặc cho cả nguồn khi `pluginId` = null): `buyUrl` của plugin thắng
 * `contact` của nguồn. Dựng từ danh mục ĐÃ KIỂM CHỮ KÝ — main không bao giờ nhận URL từ renderer.
 * Ở cấp nguồn, {plugin} {name} {version} để rỗng.
 */
export function resolveContact(catalog: CatalogV1 | null, pluginId: string | null, machine: string | null): ({ ok: true } & ResolvedContact) | { ok: false; error: ContactError } {
  if (!catalog) return { ok: false, error: 'not-found' }
  const entry = pluginId === null ? null : (catalog.plugins.find((p) => p.id === pluginId) ?? null)
  if (pluginId !== null && !entry) return { ok: false, error: 'not-found' }
  const template = entry?.buyUrl ?? catalog.contact?.url ?? null
  if (!template) return { ok: false, error: 'no-link' }
  const url = buildContactUrl(template, { machine, plugin: entry?.id ?? null, name: entry?.name ?? null, version: entry?.version ?? null })
  if (!url) return { ok: false, error: 'invalid-url' }
  return {
    ok: true,
    url,
    scheme: url.startsWith('mailto:') ? 'mailto' : 'https',
    kind: entry?.price ? 'buy' : 'contact',
    label: entry?.buyUrl ? null : (catalog.contact?.label ?? null),
    price: entry?.price ?? null
  }
}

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
      keys,
      // Tuỳ chọn, app cũ bỏ qua. Sai thì chỉ mất trường đó: plugin vẫn hiện và cài được
      price: cleanCatalogText(raw.price, PRICE_MAX),
      buyUrl: isValidContactUrl(raw.buyUrl) ? raw.buyUrl : null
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
      // Liên hệ sai chỉ mất nút liên hệ, không mất cả nguồn (khác `github`: sai thì cài không được)
      contact: parseContact(p.contact),
      revoked,
      plugins,
      dropped,
      featured: parseFeaturedSources(p.featured, expectedKey)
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
