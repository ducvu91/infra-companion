import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import type { HostInput } from '@infra/shared'
import type { VaultService as VaultServiceType } from './VaultService'
import { vaultTemplate } from './testVaultTemplate'

/**
 * Phân giải host CHƯA LƯU cho nút "Thử kết nối" trong hộp Thêm / Sửa host, và máy đích VNC/RDP.
 * Cần `node:sqlite` (Node >= 22.5) — Node 20 tự skip (xem hướng dẫn ở vaultMerge.test.ts).
 */
let VaultService: typeof VaultServiceType | null = null
try {
  await import('node:sqlite')
  VaultService = (await import('./VaultService')).VaultService
} catch {
  // node:sqlite không có trên runtime này
}

const draft = (over: Partial<HostInput> = {}): HostInput => ({
  label: 'app-01',
  protocol: 'ssh',
  hostname: '203.0.113.10',
  port: 22,
  username: 'deploy',
  authType: 'password',
  ...over
})

describe.skipIf(VaultService === null)('resolveDraft', () => {
  let template: ReturnType<typeof vaultTemplate>
  let v: VaultServiceType
  beforeAll(() => {
    template = vaultTemplate(VaultService!, 'draft')
    v = template.make()
  })
  afterAll(() => template.dispose())

  test('host mới: dùng đúng thứ đang gõ và KHÔNG ghi gì vào vault', () => {
    const before = v.listHosts().length
    const r = v.resolveDraft(draft({ password: 'typed-1' }))
    expect(r.target).toMatchObject({ host: '203.0.113.10', port: 22, username: 'deploy', password: 'typed-1', needsPassword: false })
    expect(r.hops).toEqual([])
    expect(v.listHosts()).toHaveLength(before)
  })

  test('đang sửa: ô mật khẩu để trống thì dùng mật khẩu đã lưu, gõ mới thì dùng cái mới, bấm xoá thì phải hỏi', () => {
    const saved = v.saveHost(draft({ label: 'app-02', password: 'stored-2' }))
    expect(v.resolveDraft(draft({ id: saved.id, hostname: '203.0.113.11' })).target).toMatchObject({ host: '203.0.113.11', password: 'stored-2' })
    expect(v.resolveDraft(draft({ id: saved.id, password: 'typed-2' })).target.password).toBe('typed-2')
    const cleared = v.resolveDraft(draft({ id: saved.id, password: null })).target
    expect(cleared.password).toBeUndefined()
    expect(cleared.needsPassword).toBe(true)
    // Thử xong thì bản đã lưu vẫn nguyên: địa chỉ cũ, mật khẩu cũ
    expect(v.resolveConnection(saved.id).target).toMatchObject({ host: '203.0.113.10', password: 'stored-2' })
  })

  test('bước bí mật của login script để trống thì lấy giá trị đã lưu cùng vị trí', () => {
    const steps = [
      { expect: '', send: 'su - admin', secret: false },
      { expect: 'assword', send: 'su-pass', secret: true }
    ]
    const saved = v.saveHost(draft({ label: 'app-03', password: 'x', loginSteps: steps }))
    const shown = saved.loginSteps!
    expect(shown[1]!.send).toBe('') // renderer không bao giờ thấy giá trị thật
    expect(v.resolveDraft(draft({ id: saved.id, loginSteps: shown })).loginSteps[1]!.send).toBe('su-pass')
    expect(v.resolveDraft(draft({ id: saved.id, loginSteps: null })).loginSteps).toEqual([])
  })

  test('kế thừa username và jump host từ nhóm như khi nối thật', () => {
    const gate = v.saveHost(draft({ label: 'gate-01', hostname: 'gate.example.com', username: 'admin', password: 'gate-pass' }))
    const group = v.saveGroup({ name: 'Production', username: 'deploy', jumpChain: [gate.id] })
    const r = v.resolveDraft(draft({ groupId: group.id, username: null, password: 'p' }))
    expect(r.target.username).toBe('deploy')
    expect(r.hops.map((h) => [h.label, h.password])).toEqual([['gate-01', 'gate-pass']])
  })

  test('không tự nhảy qua chính mình khi đang sửa một host', () => {
    const self = v.saveHost(draft({ label: 'app-04', password: 'p' }))
    expect(v.resolveDraft(draft({ id: self.id, jumpChain: [self.id] })).hops).toEqual([])
  })

  test('SSH thiếu username (kể cả từ nhóm) thì báo lỗi nêu tên host', () => {
    expect(() => v.resolveDraft(draft({ label: 'app-05', username: null }))).toThrow(/app-05/)
  })

  test('host đã bị xoá trong lúc đang sửa → báo lỗi, không âm thầm coi là host mới', () => {
    expect(() => v.resolveDraft(draft({ id: 'gone' }))).toThrow()
  })
})

describe.skipIf(VaultService === null)('máy đích không đăng nhập bằng SSH (VNC/RDP)', () => {
  let template: ReturnType<typeof vaultTemplate>
  let v: VaultServiceType
  beforeAll(() => {
    template = vaultTemplate(VaultService!, 'remote-desktop')
    v = template.make()
  })
  afterAll(() => template.dispose())

  test('VNC không có username vẫn mở được, đi xuyên gate SSH', () => {
    const gate = v.saveHost(draft({ label: 'gate-01', hostname: 'gate.example.com', password: 'gate-pass' }))
    const vnc = v.saveHost(draft({ label: 'web-01', protocol: 'vnc', port: 5900, username: null, authType: null, jumpChain: [gate.id] }))
    const r = v.resolveConnection(vnc.id)
    expect(r.target).toMatchObject({ host: '203.0.113.10', port: 5900, username: '', needsPassword: false })
    expect(r.hops[0]).toMatchObject({ label: 'gate-01', password: 'gate-pass' })
  })

  test('nhóm đặt sẵn "xác thực bằng key" không bắt máy RDP phải có key; username vẫn kế thừa', () => {
    const group = v.saveGroup({ name: 'Staging', username: 'admin', authType: 'key' })
    const rdp = v.saveHost(draft({ label: 'web-02', protocol: 'rdp', port: 3389, username: null, authType: null, groupId: group.id }))
    expect(v.resolveConnection(rdp.id).target).toMatchObject({ username: 'admin', needsPassword: false })
  })

  test('hop thiếu username vẫn là lỗi: hop nào cũng phải đăng nhập SSH', () => {
    const bad = v.saveHost(draft({ label: 'gate-02', username: null }))
    const vnc = v.saveHost(draft({ label: 'web-03', protocol: 'vnc', port: 5900, username: null, authType: null, jumpChain: [bad.id] }))
    expect(() => v.resolveConnection(vnc.id)).toThrow(/gate-02/)
  })
})
