import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { rotateBackupStamp, rotateHostKeyAction, rotateHostRows, rotateNodeStates, rotateTally, type RotateNode } from '@infra/shared'
import { authKeysBackupSucceeded, authorizedKeysBackupPath, backupAuthorizedKeysCommand } from './authorizedKeys'
import type { VaultService as VaultServiceType } from '../vault/VaultService'

const both = { backup: true, removesOld: true }
const row = (s: Record<string, RotateNode>): string => ['connect', 'backup', 'install', 'verify', 'remove'].map((k) => s[k]![0]).join('')

describe('rotateNodeStates', () => {
  test('kết quả cuối', () => {
    expect(row(rotateNodeStates({ stage: 'rotated' }, both))).toBe('ooooo')
    expect(row(rotateNodeStates({ stage: 'installed' }, { backup: true, removesOld: false }))).toBe('oooos')
    // installed khi đã chọn gỡ key cũ = gỡ thất bại
    expect(row(rotateNodeStates({ stage: 'installed', failedStep: 'remove' }, both))).toBe('ooooo'.slice(0, 4) + 'f')
    expect(row(rotateNodeStates({ stage: 'not-verified' }, both))).toBe('ooofs')
    expect(row(rotateNodeStates({ stage: 'error', failedStep: 'install' }, both))).toBe('oofss')
    expect(row(rotateNodeStates({ stage: 'error', failedStep: 'backup' }, both))).toBe('ofsss')
  })
  test('main cũ không có failedStep: error = hỏng ở kết nối, không tô xanh bước chưa chắc đã chạy', () => {
    expect(row(rotateNodeStates({ stage: 'error' }, both))).toBe('fssss')
  })
  test('bước bị tắt luôn là bỏ qua', () => {
    expect(row(rotateNodeStates({ stage: 'rotated' }, { backup: false, removesOld: true }))).toBe('osooo')
    expect(row(rotateNodeStates(undefined, { backup: false, removesOld: false }, 'install'))).toBe('osrws')
  })
  test('đang chạy / chờ / đã dừng', () => {
    expect(row(rotateNodeStates(undefined, both, 'verify'))).toBe('oorw'.slice(0, 2) + 'orw')
    expect(row(rotateNodeStates(undefined, both, 'connect'))).toBe('rwwww')
    expect(row(rotateNodeStates(undefined, both, 'queued'))).toBe('wwwww')
    expect(row(rotateNodeStates(undefined, both, 'stopped'))).toBe('wwwww')
  })
})

describe('rotateHostKeyAction', () => {
  const req = { newKeyId: 'k-new', oldKeyId: 'k-old', updateHost: false }
  test('host dùng chính key cũ vừa gỡ → BẮT BUỘC đổi, kể cả khi tắt tuỳ chọn', () => {
    expect(rotateHostKeyAction({ authType: 'key', keyId: 'k-old' }, req, 'rotated')).toBe('switch')
    expect(rotateHostKeyAction({ authType: 'key+password', keyId: 'k-old' }, req, 'rotated')).toBe('switch')
  })
  test('key cũ chưa gỡ được thì không bắt buộc, theo tuỳ chọn', () => {
    expect(rotateHostKeyAction({ authType: 'key', keyId: 'k-old' }, req, 'installed')).toBe('keep')
    expect(rotateHostKeyAction({ authType: 'key', keyId: 'k-old' }, { ...req, updateHost: true }, 'installed')).toBe('switch')
  })
  test('key mới chưa đăng nhập được → không bao giờ đổi', () => {
    expect(rotateHostKeyAction({ authType: 'key', keyId: 'k-old' }, { ...req, updateHost: true }, 'not-verified')).toBe('keep')
    expect(rotateHostKeyAction({ authType: 'key', keyId: 'k-old' }, { ...req, updateHost: true }, 'error')).toBe('keep')
  })
  test('host không đăng nhập bằng key, hoặc đã dùng key mới → để nguyên', () => {
    expect(rotateHostKeyAction({ authType: 'password', keyId: null }, { ...req, updateHost: true }, 'rotated')).toBe('keep')
    expect(rotateHostKeyAction({ authType: 'agent', keyId: 'k-old' }, req, 'rotated')).toBe('keep')
    expect(rotateHostKeyAction({ authType: 'key', keyId: 'k-new' }, { ...req, updateHost: true }, 'rotated')).toBe('keep')
  })
  test('host dùng một key khác (không phải key cũ) → chỉ đổi khi bật tuỳ chọn', () => {
    expect(rotateHostKeyAction({ authType: 'key', keyId: 'k-3' }, req, 'rotated')).toBe('keep')
    expect(rotateHostKeyAction({ authType: 'key', keyId: 'k-3' }, { ...req, updateHost: true }, 'rotated')).toBe('switch')
  })
})

describe('sao lưu authorized_keys', () => {
  test('nhãn thời gian theo giờ máy, đủ 2 chữ số', () => {
    expect(rotateBackupStamp(new Date(2026, 0, 5, 7, 3, 9))).toBe('20260105-070309')
  })
  test('lệnh chép giữ quyền, có marker, không cú pháp shell bị cấm (§4)', () => {
    const cmd = backupAuthorizedKeysCommand('20261215-201500')
    expect(cmd).toBe(
      'cp -p ~/.ssh/authorized_keys ~/.ssh/authorized_keys.infra-bak-20261215-201500 && chmod 600 ~/.ssh/authorized_keys.infra-bak-20261215-201500 && echo IC_AUTHKEYS_BAK_OK'
    )
    expect(cmd).not.toMatch(/\$\(|\$\?|<</)
    expect(authKeysBackupSucceeded('IC_AUTHKEYS_BAK_OK\n')).toBe(true)
    expect(authKeysBackupSucceeded('cp: cannot stat')).toBe(false)
  })
  test('nhãn sai dạng bị từ chối — nó nằm trên dòng lệnh', () => {
    expect(() => authorizedKeysBackupPath('x; rm -rf ~')).toThrow()
    expect(() => backupAuthorizedKeysCommand('2026-12-15')).toThrow()
  })
})

describe('rotateTally / rotateHostRows', () => {
  test('đếm', () => {
    expect(rotateTally([{ stage: 'rotated' }, { stage: 'installed' }, { stage: 'error' }, { stage: 'not-verified' }])).toEqual({ rotated: 1, installed: 1, failed: 2 })
  })
  const H = (id: string, label: string, groupId: string | null, protocol = 'ssh') => ({ id, label, hostname: `${label}.example.net`, username: 'deploy', groupId, protocol })
  const hosts = [H('1', 'web-02', 'g1'), H('2', 'web-01', 'g1'), H('3', 'db-01', 'g2'), H('4', 'gate-01', null), H('5', 'win-01', 'g1', 'rdp')]
  const groups = [
    { id: 'g1', name: 'Production' },
    { id: 'g2', name: 'Staging' }
  ]
  test('chỉ máy SSH; chip đếm theo nhóm, chưa phân nhóm cuối; tên xếp số tự nhiên', () => {
    const v = rotateHostRows(hosts, groups, '', null)
    expect(v.total).toBe(4)
    expect(v.chips).toEqual([
      { name: 'Production', count: 2 },
      { name: 'Staging', count: 1 },
      { name: '', count: 1 }
    ])
    expect(v.rows.map((r) => r.host.label)).toEqual(['db-01', 'gate-01', 'web-01', 'web-02'])
  })
  test('lọc chip + tìm theo tên, địa chỉ, nhóm', () => {
    expect(rotateHostRows(hosts, groups, '', 'Production').rows.map((r) => r.host.id)).toEqual(['2', '1'])
    expect(rotateHostRows(hosts, groups, '', '').rows.map((r) => r.host.id)).toEqual(['4'])
    expect(rotateHostRows(hosts, groups, 'stag', null).rows.map((r) => r.host.id)).toEqual(['3'])
    const s = rotateHostRows(hosts, groups, 'web', 'Staging')
    expect(s.rows).toEqual([])
    expect(s.chips).toEqual([{ name: 'Production', count: 2 }])
  })
})

// setHostKey cần node:sqlite — chỉ có khi chạy bằng Electron (xem CLAUDE.md §6)
let VaultService: typeof VaultServiceType | null = null
try {
  await import('node:sqlite')
  VaultService = (await import('../vault/VaultService')).VaultService
} catch {
  // runtime không có node:sqlite
}
const tmpRoots: string[] = []
let vault: VaultServiceType | null = null
afterAll(() => {
  vault?.close()
  for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(VaultService === null)('VaultService.setHostKey', () => {
  test('chỉ đổi key_id — mật khẩu, ghi chú, login script, env giữ nguyên', () => {
    const dir = mkdtempSync(join(tmpdir(), 'infra-vault-rotate-'))
    tmpRoots.push(dir)
    vault = new VaultService!(join(dir, 'vault.db'))
    vault.setup('master-rotate-12345678') // argon2 một lần cho cả describe
    const oldKey = vault.generateKey('old')
    const newKey = vault.generateKey('new')
    const host = vault.saveHost({
      label: 'app-01',
      hostname: '10.20.30.40',
      port: 22,
      username: 'deploy',
      authType: 'key+password',
      keyId: oldKey.id,
      password: 'p@ss',
      notes: 'ghi chú',
      env: { APP_ENV: 'prod' },
      tmux: true
    })
    const before = vault.getHost(host.id)!
    const after = vault.setHostKey(host.id, newKey.id)
    expect(after.keyId).toBe(newKey.id)
    expect({ ...after, keyId: before.keyId }).toEqual(before)
    expect(vault.resolveConnection(host.id).target.password).toBe('p@ss')

    expect(() => vault!.setHostKey(host.id, 'không-có')).toThrow()
    expect(() => vault!.setHostKey('không-có', newKey.id)).toThrow()
    expect(vault.getHost(host.id)!.keyId).toBe(newKey.id)
  })
})
