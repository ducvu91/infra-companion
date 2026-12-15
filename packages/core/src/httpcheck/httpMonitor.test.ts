import { describe, expect, test } from 'vitest'
import {
  httpCheckDetail,
  httpCheckEvents,
  httpCheckGroups,
  httpCheckState,
  httpFleetTotals,
  latencyDelta,
  upStreakSince,
  uptimePercent,
  type HttpCheckResultDto
} from '@infra/shared'
import { sanitizeHttpCheck, sanitizeSlowMs } from './httpCheck'

/** Logic trang URL Monitor — thực thi ở `packages/shared` (renderer không import được core). */

const T0 = 1_760_000_000_000
const row = (i: number, ok: boolean, latencyMs: number | null = ok ? 100 : null, status: number | null = ok ? 200 : 502): HttpCheckResultDto => ({
  checkId: 'c1',
  ts: T0 + i * 60_000,
  ok,
  status,
  latencyMs,
  certDaysLeft: null,
  error: ok ? null : `HTTP ${status}`
})
const last = (ok: boolean, latencyMs: number | null = 100, certDaysLeft: number | null = null) => ({ ok, latencyMs, certDaysLeft })

describe('httpCheckState', () => {
  const on = { enabled: true, slowMs: 500 }
  test('tắt → paused, chưa đo → pending', () => {
    expect(httpCheckState({ enabled: false, slowMs: 0 }, { alerting: true, last: last(false) }).state).toBe('paused')
    expect(httpCheckState(on, undefined).state).toBe('pending')
  })
  test('đã báo → down; fail một lần chưa tới ngưỡng báo → vàng chập chờn', () => {
    expect(httpCheckState(on, { alerting: true, last: last(false) })).toEqual({ state: 'down', warn: null })
    expect(httpCheckState(on, { alerting: false, last: last(false) })).toEqual({ state: 'warn', warn: 'flaky' })
  })
  test('chậm hơn ngưỡng → vàng; đúng bằng ngưỡng vẫn xanh; ngưỡng 0 = tắt', () => {
    expect(httpCheckState(on, { alerting: false, last: last(true, 628) }).warn).toBe('slow')
    expect(httpCheckState(on, { alerting: false, last: last(true, 500) }).state).toBe('up')
    expect(httpCheckState({ enabled: true, slowMs: 0 }, { alerting: false, last: last(true, 9999) }).state).toBe('up')
  })
  test('cert còn dưới 30 ngày → vàng', () => {
    expect(httpCheckState(on, { alerting: false, last: last(true, 100, 20) }).warn).toBe('cert')
    expect(httpCheckState(on, { alerting: false, last: last(true, 100, 30) }).state).toBe('up')
  })
})

describe('httpCheckEvents', () => {
  test('rút sự kiện chuyển trạng thái, mới nhất trước', () => {
    const rows = [row(0, true), row(1, true, 700), row(2, true, 120), row(3, false), row(4, false), row(5, true, 800), row(6, true)]
    const ev = httpCheckEvents(rows, 500)
    expect(ev.map((e) => e.kind)).toEqual(['normal', 'recover', 'down', 'normal', 'slow'])
    expect(ev[2]).toMatchObject({ ts: T0 + 3 * 60_000, status: 502, error: 'HTTP 502' })
    expect(ev[1]!.latencyMs).toBe(800)
  })
  test('khoảng bắt đầu khi đang lỗi/chậm vẫn có sự kiện; đang ổn thì không', () => {
    expect(httpCheckEvents([row(0, false), row(1, false)], 500).map((e) => e.kind)).toEqual(['down'])
    expect(httpCheckEvents([row(0, true, 900)], 500).map((e) => e.kind)).toEqual(['slow'])
    expect(httpCheckEvents([row(0, true), row(1, true)], 500)).toEqual([])
  })
  test('ngưỡng 0 → không có sự kiện chậm; limit cắt từ mới nhất', () => {
    expect(httpCheckEvents([row(0, true), row(1, true, 9999)], 0)).toEqual([])
    const flap = Array.from({ length: 10 }, (_, i) => row(i, i % 2 === 0))
    const ev = httpCheckEvents(flap, 0, 3)
    expect(ev).toHaveLength(3)
    expect(ev[0]!.ts).toBe(T0 + 9 * 60_000)
  })
})

describe('uptimePercent', () => {
  test('làm tròn XUỐNG: 1 fail trong 30 nghìn lần không thành 100%', () => {
    expect(uptimePercent(29_999, 30_000)).toBe(99.99)
    expect(uptimePercent(2, 3)).toBe(66.66)
    expect(uptimePercent(5, 5)).toBe(100)
    expect(uptimePercent(0, 0)).toBeNull()
  })
})

describe('httpCheckDetail', () => {
  test('chia ô đều, ô trống là null, max/avg chỉ của lần ok, p95', () => {
    const rows = [row(0, true, 100), row(1, true, 300), row(2, false), row(9, true, 50)]
    const d = httpCheckDetail('c1', rows, { from: T0, to: T0 + 10 * 60_000, buckets: 5, slowMs: 0, lastFailTs: T0 + 120_000, firstTs: T0 })
    expect(d.buckets).toHaveLength(5)
    expect(d.buckets[0]).toMatchObject({ total: 2, fails: 0, avgMs: 200, maxMs: 300 })
    expect(d.buckets[1]).toMatchObject({ total: 1, fails: 1, avgMs: null, maxMs: null })
    expect(d.buckets[2]).toMatchObject({ total: 0, avgMs: null })
    expect(d.buckets[4]).toMatchObject({ total: 1, avgMs: 50 })
    expect(d).toMatchObject({ total: 4, okCount: 3, uptimePct: 75, avgLatencyMs: 150, p95LatencyMs: 300, lastFailTs: T0 + 120_000 })
    expect(d.events.map((e) => e.kind)).toEqual(['recover', 'down'])
  })
  test('dòng ở đúng mép cuối rơi vào ô cuối, dòng ngoài khoảng bị bỏ', () => {
    const d = httpCheckDetail('c1', [row(-1, true), row(10, true)], { from: T0, to: T0 + 10 * 60_000, buckets: 4, slowMs: 0, lastFailTs: null, firstTs: null })
    expect(d.total).toBe(1)
    expect(d.buckets[3]!.total).toBe(1)
  })
  test('không có dữ liệu', () => {
    const d = httpCheckDetail('c1', [], { from: T0, to: T0 + 1000, buckets: 3, slowMs: 0, lastFailTs: null, firstTs: null })
    expect(d).toMatchObject({ total: 0, uptimePct: null, avgLatencyMs: null, p95LatencyMs: null, events: [] })
  })
})

describe('latencyDelta / upStreakSince', () => {
  test('so với trung bình, âm = nhanh hơn', () => {
    expect(latencyDelta(212, 252)).toBe(-16)
    expect(latencyDelta(300, 200)).toBe(50)
    expect(latencyDelta(null, 200)).toBeNull()
    expect(latencyDelta(100, 0)).toBeNull()
  })
  test('liên tục từ lần fail gần nhất; chưa fail thì từ lần đo đầu; đang fail thì không có', () => {
    expect(upStreakSince({ lastFailTs: 5, firstTs: 1 }, true)).toBe(5)
    expect(upStreakSince({ lastFailTs: null, firstTs: 1 }, true)).toBe(1)
    expect(upStreakSince({ lastFailTs: 5, firstTs: 1 }, false)).toBeNull()
  })
})

const check = (id: string, label: string, group: string, extra: Partial<{ enabled: boolean; slowMs: number; url: string }> = {}) => ({
  id,
  label,
  group,
  url: extra.url ?? `https://${label.toLowerCase().replace(/ /g, '-')}.example.com`,
  enabled: extra.enabled ?? true,
  slowMs: extra.slowMs ?? 500
})

describe('httpCheckGroups', () => {
  const checks = [check('a', 'Shop 10', 'Website'), check('b', 'Shop 2', 'Website'), check('c', 'Gateway', 'API'), check('d', 'Health', ''), check('e', 'Old', 'API', { enabled: false })]
  const sums = { a: { alerting: true, last: last(false) }, b: { alerting: false, last: last(true, 900) }, c: { alerting: false, last: last(true) }, d: undefined }
  test('nhóm A→Z, chưa phân nhóm cuối, trong nhóm so số tự nhiên', () => {
    const g = httpCheckGroups(checks, sums, '', 'all')
    expect(g.map((x) => x.name)).toEqual(['API', 'Website', ''])
    expect(g[1]!.checks.map((c) => c.label)).toEqual(['Shop 2', 'Shop 10'])
  })
  test('lọc theo trạng thái; nhóm rỗng sau lọc thì không hiện', () => {
    expect(httpCheckGroups(checks, sums, '', 'down').flatMap((x) => x.checks.map((c) => c.id))).toEqual(['a'])
    expect(httpCheckGroups(checks, sums, '', 'warn').flatMap((x) => x.checks.map((c) => c.id))).toEqual(['b'])
    expect(httpCheckGroups(checks, sums, '', 'paused').map((x) => x.name)).toEqual(['API'])
  })
  test('tìm khớp tên, URL, tên nhóm', () => {
    expect(httpCheckGroups(checks, sums, 'gateway', 'all').flatMap((x) => x.checks.map((c) => c.id))).toEqual(['c'])
    expect(httpCheckGroups(checks, sums, 'websi', 'all').flatMap((x) => x.checks.map((c) => c.id))).toEqual(['b', 'a'])
    expect(httpCheckGroups(checks, sums, 'health.example', 'all').flatMap((x) => x.checks.map((c) => c.id))).toEqual(['d'])
  })
})

describe('httpFleetTotals', () => {
  test('đếm trạng thái, gộp % và latency có trọng số theo số lần ok, bỏ check đã tắt', () => {
    const checks = [check('a', 'A', ''), check('b', 'B', ''), check('c', 'C', '', { enabled: false })]
    const t = httpFleetTotals(
      checks,
      { a: { alerting: false, last: last(true) }, b: { alerting: true, last: last(false) } },
      {
        a: { checkId: 'a', total: 100, okCount: 100, uptimePct: 100, avgLatencyMs: 100 },
        b: { checkId: 'b', total: 100, okCount: 50, uptimePct: 50, avgLatencyMs: 400 },
        c: { checkId: 'c', total: 100, okCount: 0, uptimePct: 0, avgLatencyMs: null }
      }
    )
    expect(t).toEqual({ total: 3, up: 1, warn: 0, down: 1, paused: 1, pending: 0, uptimePct: 75, avgLatencyMs: 200 })
  })
})

describe('sanitizeHttpCheck — nhóm + ngưỡng chậm', () => {
  test('file cũ không có 2 trường → chưa phân nhóm, tắt ngưỡng', () => {
    const c = sanitizeHttpCheck({ url: 'https://example.com' }, T0)!
    expect(c.group).toBe('')
    expect(c.slowMs).toBe(0)
  })
  test('nhóm cắt khoảng trắng + tối đa 40 ký tự; ngưỡng kẹp vào khoảng', () => {
    const c = sanitizeHttpCheck({ url: 'https://example.com', group: '  API  ', slowMs: 10 }, T0)!
    expect(c.group).toBe('API')
    expect(c.slowMs).toBe(50)
    expect(sanitizeHttpCheck({ url: 'https://example.com', group: 'x'.repeat(80) }, T0)!.group).toHaveLength(40)
    expect(sanitizeSlowMs('abc')).toBe(0)
    expect(sanitizeSlowMs(-5)).toBe(0)
    expect(sanitizeSlowMs(999_999)).toBe(60_000)
    expect(sanitizeSlowMs('750')).toBe(750)
  })
})
