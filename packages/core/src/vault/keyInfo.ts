import { createHash } from 'node:crypto'
import { parseSshPublicKeyLine, sshPublicKeyBits } from '@infra/shared'

/**
 * Fingerprint + độ dài + ghi chú của một key, tính từ dòng PUBLIC key đã lưu. Fingerprint cùng
 * dạng `ssh-keygen -lf` in ra (SHA256, base64 bỏ dấu `=`) để user so được với máy chủ.
 */
export function sshKeyFingerprint(blob: Uint8Array): string {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}

export function publicKeyInfo(publicLine: string): { fingerprint: string | null; bits: number | null; comment: string } {
  const parts = parseSshPublicKeyLine(publicLine)
  if (!parts) return { fingerprint: null, bits: null, comment: '' }
  return { fingerprint: sshKeyFingerprint(parts.blob), bits: sshPublicKeyBits(parts.blob), comment: parts.comment }
}
