import { createHash } from 'node:crypto'
import { afterAll, describe, expect, test, vi } from 'vitest'
import {
  filterKnownHosts,
  formatHostPattern,
  hostKeyFile,
  keyTypeInfo,
  knownHostRows,
  knownHostStatus,
  knownHostTotals,
  knownHostsCsv,
  normalizeFingerprint,
  parseHostPattern,
  parseKeygenLine,
  validateKnownHostInput,
  type KnownHostDto
} from '@infra/shared'
import type { SyncSnapshot, VaultService as VaultServiceType } from './VaultService'
import { vaultTemplate } from './testVaultTemplate'

/**
 * Hộp "Fingerprint đã tin (TOFU)": hàm thuần ở `@infra/shared/knownHosts` + vault v22 (nhớ lần
 * đổi key). Fingerprint sinh lúc chạy — không nhúng fingerprint/key mẫu vào repo.
 */
const fp = (seed: string): string => `SHA256:${createHash('sha256').update(seed).digest('base64').replace(/=+$/, '')}`
const DAY = 86_400_000
const NOW = 1_760_000_000_000

describe('hostPattern', () => {
  test('cổng 22 viết trần, cổng khác viết [host]:port; đọc ngược lại được', () => {
    expect(formatHostPattern('App-01.Example.NET', 22)).toBe('app-01.example.net')
    expect(formatHostPattern('203.0.113.10', 2222)).toBe('[203.0.113.10]:2222')
    expect(parseHostPattern('[203.0.113.10]:2222')).toEqual({ host: '203.0.113.10', port: 2222 })
    expect(parseHostPattern('app-01.example.net')).toEqual({ host: 'app-01.example.net', port: 22 })
    expect(parseHostPattern('[::1]:22')).toEqual({ host: '::1', port: 22 })
  })
})

describe('fingerprint', () => {
  test('chuẩn hoá: thêm tiền tố, bỏ đệm và khoảng trắng; sai độ dài là null', () => {
    const f = fp('a')
    expect(normalizeFingerprint(f)).toBe(f)
    expect(normalizeFingerprint(` ${f.slice(7)}= `)).toBe(f)
    expect(normalizeFingerprint(`sha256:${f.slice(7)}`)).toBe(f)
    expect(normalizeFingerprint('SHA256:abc')).toBeNull()
    expect(normalizeFingerprint('MD5:aa:bb')).toBeNull()
  })
  test('đọc dòng ssh-keygen -lf ra loại key theo tên giao thức', () => {
    const f = fp('b')
    expect(parseKeygenLine(`256 ${f} root@app-01 (ED25519)`)).toEqual({ keyType: 'ssh-ed25519', fingerprint: f, bits: 256 })
    expect(parseKeygenLine(`3072 ${f} no comment (RSA)`)?.keyType).toBe('ssh-rsa')
    expect(parseKeygenLine(`384 ${f} (ECDSA)`)?.keyType).toBe('ecdsa-sha2-nistp384')
    expect(parseKeygenLine(`256 ${f} x (ECDSA)`)?.keyType).toBe('ecdsa-sha2-nistp256')
    expect(parseKeygenLine('garbage')).toBeNull()
    expect(parseKeygenLine('256 SHA256:short x (ED25519)')).toBeNull()
  })
  test('thông tin loại key + file host key để đối chiếu', () => {
    expect(keyTypeInfo('ssh-ed25519')).toEqual({ label: 'Ed25519', bits: 256 })
    expect(keyTypeInfo('ssh-rsa').bits).toBeNull()
    expect(hostKeyFile('ecdsa-sha2-nistp256')).toBe('/etc/ssh/ssh_host_ecdsa_key.pub')
    expect(hostKeyFile('ssh-rsa')).toBe('/etc/ssh/ssh_host_rsa_key.pub')
  })
})

describe('validateKnownHostInput', () => {
  const ok = { host: 'App-01.example.net', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('c') }
  test('hợp lệ → chuẩn hoá host thường + fingerprint', () => {
    expect(validateKnownHostInput(ok)).toEqual({ ok: true, host: 'app-01.example.net', port: 22, keyType: 'ssh-ed25519', fingerprint: fp('c') })
  })
  test('từng trường sai báo đúng tên trường', () => {
    expect(validateKnownHostInput({ ...ok, host: 'a b' })).toEqual({ ok: false, error: 'host' })
    expect(validateKnownHostInput({ ...ok, host: '[x]:22' })).toEqual({ ok: false, error: 'host' })
    expect(validateKnownHostInput({ ...ok, host: '' })).toEqual({ ok: false, error: 'host' })
    expect(validateKnownHostInput({ ...ok, port: 0 })).toEqual({ ok: false, error: 'port' })
    expect(validateKnownHostInput({ ...ok, port: 70000 })).toEqual({ ok: false, error: 'port' })
    expect(validateKnownHostInput({ ...ok, keyType: 'rsa' })).toEqual({ ok: false, error: 'keyType' })
    expect(validateKnownHostInput({ ...ok, fingerprint: 'nope' })).toEqual({ ok: false, error: 'fingerprint' })
  })
})

const entry = (id: string, pattern: string, extra: Partial<KnownHostDto> = {}): KnownHostDto => ({
  id,
  hostPattern: pattern,
  keyType: 'ssh-ed25519',
  fingerprintSha256: fp(id),
  firstSeen: NOW - 60 * DAY,
  lastSeen: NOW - DAY,
  changedAt: null,
  prevFingerprint: null,
  ...extra
})

describe('trạng thái + ghép host + lọc', () => {
  test('đổi trong 7 ngày → changed; lâu hơn 90 ngày không gặp → stale; còn lại trusted', () => {
    expect(knownHostStatus({ changedAt: NOW - 2 * DAY, lastSeen: NOW }, NOW)).toBe('changed')
    expect(knownHostStatus({ changedAt: NOW - 8 * DAY, lastSeen: NOW }, NOW)).toBe('trusted')
    expect(knownHostStatus({ changedAt: null, lastSeen: NOW - 91 * DAY }, NOW)).toBe('stale')
    // Vừa đổi key thì "đã thay đổi" quan trọng hơn "lâu không gặp"
    expect(knownHostStatus({ changedAt: NOW - DAY, lastSeen: NOW - 100 * DAY }, NOW)).toBe('changed')
  })

  const shared = fp('shared')
  const entries = [
    entry('e1', 'app-01.example.net'),
    entry('e2', '[203.0.113.10]:2222', { fingerprintSha256: shared, changedAt: NOW - DAY, prevFingerprint: fp('old') }),
    entry('e3', '203.0.113.11', { fingerprintSha256: shared, lastSeen: NOW - 120 * DAY }),
    entry('e4', 'gate.example.com')
  ]
  const hosts = [
    { id: 'h1', label: 'app-01', hostname: 'APP-01.example.net', port: 22, groupId: 'g1' },
    { id: 'h2', label: 'web-01', hostname: '203.0.113.10', port: 2222, groupId: 'g2' },
    { id: 'h3', label: 'web-01 (ssh 22)', hostname: '203.0.113.10', port: 22, groupId: 'g2' }
  ]
  const groups = [
    { id: 'g1', name: 'Production' },
    { id: 'g2', name: 'Staging' }
  ]
  const rows = knownHostRows(entries, hosts, groups, NOW)

  test('khớp host đã lưu theo đúng địa chỉ + cổng (không phân biệt hoa thường), dò key dùng chung', () => {
    expect(rows[0]!.savedHosts.map((h) => h.label)).toEqual(['app-01'])
    expect(rows[0]!.savedHosts[0]!.groupName).toBe('Production')
    expect(rows[1]!.savedHosts.map((h) => h.label)).toEqual(['web-01'])
    expect(rows[1]!.port).toBe(2222)
    expect(rows[2]!.savedHosts).toEqual([])
    expect(rows[1]!.sameKey).toEqual(['203.0.113.11'])
    expect(rows[0]!.sameKey).toEqual([])
  })

  test('số tổng', () => {
    expect(knownHostTotals(rows)).toEqual({ total: 4, trusted: 2, changed: 1, stale: 1, shared: 2, lastUpdate: NOW - DAY })
    expect(knownHostTotals([]).lastUpdate).toBeNull()
  })

  test('lọc theo trạng thái, nhóm, thời gian, chữ', () => {
    const f = (o: Partial<Parameters<typeof filterKnownHosts>[1]>) =>
      filterKnownHosts(rows, { query: '', status: 'all', group: null, since: 'all', now: NOW, ...o }).map((r) => r.id)
    expect(f({ status: 'changed' })).toEqual(['e2'])
    expect(f({ status: 'shared' })).toEqual(['e2', 'e3'])
    expect(f({ group: 'g2' })).toEqual(['e2'])
    expect(f({ group: '' })).toEqual(['e3', 'e4'])
    expect(f({ since: '7d' })).toEqual(['e1', 'e2', 'e4'])
    expect(f({ query: 'staging' })).toEqual(['e2'])
    expect(f({ query: 'GATE' })).toEqual(['e4'])
    expect(f({ query: fp('e1').slice(7, 20).toLowerCase() })).toEqual(['e1'])
  })

  test('CSV: có tiêu đề, ô có dấu phẩy được bọc, ô bắt đầu bằng = không thành công thức', () => {
    const csv = knownHostsCsv([{ ...rows[0]!, savedHosts: [{ id: 'x', label: '=cmd(),a', groupId: null, groupName: null }] }])
    const [head, line] = csv.trim().split('\n')
    expect(head!.split(',')[0]).toBe('host')
    expect(line).toContain(`"'=cmd(),a"`)
    expect(line).toContain(fp('e1'))
  })
})

let VaultService: typeof VaultServiceType | null = null
try {
  await import('node:sqlite')
  VaultService = (await import('./VaultService')).VaultService
} catch {
  // node:sqlite không có trên runtime này (Node 20) → bỏ qua phần vault
}
const tpl = VaultService ? vaultTemplate(VaultService, 'knownhosts') : null
afterAll(() => tpl?.dispose())

describe.skipIf(VaultService === null)('vault v22 — nhớ lần đổi key', () => {
  test('ghi lần đầu: chưa đổi; gặp lại cùng key: vẫn chưa đổi', () => {
    const v = tpl!.make('first')
    v.storeKnownHost('app-01.example.net', 22, 'ssh-ed25519', fp('k1'))
    v.storeKnownHost('app-01.example.net', 22, 'ssh-ed25519', fp('k1'))
    const [e] = v.listKnownHosts()
    expect(e).toMatchObject({ hostPattern: 'app-01.example.net', changedAt: null, prevFingerprint: null })
  })

  test('chấp nhận key mới: nhớ fingerprint cũ + lúc đổi, giữ nguyên ngày tin đầu tiên', () => {
    const v = tpl!.make('change')
    const spy = vi.spyOn(Date, 'now')
    spy.mockReturnValue(NOW - 10 * DAY)
    v.storeKnownHost('203.0.113.10', 2222, 'ssh-ed25519', fp('old'))
    spy.mockReturnValue(NOW)
    v.storeKnownHost('203.0.113.10', 2222, 'ssh-ed25519', fp('new'))
    spy.mockRestore()
    const [e] = v.listKnownHosts()
    expect(e).toMatchObject({
      hostPattern: '[203.0.113.10]:2222',
      fingerprintSha256: fp('new'),
      prevFingerprint: fp('old'),
      changedAt: NOW,
      firstSeen: NOW - 10 * DAY,
      lastSeen: NOW
    })
  })

  test('quên nhiều mục một lượt, có tombstone để lan sang máy khác', () => {
    const v = tpl!.make('many')
    v.storeKnownHost('app-01.example.net', 22, 'ssh-ed25519', fp('a'))
    v.storeKnownHost('app-02.example.net', 22, 'ssh-ed25519', fp('b'))
    v.storeKnownHost('app-03.example.net', 22, 'ssh-ed25519', fp('c'))
    const ids = v.listKnownHosts().filter((e) => e.hostPattern !== 'app-02.example.net').map((e) => e.id)
    v.deleteKnownHosts(ids)
    expect(v.listKnownHosts().map((e) => e.hostPattern)).toEqual(['app-02.example.net'])
    const tomb = v.exportSnapshot().tombstones.filter((t) => t.table === 'known_hosts').map((t) => t.recordId)
    expect(tomb.sort()).toEqual([...ids].sort())
  })

  test('sync: cột đổi-key đi theo; snapshot từ máy bản cũ (thiếu cột) không xoá dấu vết ở máy này', () => {
    const a = tpl!.make('sync-a')
    const b = tpl!.make('sync-b')
    a.storeKnownHost('app-01.example.net', 22, 'ssh-ed25519', fp('x1'))
    a.storeKnownHost('app-01.example.net', 22, 'ssh-ed25519', fp('x2'))
    b.importSnapshot(a.exportSnapshot())
    expect(b.listKnownHosts()[0]).toMatchObject({ fingerprintSha256: fp('x2'), prevFingerprint: fp('x1') })

    // Máy cũ gửi bản ghi mới hơn nhưng không có 2 cột → b giữ prev/changedAt của mình
    const snap: SyncSnapshot = a.exportSnapshot()
    const old = snap.knownHosts.map((kh) => {
      const { changed_at: _c, prev_fingerprint: _p, ...rest } = kh as Record<string, unknown>
      return { ...rest, last_seen: Number(rest.last_seen) + 1000 }
    })
    b.importSnapshot({ ...snap, knownHosts: old })
    expect(b.listKnownHosts()[0]).toMatchObject({ prevFingerprint: fp('x1') })
    expect(b.listKnownHosts()[0]!.changedAt).not.toBeNull()
  })
})
