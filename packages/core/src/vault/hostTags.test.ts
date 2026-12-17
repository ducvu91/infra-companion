import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { HOST_TAG_MAX } from '@infra/shared'
import type { VaultService as VaultServiceType } from './VaultService'

/**
 * Nhãn của host trong vault: lưu / giữ / xoá, gắn hàng loạt, và đồng bộ với máy còn chạy bản cũ.
 * Cần `node:sqlite` (xem hướng dẫn ở vaultMerge.test.ts). Mỗi vault tốn một lần argon2id nên cả
 * file dùng chung hai vault.
 */
let VaultService: typeof VaultServiceType | null = null
try {
  await import('node:sqlite')
  VaultService = (await import('./VaultService')).VaultService
} catch {
  // node:sqlite không có trên runtime này
}

describe.skipIf(VaultService === null)('nhãn của host', () => {
  const dirs: string[] = []
  let a: VaultServiceType
  let b: VaultServiceType
  const open = (name: string): VaultServiceType => {
    const dir = mkdtempSync(join(tmpdir(), `infra-tags-${name}-`))
    dirs.push(dir)
    const vault = new VaultService!(join(dir, 'vault.db'))
    vault.setup(`master-${name}-12345678`)
    return vault
  }
  beforeAll(() => {
    a = open('a')
    b = open('b')
  })
  afterAll(() => {
    a.close()
    b.close()
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })
  const add = (label: string, tags?: string[]) => a.saveHost({ label, hostname: '203.0.113.10', port: 22, username: 'deploy', authType: 'password', password: 'pw-for-test', notes: 'ghi chú', tags })

  test('lưu nhãn đã chuẩn hoá; host mới không nhãn thì mảng rỗng', () => {
    expect(add('app-01', ['web', 'PROD', 'web']).tags).toEqual(['production', 'web'])
    expect(add('app-02').tags).toEqual([])
  })

  test('sửa host: không gửi tags = giữ nguyên, [] hoặc null = bỏ hết', () => {
    const h = add('app-03', ['staging'])
    const base = { id: h.id, label: 'app-03b', hostname: '203.0.113.11', port: 22 }
    expect(a.saveHost(base).tags).toEqual(['staging'])
    expect(a.saveHost({ ...base, tags: [] }).tags).toEqual([])
    a.saveHost({ ...base, tags: ['local'] })
    expect(a.saveHost({ ...base, tags: null }).tags).toEqual([])
  })

  test('gắn hàng loạt: chỉ đổi nhãn, không đụng mật khẩu / ghi chú; id lạ bị bỏ qua', () => {
    const x = add('app-04', ['staging'])
    const y = add('app-05')
    expect(a.tagHosts({ hostIds: [x.id, y.id, x.id, 'khong-co'], add: ['production'], remove: ['staging'] })).toEqual({ changed: 2, full: [] })
    expect(a.getHost(x.id)).toMatchObject({ tags: ['production'], hasPassword: true, notes: 'ghi chú', username: 'deploy' })
    expect(a.getHost(y.id)!.tags).toEqual(['production'])
    // Gắn lại nhãn đã có: không có gì đổi thì không ghi (không đẩy updated_at lên cho lần đồng bộ)
    expect(a.tagHosts({ hostIds: [x.id], add: ['prod'], remove: [] }).changed).toBe(0)
  })

  test('host đã đủ nhãn: báo tên, giữ nguyên nhãn cũ', () => {
    const full = Array.from({ length: HOST_TAG_MAX }, (_, i) => `t${i}`)
    const h = add('app-06', full)
    expect(a.tagHosts({ hostIds: [h.id], add: ['production'], remove: [] })).toEqual({ changed: 0, full: ['app-06'] })
    expect(a.getHost(h.id)!.tags).toEqual(full)
  })

  test('đồng bộ: nhãn sang máy khác; bản chụp của máy bản cũ không xoá trắng nhãn', () => {
    const h = add('app-07', ['production', 'web'])
    b.importSnapshot(a.exportSnapshot())
    expect(b.getHost(h.id)!.tags).toEqual(['production', 'web'])

    const old = a.exportSnapshot()
    const row = old.hosts.find((r) => r.id === h.id)!
    delete row.tags
    row.label = 'app-07-doi-ten'
    row.updated_at = Date.now() + 60_000
    b.importSnapshot(old)
    expect(b.getHost(h.id)).toMatchObject({ label: 'app-07-doi-ten', tags: ['production', 'web'] })
  })

  test('bỏ nhãn ở máy này thì máy kia cũng mất nhãn', () => {
    const h = add('app-08', ['staging'])
    b.importSnapshot(a.exportSnapshot())
    const snap = (a.tagHosts({ hostIds: [h.id], add: [], remove: ['staging'] }), a.exportSnapshot())
    snap.hosts.find((r) => r.id === h.id)!.updated_at = Date.now() + 60_000
    b.importSnapshot(snap)
    expect(b.getHost(h.id)!.tags).toEqual([])
  })
})
