import { createHash, generateKeyPairSync } from 'node:crypto'
import { afterAll, describe, expect, test } from 'vitest'
import { utils as sshUtils } from 'ssh2'
import { normalizeKeyLabel, parseSshPublicKeyLine, shortFingerprint, sshPublicKeyBits, SSH_KEY_LABEL_MAX } from '@infra/shared'
import { publicKeyInfo, sshKeyFingerprint } from './keyInfo'
import { vaultTemplate } from './testVaultTemplate'
import type { VaultService as VaultServiceType } from './VaultService'

/** Key test SINH LÚC CHẠY (repo public — không nhúng key mẫu). */
function publicLineFromPem(pem: string, comment: string): string {
  const parsed = sshUtils.parseKey(pem)
  if (parsed instanceof Error) throw parsed
  return `${parsed.type} ${parsed.getPublicSSH().toString('base64')} ${comment}`
}
function sshString(buf: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(buf.length)
  return Buffer.concat([len, buf])
}
function ed25519Line(comment: string): string {
  const { publicKey } = generateKeyPairSync('ed25519')
  const x = Buffer.from((publicKey.export({ format: 'jwk' }) as { x: string }).x, 'base64url')
  const blob = Buffer.concat([sshString(Buffer.from('ssh-ed25519')), sshString(x)])
  return `ssh-ed25519 ${blob.toString('base64')} ${comment}`
}
const rsaLine = (bits: number): string =>
  publicLineFromPem(generateKeyPairSync('rsa', { modulusLength: bits, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey, 'ci-runner')
const ecLine = (curve: string): string =>
  publicLineFromPem(generateKeyPairSync('ec', { namedCurve: curve, privateKeyEncoding: { type: 'sec1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey, 'admin@app-01')

describe('sshPublicKeyBits — đọc từ chính blob', () => {
  test('RSA theo modulus: 2048 / 3072', () => {
    for (const bits of [2048, 3072]) expect(sshPublicKeyBits(parseSshPublicKeyLine(rsaLine(bits))!.blob)).toBe(bits)
  })
  test('ed25519 = 256, ECDSA theo đường cong', () => {
    expect(sshPublicKeyBits(parseSshPublicKeyLine(ed25519Line('deploy-key'))!.blob)).toBe(256)
    expect(sshPublicKeyBits(parseSshPublicKeyLine(ecLine('P-256'))!.blob)).toBe(256)
    expect(sshPublicKeyBits(parseSshPublicKeyLine(ecLine('P-384'))!.blob)).toBe(384)
  })
  test('blob cụt hoặc loại lạ → null, không ném', () => {
    const blob = parseSshPublicKeyLine(rsaLine(2048))!.blob
    expect(sshPublicKeyBits(blob.subarray(0, 30))).toBeNull()
    const odd = Buffer.concat([sshString(Buffer.from('ssh-rsa-cert-v01@openssh.com')), sshString(Buffer.from('x'))])
    expect(sshPublicKeyBits(odd)).toBeNull()
  })
})

describe('parseSshPublicKeyLine', () => {
  test('tách loại, ghi chú có khoảng trắng', () => {
    const p = parseSshPublicKeyLine(`${ed25519Line('x').split(' ').slice(0, 2).join(' ')} deploy key (laptop)`)!
    expect(p.type).toBe('ssh-ed25519')
    expect(p.comment).toBe('deploy key (laptop)')
  })
  test('không có ghi chú → ""; dòng hỏng → null', () => {
    expect(parseSshPublicKeyLine(ed25519Line('x').split(' ').slice(0, 2).join(' '))!.comment).toBe('')
    expect(parseSshPublicKeyLine('ssh-ed25519')).toBeNull()
    expect(parseSshPublicKeyLine('ssh-ed25519 không-phải-base64!')).toBeNull()
    expect(parseSshPublicKeyLine('')).toBeNull()
  })
})

describe('fingerprint', () => {
  test('dạng ssh-keygen: SHA256 của blob, base64 bỏ "="', () => {
    const line = ed25519Line('deploy-key')
    const blob = Buffer.from(line.split(' ')[1]!, 'base64')
    const fp = sshKeyFingerprint(blob)
    expect(fp).toBe(`SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`)
    expect(fp).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/)
  })
  test('publicKeyInfo gộp đủ; dòng hỏng → toàn null', () => {
    const info = publicKeyInfo(rsaLine(2048))
    expect(info.bits).toBe(2048)
    expect(info.comment).toBe('ci-runner')
    expect(info.fingerprint).toMatch(/^SHA256:/)
    expect(publicKeyInfo('rác')).toEqual({ fingerprint: null, bits: null, comment: '' })
  })
  test('rút gọn giữ tiền tố', () => {
    expect(shortFingerprint('SHA256:abcdefghijklmnop')).toBe('SHA256:abcd…mnop')
    expect(shortFingerprint('SHA256:abc')).toBe('SHA256:abc')
  })
})

describe('normalizeKeyLabel', () => {
  test('cắt + gộp khoảng trắng; rỗng hoặc quá dài → null', () => {
    expect(normalizeKeyLabel('  deploy   key ')).toBe('deploy key')
    expect(normalizeKeyLabel('   ')).toBeNull()
    expect(normalizeKeyLabel('x'.repeat(SSH_KEY_LABEL_MAX + 1))).toBeNull()
  })
})

let VaultService: typeof VaultServiceType | null = null
try {
  await import('node:sqlite')
  VaultService = (await import('./VaultService')).VaultService
} catch {
  // node:sqlite không có trên runtime này
}
const tpl = VaultService ? vaultTemplate(VaultService, 'keyinfo') : null
afterAll(() => tpl?.dispose())

describe.skipIf(VaultService === null)('vault: fingerprint trong DTO, sinh RSA, đổi tên', () => {
  test('key sinh có fingerprint + 256 bit + ghi chú = tên lúc sinh', () => {
    const v = tpl!.make('gen')
    const key = v.generateKey('deploy-key')
    expect(key).toMatchObject({ bits: 256, comment: 'deploy-key' })
    expect(key.fingerprint).toMatch(/^SHA256:/)
    expect(v.listKeys()[0]).toMatchObject({ fingerprint: key.fingerprint, bits: 256 })
  })

  test('sinh RSA 4096: đọc lại được private key để kết nối', async () => {
    const v = tpl!.make('rsa')
    const key = await v.generateRsaKey('ci-runner')
    expect(key).toMatchObject({ keyType: 'ssh-rsa', bits: 4096, source: 'generated', hasPassphrase: false })
    const material = v.getKeyMaterial(key.id)
    expect(sshUtils.parseKey(material.privateKey)).not.toBeInstanceOf(Error)
  })

  test('đổi tên: tên mới, ghi chú + fingerprint giữ nguyên; tên rỗng / id lạ → ném', () => {
    const v = tpl!.make('rename')
    const key = v.generateKey('old-name')
    const renamed = v.renameKey(key.id, '  admin@app-01  ')
    expect(renamed).toMatchObject({ id: key.id, label: 'admin@app-01', comment: 'old-name', fingerprint: key.fingerprint })
    expect(v.listKeys().map((k) => k.label)).toEqual(['admin@app-01'])
    expect(() => v.renameKey(key.id, '   ')).toThrow()
    expect(() => v.renameKey('khong-co-id', 'x')).toThrow()
  })
})
