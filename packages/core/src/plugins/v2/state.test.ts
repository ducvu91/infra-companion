import { describe, expect, test } from 'vitest'
import {
  PLUGIN_ACTIVITY_MAX,
  emptyPluginsState,
  grantPluginHost,
  parsePluginsState,
  pluginsInstalledSince,
  serializePluginsState,
  setPluginConsent,
  setPluginEnabled,
  setPluginFavorite,
  syncDiscovered
} from './state'

const P = { id: 'disk-report', name: 'Disk report', version: '1.0.0' }
const consent = { version: '1.0.0', permissions: ['hosts.exec' as const], scripts: {}, hosts: [] as string[] }

describe('syncDiscovered', () => {
  test('plugin mới: tắt, chưa đồng ý, ghi "đã cài"', () => {
    const s = syncDiscovered(emptyPluginsState(), [P], 1000)
    expect(s.plugins['disk-report']).toEqual({ enabled: false, favorite: false, installedAt: 1000, updatedAt: 1000, version: '1.0.0', consent: null })
    expect(s.activity).toEqual([{ ts: 1000, pluginId: 'disk-report', name: 'Disk report', kind: 'installed', version: '1.0.0' }])
  })

  test('không đổi gì → trả lại đúng object cũ (khỏi ghi file)', () => {
    const s = syncDiscovered(emptyPluginsState(), [P], 1000)
    expect(syncDiscovered(s, [P], 2000)).toBe(s)
  })

  test('đổi version → "đã cập nhật", giữ bật/tắt và đồng ý', () => {
    let s = syncDiscovered(emptyPluginsState(), [P], 1000)
    s = setPluginConsent(s, 'disk-report', consent, 'Disk report', 1100)
    s = setPluginEnabled(s, 'disk-report', true, 'Disk report', 1200)
    s = syncDiscovered(s, [{ ...P, version: '1.1.0' }], 2000)
    expect(s.plugins['disk-report']).toMatchObject({ enabled: true, version: '1.1.0', updatedAt: 2000, installedAt: 1000, consent })
    expect(s.activity[0]).toMatchObject({ kind: 'updated', version: '1.1.0' })
  })

  test('thư mục mất → bỏ hẳn (cài lại phải đồng ý lại), ghi "đã gỡ" với tên cũ', () => {
    let s = syncDiscovered(emptyPluginsState(), [P], 1000)
    s = setPluginConsent(s, 'disk-report', consent, 'Disk report', 1100)
    s = syncDiscovered(s, [], 2000)
    expect(s.plugins['disk-report']).toBeUndefined()
    expect(s.activity[0]).toMatchObject({ kind: 'removed', name: 'Disk report' })
    s = syncDiscovered(s, [P], 3000)
    expect(s.plugins['disk-report']?.consent).toBeNull()
  })

  test(`nhật ký giữ tối đa ${PLUGIN_ACTIVITY_MAX} dòng, mới nhất trước`, () => {
    let s = syncDiscovered(emptyPluginsState(), [P], 0)
    for (let i = 1; i <= PLUGIN_ACTIVITY_MAX + 10; i++) s = setPluginEnabled(s, 'disk-report', i % 2 === 1, 'Disk report', i)
    expect(s.activity).toHaveLength(PLUGIN_ACTIVITY_MAX)
    expect(s.activity[0]!.ts).toBe(PLUGIN_ACTIVITY_MAX + 10)
  })
})

describe('các thao tác', () => {
  test('bật/tắt ghi nhật ký, lặp lại thì không', () => {
    let s = syncDiscovered(emptyPluginsState(), [P], 0)
    s = setPluginEnabled(s, 'disk-report', true, 'Disk report', 1)
    expect(setPluginEnabled(s, 'disk-report', true, 'Disk report', 2)).toBe(s)
    expect(s.activity[0]).toMatchObject({ kind: 'enabled' })
  })

  test('đánh dấu sao không ghi nhật ký', () => {
    const s0 = syncDiscovered(emptyPluginsState(), [P], 0)
    const s1 = setPluginFavorite(s0, 'disk-report', true)
    expect(s1.plugins['disk-report']?.favorite).toBe(true)
    expect(s1.activity).toEqual(s0.activity)
  })

  test('cấp host chỉ khi đã có bản đồng ý', () => {
    let s = syncDiscovered(emptyPluginsState(), [P], 0)
    expect(grantPluginHost(s, 'disk-report', 'app-01')).toBe(s)
    s = setPluginConsent(s, 'disk-report', consent, 'Disk report', 1)
    s = grantPluginHost(s, 'disk-report', 'app-01')
    expect(s.plugins['disk-report']?.consent?.hosts).toEqual(['app-01'])
    expect(grantPluginHost(s, 'disk-report', 'app-01')).toBe(s)
  })

  test('plugin không có trong trạng thái → không đổi gì', () => {
    const s = emptyPluginsState()
    expect(setPluginEnabled(s, 'ghost', true, 'Ghost', 1)).toBe(s)
  })

  test('đếm plugin cài trong tuần', () => {
    const s = syncDiscovered(emptyPluginsState(), [P, { id: 'other', name: 'Other', version: '1.0.0' }], 5000)
    expect(pluginsInstalledSince(s, 4000)).toBe(2)
    expect(pluginsInstalledSince(s, 6000)).toBe(0)
  })
})

describe('parsePluginsState', () => {
  test('ghi rồi đọc lại y nguyên', () => {
    let s = syncDiscovered(emptyPluginsState(), [P], 1000)
    s = setPluginConsent(s, 'disk-report', { ...consent, scripts: { du: 'a'.repeat(64) }, hosts: ['app-01'] }, 'Disk report', 1100)
    expect(parsePluginsState(serializePluginsState(s))).toEqual(s)
  })

  test.each([[null], [''], ['{'], ['[]'], ['{"version":2}']])('file trống/hỏng %j → trạng thái trống', (text) => {
    expect(parsePluginsState(text)).toEqual(emptyPluginsState())
  })

  test('bỏ phần sai, giữ phần đúng — sai thì nghiêng về an toàn (tắt, chưa đồng ý)', () => {
    const s = parsePluginsState(
      JSON.stringify({
        version: 1,
        plugins: {
          'disk-report': { enabled: 'yes', consent: { permissions: ['hosts.exec', 'root'], scripts: { du: 'zz', ok: 'b'.repeat(64) }, hosts: ['app-01', '../x', 'app-01'] } },
          '../evil': { enabled: true }
        },
        activity: [{ ts: 1, pluginId: 'disk-report', name: 'D', kind: 'hacked', version: '1' }, { ts: 2, pluginId: 'disk-report', name: 'D', kind: 'enabled', version: '1' }]
      })
    )
    expect(Object.keys(s.plugins)).toEqual(['disk-report'])
    expect(s.plugins['disk-report']).toMatchObject({ enabled: false, favorite: false })
    expect(s.plugins['disk-report']!.consent).toEqual({ version: '', permissions: ['hosts.exec'], scripts: { ok: 'b'.repeat(64) }, hosts: ['app-01'] })
    expect(s.activity.map((a) => a.kind)).toEqual(['enabled'])
  })
})
