import { createHash } from 'node:crypto'
import { b64urlDecode, crockford32, ed25519PublicKey, groupCode, keyFingerprint, normalizeGroupedCode, verifyEd25519 } from './distCodec'

/**
 * Nguồn plugin riêng: mã máy, mã kích hoạt, link nguồn (docs/PLUGIN-V2.md, mục "Phân phối").
 *
 * - **Link nguồn** `IPS1.…`: địa chỉ danh mục + khoá công khai của người phát hành. Không bí mật —
 *   chỉ cho app biết danh mục ở đâu và chữ ký nào là thật. Plugin hạn chế trong đó vẫn khoá.
 * - **Mã kích hoạt** `IPL1.<payload>.<chữ ký>`: người phát hành ký, gắn với MỘT mã máy, mang theo
 *   khoá giấy phép (LK) để mở khoá nội dung của các plugin được cấp. Là bí mật của người được cấp.
 *
 * Giới hạn (đã nói rõ với người phát hành): không có server, nên kiểm "đúng máy" là app kiểm. Người
 * được cấp mà biết lập trình vẫn trích được plugin đã giải mã; mã kích hoạt chặn việc chia sẻ thông
 * thường (gửi mã / chép thư mục plugin sang máy khác), không chặn được người cố tình.
 */

export const SOURCE_LINK_PREFIX = 'IPS1.'
export const LICENSE_CODE_PREFIX = 'IPL1.'
const LICENSE_SIGNING_PREFIX = 'infra-license-v1\n'
const MACHINE_SALT = 'infra-companion/machine/v1\n'

const PLUGIN_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const LICENSE_ID_RE = /^[0-9A-Z]{8,26}$/
const MACHINE_RE = /^[0-9A-Z]{16}$/
const MAX_CODE_LENGTH = 4096
const MAX_URL_LENGTH = 512
const MAX_NAME_LENGTH = 80
const MAX_LICENSE_PLUGINS = 50

/**
 * Mã máy từ định danh thô của hệ điều hành (Windows MachineGuid, macOS IOPlatformUUID, Linux
 * machine-id). Băm kèm muối riêng của app rồi chỉ giữ 80 bit: không lộ định danh gốc, đủ để hai máy
 * không trùng. Cài lại Windows → MachineGuid đổi → mã máy đổi (người phát hành cấp mã mới).
 */
export function machineCodeFromRaw(rawId: string): string {
  const digest = createHash('sha256').update(MACHINE_SALT + rawId.trim().toLowerCase(), 'utf8').digest()
  return groupCode(crockford32(digest.subarray(0, 10)))
}

/** "abcd efgh-…" người dùng gõ lại → dạng so được. Sai dạng → null. */
export function normalizeMachineCode(text: unknown): string | null {
  if (typeof text !== 'string') return null
  const n = normalizeGroupedCode(text)
  return MACHINE_RE.test(n) ? n : null
}

/**
 * Địa chỉ danh mục: chỉ https. Ngoại lệ duy nhất là http tới chính máy này (127.0.0.1 / localhost)
 * — để người phát hành thử danh mục trên máy mình trước khi đưa lên.
 */
export function isAllowedCatalogUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.username || u.password) return false
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
}

export interface SourceRef {
  catalogUrl: string
  /** Khoá công khai ed25519 (32 byte thô, base64url). */
  key: string
  name: string
}

/** Một nguồn = một người phát hành = một khoá. Đổi địa chỉ danh mục không đổi nguồn. */
export function sourceIdOf(key: string): string {
  return keyFingerprint(key).replace(/-/g, '').toLowerCase()
}

export interface LicenseV1 {
  /** Mã giấy phép — người phát hành dùng để thu hồi. */
  lid: string
  source: SourceRef
  /** Người được cấp (người phát hành ghi). */
  holder: string
  machine: string
  /** Id plugin được cấp, hoặc `['*']` = mọi plugin hạn chế của nguồn. */
  plugins: string[]
  issuedAt: number
  /** ms; null = không hết hạn. */
  expiresAt: number | null
  /** Khoá giấy phép (32 byte) — mở bản bọc khoá nội dung trong danh mục. */
  licenseKey: Buffer
  /** Mã đã chuẩn hoá (bỏ khoảng trắng) — lưu lại trong vault để kiểm lại mỗi lần mở app. */
  code: string
}

export type DistCodeResult =
  | { ok: true; kind: 'source'; source: SourceRef }
  | { ok: true; kind: 'license'; license: LicenseV1 }
  | { ok: false; error: 'format' | 'signature' }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isName = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= MAX_NAME_LENGTH

function parseJsonB64(part: string): Record<string, unknown> | null {
  const raw = b64urlDecode(part)
  if (!raw) return null
  try {
    const value = JSON.parse(raw.toString('utf8')) as unknown
    return isObj(value) ? value : null
  } catch {
    return null
  }
}

function parseSourceFields(src: unknown, key: unknown, name: unknown): SourceRef | null {
  if (!isAllowedCatalogUrl(src) || !ed25519PublicKey(key) || !isName(name)) return null
  return { catalogUrl: src, key: key as string, name: (name as string).trim() }
}

/**
 * Đọc thứ người dùng dán vào hộp "Nhập mã": link nguồn hoặc mã kích hoạt. Bỏ mọi khoảng trắng
 * (chat hay ngắt dòng mã dài). Mã kích hoạt phải có chữ ký đúng với khoá ghi trong chính nó — khoá
 * đó lại phải khớp khoá ký danh mục ở địa chỉ ghi trong mã, nên không giả được mã cho nguồn của
 * người khác.
 */
export function parseDistCode(input: unknown): DistCodeResult {
  if (typeof input !== 'string') return { ok: false, error: 'format' }
  const code = input.replace(/\s+/g, '')
  if (code.length === 0 || code.length > MAX_CODE_LENGTH) return { ok: false, error: 'format' }

  if (code.startsWith(SOURCE_LINK_PREFIX)) {
    const body = parseJsonB64(code.slice(SOURCE_LINK_PREFIX.length))
    if (!body || body.v !== 1) return { ok: false, error: 'format' }
    const source = parseSourceFields(body.src, body.key, body.name)
    return source ? { ok: true, kind: 'source', source } : { ok: false, error: 'format' }
  }

  if (!code.startsWith(LICENSE_CODE_PREFIX)) return { ok: false, error: 'format' }
  const parts = code.slice(LICENSE_CODE_PREFIX.length).split('.')
  if (parts.length !== 2) return { ok: false, error: 'format' }
  const [payloadPart, sigPart] = parts as [string, string]
  const p = parseJsonB64(payloadPart)
  if (!p || p.v !== 1) return { ok: false, error: 'format' }
  const source = parseSourceFields(p.src, p.key, p.pub)
  const lk = b64urlDecode(p.lk)
  const machine = normalizeMachineCode(p.machine)
  const plugins = p.plugins
  const okPlugins =
    Array.isArray(plugins) &&
    plugins.length > 0 &&
    plugins.length <= MAX_LICENSE_PLUGINS &&
    plugins.every((x) => x === '*' || (typeof x === 'string' && x.length <= 64 && PLUGIN_ID_RE.test(x)))
  const iat = p.iat
  const exp = p.exp
  if (
    !source ||
    typeof p.lid !== 'string' ||
    !LICENSE_ID_RE.test(p.lid) ||
    !isName(p.name) ||
    !machine ||
    !okPlugins ||
    !lk ||
    lk.length !== 32 ||
    typeof iat !== 'number' ||
    !Number.isInteger(iat) ||
    iat <= 0 ||
    !(exp === null || (typeof exp === 'number' && Number.isInteger(exp) && exp > iat))
  ) {
    return { ok: false, error: 'format' }
  }
  if (!verifyEd25519(source.key, Buffer.from(LICENSE_SIGNING_PREFIX + payloadPart, 'utf8'), sigPart)) {
    return { ok: false, error: 'signature' }
  }
  return {
    ok: true,
    kind: 'license',
    license: {
      lid: p.lid,
      source,
      holder: (p.name as string).trim(),
      machine,
      plugins: [...new Set(plugins as string[])],
      issuedAt: iat * 1000,
      expiresAt: exp === null ? null : (exp as number) * 1000,
      licenseKey: lk,
      code
    }
  }
}

/** `ok`, hoặc lý do mã không dùng được cho plugin này trên máy này. */
export type LicenseStatus = 'ok' | 'machine' | 'expired' | 'revoked' | 'not-covered'

export interface LicenseCheckContext {
  /** Mã máy của máy đang chạy (đã nhóm hoặc chưa — so sau khi chuẩn hoá). */
  machine: string
  now: number
  /** Danh sách thu hồi trong danh mục mới nhất đã kiểm chữ ký. */
  revoked: readonly string[]
  /** Bỏ trống = chỉ kiểm mã (không xét plugin cụ thể). */
  pluginId?: string
}

/** Thứ tự kiểm cố định — thông báo cho người dùng nói đúng lý do quan trọng nhất. */
export function evaluateLicense(license: LicenseV1, ctx: LicenseCheckContext): LicenseStatus {
  if (normalizeMachineCode(ctx.machine) !== license.machine) return 'machine'
  if (ctx.revoked.includes(license.lid)) return 'revoked'
  if (license.expiresAt !== null && ctx.now >= license.expiresAt) return 'expired'
  if (ctx.pluginId !== undefined && !license.plugins.includes('*') && !license.plugins.includes(ctx.pluginId)) return 'not-covered'
  return 'ok'
}
