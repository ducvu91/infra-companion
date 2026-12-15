/**
 * Đọc thông tin CÔNG KHAI của một SSH key từ dòng public key OpenSSH ("ssh-rsa AAAA… ghi-chú"):
 * loại, độ dài (bit), ghi chú. Chỉ đụng public key — private key không bao giờ qua đây.
 * Fingerprint SHA256 cần băm nên tính ở core (`vault/keyInfo.ts`), hàm ở đây chỉ tách blob.
 */

/** Thuật toán khi SINH key trong app. ed25519 là mặc định; RSA cho server cũ không nhận ed25519. */
export type SshKeyAlgorithm = 'ed25519' | 'rsa'
export const SSH_KEY_ALGORITHMS: readonly SshKeyAlgorithm[] = ['ed25519', 'rsa']
/** Độ dài RSA khi sinh — 4096 bit, như `ssh-keygen -t rsa -b 4096`. */
export const SSH_RSA_GENERATE_BITS = 4096
/** Tên key tối đa — đủ cho "admin@app-01 (laptop cũ)" mà không làm vỡ thẻ. */
export const SSH_KEY_LABEL_MAX = 80

export interface SshPublicKeyParts {
  type: string
  blob: Uint8Array
  /** Phần thứ ba của dòng (có thể có khoảng trắng); '' khi không có. */
  comment: string
}

function decodeBase64(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null
  try {
    const bin = atob(text)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  } catch {
    return null
  }
}

export function parseSshPublicKeyLine(line: string): SshPublicKeyParts | null {
  const parts = line.trim().split(/\s+/)
  if (parts.length < 2) return null
  const blob = decodeBase64(parts[1]!)
  if (!blob || blob.length < 8) return null
  return { type: parts[0]!, blob, comment: parts.slice(2).join(' ') }
}

/** Đọc lần lượt các trường `string` (uint32 độ dài + byte) của định dạng dây SSH (RFC 4251). */
function readFields(blob: Uint8Array, count: number): Uint8Array[] | null {
  const out: Uint8Array[] = []
  let p = 0
  for (let i = 0; i < count; i++) {
    if (p + 4 > blob.length) return null
    const len = ((blob[p]! << 24) | (blob[p + 1]! << 16) | (blob[p + 2]! << 8) | blob[p + 3]!) >>> 0
    p += 4
    if (p + len > blob.length) return null
    out.push(blob.subarray(p, p + len))
    p += len
  }
  return out
}

/** Số bit của một mpint (bỏ byte 0 dẫn đầu). */
function mpintBits(n: Uint8Array): number {
  let i = 0
  while (i < n.length && n[i] === 0) i++
  if (i === n.length) return 0
  return (n.length - i - 1) * 8 + (32 - Math.clz32(n[i]!))
}

const CURVE_BITS: Record<string, number> = { nistp256: 256, nistp384: 384, nistp521: 521 }

/**
 * Độ dài key theo bit, đọc từ chính blob (không tin tên loại): RSA/DSA = số bit của modulus/p,
 * ECDSA theo đường cong, ed25519 = 256, ed448 = 456. Blob hỏng, loại lạ hoặc chứng chỉ → null.
 */
export function sshPublicKeyBits(blob: Uint8Array): number | null {
  const head = readFields(blob, 1)
  if (!head) return null
  const type = new TextDecoder().decode(head[0])
  if (type === 'ssh-rsa') {
    const f = readFields(blob, 3)
    return f ? mpintBits(f[2]!) : null
  }
  if (type === 'ssh-dss') {
    const f = readFields(blob, 2)
    return f ? mpintBits(f[1]!) : null
  }
  if (type === 'ssh-ed25519' || type === 'sk-ssh-ed25519@openssh.com') return readFields(blob, 2) ? 256 : null
  if (type === 'ssh-ed448') return readFields(blob, 2) ? 456 : null
  const ec = /^(?:sk-)?ecdsa-sha2-(nistp\d+)(?:@openssh\.com)?$/.exec(type)
  if (ec) return readFields(blob, 2) ? (CURVE_BITS[ec[1]!] ?? null) : null
  return null
}

/** "SHA256:8f2d7c9e…" → "SHA256:8f2d…a91e" cho chỗ hẹp; bản đầy đủ vẫn ở khối chi tiết. */
export function shortFingerprint(fingerprint: string, head = 4, tail = 4): string {
  const i = fingerprint.indexOf(':')
  const prefix = i >= 0 ? fingerprint.slice(0, i + 1) : ''
  const body = i >= 0 ? fingerprint.slice(i + 1) : fingerprint
  if (body.length <= head + tail + 1) return fingerprint
  return `${prefix}${body.slice(0, head)}…${body.slice(-tail)}`
}

/** Tên key hợp lệ: cắt khoảng trắng, không rỗng, tối đa `SSH_KEY_LABEL_MAX` ký tự. null = không hợp lệ. */
export function normalizeKeyLabel(raw: string): string | null {
  const label = raw.trim().replace(/\s+/g, ' ')
  if (!label || label.length > SSH_KEY_LABEL_MAX) return null
  return label
}
