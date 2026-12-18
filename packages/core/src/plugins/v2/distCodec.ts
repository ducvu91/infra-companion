import { createDecipheriv, createHash, createPublicKey, verify as cryptoVerify, type KeyObject } from 'node:crypto'

/**
 * Mã hoá dùng chung cho phân phối plugin (danh mục, mã kích hoạt, gói mã hoá) — docs/PLUGIN-V2.md,
 * mục "Phân phối". Phía app chỉ cần ĐỌC và KIỂM; phía người phát hành (ký, mã hoá) nằm ở
 * `packages/plugin-sdk/publish/infra-publish.mjs`, viết độc lập và được test chéo với các hàm này.
 *
 * Không hàm nào throw với dữ liệu lạ: dữ liệu ở đây đến từ mạng hoặc người dùng dán vào.
 */

const B64URL_RE = /^[A-Za-z0-9_-]*$/

export function b64urlEncode(buf: Uint8Array): string {
  return Buffer.from(buf).toString('base64url')
}

/** Chỉ nhận base64url không padding; ký tự lạ → null (Buffer.from bỏ qua ký tự lạ mà không báo). */
export function b64urlDecode(text: unknown): Buffer | null {
  if (typeof text !== 'string' || !B64URL_RE.test(text) || text.length % 4 === 1) return null
  return Buffer.from(text, 'base64url')
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex')
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** Base32 Crockford (không I, L, O, U — đọc qua điện thoại không nhầm). */
export function crockford32(buf: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
    value &= (1 << bits) - 1
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31]
  return out
}

/** Nhóm 4 ký tự: "ABCD-EFGH-…". */
export function groupCode(text: string): string {
  return text.match(/.{1,4}/g)?.join('-') ?? ''
}

/** Chuẩn hoá mã người dùng gõ lại: bỏ dấu cách/gạch, viết hoa, O→0, I/L→1 (quy ước Crockford). */
export function normalizeGroupedCode(text: string): string {
  return text
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
}

/** Khoá công khai ed25519 dạng 32 byte thô base64url → KeyObject. Sai dạng → null. */
export function ed25519PublicKey(rawB64url: unknown): KeyObject | null {
  const raw = b64urlDecode(rawB64url)
  if (!raw || raw.length !== 32) return null
  try {
    return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' })
  } catch {
    return null
  }
}

export function verifyEd25519(publicKeyB64url: unknown, message: Uint8Array, signatureB64url: unknown): boolean {
  const key = ed25519PublicKey(publicKeyB64url)
  const sig = b64urlDecode(signatureB64url)
  if (!key || !sig || sig.length !== 64) return false
  try {
    return cryptoVerify(null, message, key, sig)
  } catch {
    return false
  }
}

/**
 * Dấu nhận dạng khoá của người phát hành, hiện cho người dùng so với chỗ khác ("XXXX-XXXX-XXXX").
 * Không phải bí mật.
 */
export function keyFingerprint(publicKeyB64url: string): string {
  return groupCode(crockford32(createHash('sha256').update(publicKeyB64url, 'utf8').digest()).slice(0, 12))
}

export const GCM_IV_BYTES = 12
export const GCM_TAG_BYTES = 16

/** AES-256-GCM giải mã `ct || tag`. Sai khoá / bị sửa / AAD khác → null. */
export function gcmOpen(key: Uint8Array, iv: Uint8Array, sealed: Uint8Array, aad: string): Buffer | null {
  if (key.length !== 32 || iv.length !== GCM_IV_BYTES || sealed.length < GCM_TAG_BYTES) return null
  try {
    const d = createDecipheriv('aes-256-gcm', key, iv)
    d.setAAD(Buffer.from(aad, 'utf8'))
    d.setAuthTag(Buffer.from(sealed.subarray(sealed.length - GCM_TAG_BYTES)))
    return Buffer.concat([d.update(sealed.subarray(0, sealed.length - GCM_TAG_BYTES)), d.final()])
  } catch {
    return null
  }
}

/**
 * Khoá nội dung (CK, 32 byte) của một bản plugin được bọc bằng khoá của từng mã kích hoạt (LK):
 * `iv(12) || ct(32) || tag(16)` base64url. AAD gắn id + version + mã giấy phép, nên không bê được
 * bản bọc của plugin/bản/giấy phép này sang chỗ khác.
 */
export function wrapAad(pluginId: string, version: string, licenseId: string): string {
  return `infra-ck-v1\n${pluginId}\n${version}\n${licenseId}`
}

export function unwrapContentKey(licenseKey: Uint8Array, wrapped: unknown, pluginId: string, version: string, licenseId: string): Buffer | null {
  const raw = b64urlDecode(wrapped)
  if (!raw || raw.length !== GCM_IV_BYTES + 32 + GCM_TAG_BYTES) return null
  const ck = gcmOpen(licenseKey, raw.subarray(0, GCM_IV_BYTES), raw.subarray(GCM_IV_BYTES), wrapAad(pluginId, version, licenseId))
  return ck && ck.length === 32 ? ck : null
}
