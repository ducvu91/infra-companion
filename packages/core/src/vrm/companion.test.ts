import { describe, expect, it } from 'vitest'
import {
  alphaBounds,
  BUBBLE_ACTIONS_MAX,
  bubbleText,
  confettiBurst,
  confettiEndMs,
  dozeNod,
  DOZE_NOD_MS,
  eventActions,
  isNightHour,
  isPngBytes,
  pickTipKind,
  pickToolIntro,
  REST_IDLE_DAY_MS,
  REST_IDLE_NIGHT_MS,
  restDue,
  snapshotFileName,
  snapshotScale,
  SNAPSHOT_MAX_SCALE,
  SNAPSHOT_MAX_SIDE,
  TOOL_INTRO_DESC_MAX,
  TOOL_INTRO_GAP_MS,
  TOOL_INTRO_IDS,
  TOOL_INTRO_PER_DAY,
  TOOL_INTRO_TOTAL,
  toolIntroLeft,
  toolIntroLine
} from '@infra/shared'

/** rng lặp lại được: test không phụ thuộc may rủi. */
function seq(...values: number[]): () => number {
  let i = 0
  return () => values[i++ % values.length]!
}

describe('pháo giấy', () => {
  it('đủ số mảnh, mảnh đầu ra ngay, toả cả hai bên', () => {
    const ps = confettiBurst(Math.random, 20)
    expect(ps).toHaveLength(20)
    expect(ps[0]!.delayMs).toBe(0)
    // Bắn sang CẢ hai phía — dồn một phía là trông như gió thổi, không phải tung pháo
    expect(ps.some((p) => p.dx < -1)).toBe(true)
    expect(ps.some((p) => p.dx > 1)).toBe(true)
  })

  it('mọi mảnh bay lên rồi rơi xuống, xoay, và có hạn', () => {
    for (const p of confettiBurst(seq(0, 0.5, 0.99), 30)) {
      expect(p.up).toBeGreaterThan(0)
      expect(p.fall).toBeGreaterThan(0)
      expect(Math.abs(p.rot)).toBeGreaterThanOrEqual(240)
      expect(p.lifeMs).toBeGreaterThanOrEqual(1700)
      expect(p.lifeMs).toBeLessThanOrEqual(2500)
      expect(p.delayMs).toBeLessThanOrEqual(300)
      // Rơi xuống DƯỚI điểm bắn (qua đầu, xuống quanh vai) chứ không tắt giữa không trung
      expect(p.fall).toBeGreaterThan(p.up)
    }
  })

  it('màu xoay vòng trong bảng màu của nơi vẽ', () => {
    const ps = confettiBurst(Math.random, 12, 4)
    expect(new Set(ps.map((p) => p.color))).toEqual(new Set([0, 1, 2, 3]))
  })

  it('số mảnh vô lý vẫn ra ít nhất một mảnh; mốc kết thúc là mảnh muộn nhất', () => {
    expect(confettiBurst(Math.random, 0)).toHaveLength(1)
    expect(confettiEndMs([])).toBe(0)
    const ps = confettiBurst(seq(0.3), 5)
    expect(confettiEndMs(ps)).toBe(Math.max(...ps.map((p) => p.delayMs + p.lifeMs)))
  })
})

describe('chữ trong bong bóng', () => {
  it('"đã ổn lại" luôn có ✅, không thêm lần hai', () => {
    // Monitoring/Replication tự viết tiêu đề không có dấu này; URL/tunnel thì có sẵn
    expect(bubbleText('recover', 'app-01: CPU đã về bình thường')).toBe('✅ app-01: CPU đã về bình thường')
    expect(bubbleText('recover', '✅ [web] đã lên lại')).toBe('✅ [web] đã lên lại')
  })

  it('cảnh báo giữ nguyên chữ', () => {
    expect(bubbleText('alert', '  app-01: load 12  ')).toBe('app-01: load 12')
  })
})

describe('nút trên bong bóng cảnh báo', () => {
  const alert = { kind: 'alert' as const, severity: 'warning' as const, hostId: 'h1' }

  it('Monitoring: mở Monitoring, rồi Phân tích log của đúng host đó', () => {
    expect(eventActions({ ...alert, source: 'monitor' })).toEqual([
      { tool: 'monitor', hostId: 'h1' },
      { tool: 'log-report', hostId: 'h1' }
    ])
  })

  it('không có host thì không mời Phân tích log (không biết xem log máy nào)', () => {
    expect(eventActions({ ...alert, source: 'monitor', hostId: null })).toEqual([{ tool: 'monitor', hostId: null }])
  })

  it('mỗi nguồn mở đúng công cụ của nó', () => {
    expect(eventActions({ ...alert, source: 'http' })[0]!.tool).toBe('http-checks')
    expect(eventActions({ ...alert, source: 'replication' })[0]!.tool).toBe('replication')
    expect(eventActions({ ...alert, source: 'tunnel' })[0]!.tool).toBe('tunnels')
    expect(eventActions({ ...alert, source: 'watcher' })[0]!.tool).toBe('monitor')
    expect(eventActions({ ...alert, source: 'map' })[0]!.tool).toBe('infra-map')
  })

  it('hết lỗi, mức info, hay nguồn không có công cụ riêng → không có nút', () => {
    expect(eventActions({ ...alert, kind: 'recover', source: 'monitor' })).toEqual([])
    expect(eventActions({ ...alert, severity: 'info', source: 'monitor' })).toEqual([])
    expect(eventActions({ ...alert, kind: 'info', source: 'http' })).toEqual([])
    expect(eventActions({ ...alert, source: 'terminal' })).toEqual([])
    expect(eventActions({ ...alert, source: 'user' })).toEqual([])
  })

  it('không bao giờ quá số nút tối đa', () => {
    for (const source of ['monitor', 'watcher', 'http', 'replication', 'tunnel', 'map'] as const) {
      expect(eventActions({ ...alert, severity: 'critical', source }).length).toBeLessThanOrEqual(BUBBLE_ACTIONS_MAX)
    }
  })
})

describe('ngủ gật', () => {
  it('về đêm là 23:00 tới trước 05:00', () => {
    expect([23, 0, 3, 4].every(isNightHour)).toBe(true)
    expect([5, 12, 22].some(isNightHour)).toBe(false)
    expect(isNightHour(Number.NaN)).toBe(false)
  })

  it('ban ngày chờ lâu hơn ban đêm', () => {
    expect(REST_IDLE_NIGHT_MS).toBeLessThan(REST_IDLE_DAY_MS)
    expect(restDue(REST_IDLE_NIGHT_MS, 14)).toBe(false)
    expect(restDue(REST_IDLE_DAY_MS, 14)).toBe(true)
    expect(restDue(REST_IDLE_NIGHT_MS, 1)).toBe(true)
    expect(restDue(REST_IDLE_NIGHT_MS - 1, 1)).toBe(false)
  })

  it('số hỏng thì không ngủ', () => {
    expect(restDue(-1, 1)).toBe(false)
    expect(restDue(Number.NaN, 1)).toBe(false)
  })

  it('nhịp gật gù: gục dần, giật ngẩng lên, nghỉ — nằm trong [0, 1] và liền mạch', () => {
    const N = 700
    let prev = dozeNod(0)
    let maxJump = 0
    let peak = 0
    for (let i = 1; i <= N * 2; i++) {
      const v = dozeNod((i / N) * DOZE_NOD_MS)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
      maxJump = Math.max(maxJump, Math.abs(v - prev))
      peak = Math.max(peak, v)
      prev = v
    }
    expect(peak).toBeGreaterThan(0.99)
    // 700 mẫu mỗi nhịp ≈ 10 ms/mẫu: bước nhảy lớn = có frame giật
    expect(maxJump).toBeLessThan(0.05)
    expect(dozeNod(0)).toBe(0)
    expect(dozeNod(DOZE_NOD_MS * 0.5)).toBeGreaterThan(0.5)
    expect(dozeNod(DOZE_NOD_MS * 0.9)).toBe(0)
  })

  it('gục lâu hơn hẳn lúc ngẩng lên', () => {
    const at = (p: number): number => dozeNod(p * DOZE_NOD_MS)
    // Ngẩng lên xong trong < 10% nhịp, gục thì mất > 60%
    expect(at(0.6)).toBeGreaterThan(0.8)
    expect(at(0.79)).toBeLessThan(0.05)
  })

  it('đầu vào hỏng → 0', () => {
    expect(dozeNod(Number.NaN)).toBe(0)
    expect(dozeNod(100, 0)).toBe(0)
    expect(dozeNod(-DOZE_NOD_MS * 0.5)).toBeCloseTo(dozeNod(DOZE_NOD_MS * 0.5), 10)
  })
})

describe('giới thiệu công cụ', () => {
  const now = 10 * 24 * 60 * 60_000
  const base = { candidates: TOOL_INTRO_IDS, used: [] as string[], introduced: [] as string[], shownAt: [] as number[], now }

  it('chọn công cụ đầu tiên chưa dùng và chưa giới thiệu', () => {
    expect(pickToolIntro(base)).toBe(TOOL_INTRO_IDS[0])
    expect(pickToolIntro({ ...base, used: [TOOL_INTRO_IDS[0]!] })).toBe(TOOL_INTRO_IDS[1])
    expect(pickToolIntro({ ...base, introduced: [TOOL_INTRO_IDS[0]!], shownAt: [0] })).toBe(TOOL_INTRO_IDS[1])
  })

  it('chưa đủ khoảng cách từ lần trước → im', () => {
    const one = { ...base, introduced: ['x'], shownAt: [now - TOOL_INTRO_GAP_MS + 1] }
    expect(pickToolIntro(one)).toBeNull()
    expect(pickToolIntro({ ...one, shownAt: [now - TOOL_INTRO_GAP_MS] })).not.toBeNull()
  })

  it('không quá số lần mỗi ngày', () => {
    const hour = 60 * 60_000
    const shownAt = Array.from({ length: TOOL_INTRO_PER_DAY }, (_, i) => now - (i + 1) * 3 * hour)
    expect(pickToolIntro({ ...base, introduced: ['a', 'b'], shownAt })).toBeNull()
    // Qua 24 giờ thì lại được
    const old = shownAt.map((t) => t - 24 * hour)
    expect(pickToolIntro({ ...base, introduced: ['a', 'b'], shownAt: old })).not.toBeNull()
  })

  it('đủ tổng số lần thì thôi hẳn, dù còn công cụ chưa dùng', () => {
    const introduced = Array.from({ length: TOOL_INTRO_TOTAL }, (_, i) => `t${i}`)
    expect(pickToolIntro({ ...base, introduced })).toBeNull()
    expect(toolIntroLeft({ ...base, introduced })).toBe(false)
  })

  it('đã dùng/giới thiệu hết thì không còn gì', () => {
    expect(pickToolIntro({ ...base, used: [...TOOL_INTRO_IDS] })).toBeNull()
    expect(toolIntroLeft({ ...base, used: [...TOOL_INTRO_IDS] })).toBe(false)
    expect(toolIntroLeft(base)).toBe(true)
  })

  it('xen kẽ gợi ý thao tác và giới thiệu công cụ', () => {
    expect(pickTipKind(true, true, null)).toBe('gesture')
    expect(pickTipKind(true, true, 'gesture')).toBe('tool')
    expect(pickTipKind(true, true, 'tool')).toBe('gesture')
    expect(pickTipKind(false, true, 'tool')).toBe('tool')
    expect(pickTipKind(true, false, 'gesture')).toBe('gesture')
    expect(pickTipKind(false, false, null)).toBeNull()
  })

  it('câu giới thiệu cắt mô tả dài ở ranh giới từ', () => {
    const long = 'Các bước làm việc hay gặp có sẵn (whitelist IP theo iptables/firewalld/ufw, cron, allow/deny IP nginx/Apache, vhost, SSL, siết SSH…) với lệnh chép'
    const line = toolIntroLine('📚 Runbook', long)
    expect(line.startsWith('Onii~ chưa mở 📚 Runbook lần nào nè: ')).toBe(true)
    expect(line.endsWith('…')).toBe(true)
    const desc = line.slice(line.indexOf(': ') + 2, -1)
    expect(desc.length).toBeLessThanOrEqual(TOOL_INTRO_DESC_MAX)
    expect(long.startsWith(desc)).toBe(true)
    expect(toolIntroLine('X', ' ngắn  gọn ')).toBe('Onii~ chưa mở X lần nào nè: ngắn gọn')
  })
})

describe('chụp ảnh PNG', () => {
  it('phóng cho cạnh dài chạm trần, không quá 4 lần, không nhỏ hơn 1', () => {
    expect(snapshotScale(200, 512)).toBe(SNAPSHOT_MAX_SCALE)
    expect(snapshotScale(400, 1024)).toBe(SNAPSHOT_MAX_SIDE / 1024)
    expect(snapshotScale(3000, 4000)).toBe(1)
    expect(snapshotScale(0, 0)).toBe(1)
    expect(snapshotScale(Number.NaN, 10)).toBe(1)
  })

  it('khung cắt ôm đúng pixel có alpha, nới lề và kẹp trong ảnh', () => {
    const w = 10
    const h = 8
    const px = new Uint8ClampedArray(w * h * 4)
    const set = (x: number, y: number, a: number): void => {
      px[(y * w + x) * 4 + 3] = a
    }
    set(3, 2, 255)
    set(6, 5, 200)
    set(9, 7, 4) // viền khử răng cưa — dưới ngưỡng, không tính
    expect(alphaBounds(px, w, h)).toEqual({ x: 3, y: 2, w: 4, h: 4 })
    expect(alphaBounds(px, w, h, 8, 2)).toEqual({ x: 1, y: 0, w: 8, h: 8 })
    expect(alphaBounds(px, w, h, 8, 50)).toEqual({ x: 0, y: 0, w, h })
  })

  it('ảnh trống hoặc kích thước sai → null', () => {
    expect(alphaBounds(new Uint8ClampedArray(16), 2, 2)).toBeNull()
    expect(alphaBounds(new Uint8ClampedArray(4), 2, 2)).toBeNull()
    expect(alphaBounds(new Uint8ClampedArray(0), 0, 0)).toBeNull()
  })

  it('nhận ra chữ ký PNG', () => {
    expect(isPngBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(true)
    expect(isPngBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBe(false)
    expect(isPngBytes(new Uint8Array([0x89, 0x50]))).toBe(false)
    expect(isPngBytes(null)).toBe(false)
  })

  it('tên file: bỏ ký tự cấm, có mốc giờ, tên rỗng dùng "assistant"', () => {
    const at = new Date(2026, 11, 17, 9, 5)
    expect(snapshotFileName('Lavender Cat.vrm', at)).toBe('Lavender-Cat-20261217-0905.png')
    expect(snapshotFileName('a<b>:c/d\\e|f?g*h"', at)).toBe('a-b-c-d-e-f-g-h-20261217-0905.png')
    expect(snapshotFileName('', at)).toBe('assistant-20261217-0905.png')
    expect(snapshotFileName(null, at)).toBe('assistant-20261217-0905.png')
    expect(snapshotFileName('...', at)).toBe('assistant-20261217-0905.png')
  })
})
