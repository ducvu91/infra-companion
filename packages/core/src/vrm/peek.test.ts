import { describe, expect, it } from 'vitest'
import {
  VRM_PEEK,
  introRiseKeyframes,
  peekDelayMs,
  peekHomeSinkKeyframes,
  peekSideFrames,
  peekSpotRiseKeyframes,
  peekSpotSinkKeyframes,
  pickPeekSpot,
  type PeekCanvas,
  type PeekRect,
  type PeekSpot
} from '@infra/shared'

const seq = (...xs: number[]): (() => number) => {
  let i = 0
  return () => xs[i++ % xs.length]!
}
const R = (left: number, top: number, right: number, bottom: number): PeekRect => ({ left, top, right, bottom })
/** Số ngẫu nhiên có hạt giống (mulberry32) — test lặp lại được mà vẫn quét nhiều trường hợp. */
const seeded = (seed: number): (() => number) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = a
    x = Math.imul(x ^ (x >>> 15), x | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}
const VIEW = R(0, 0, 1600, 876)
const HOME = R(1400, 430, 1550, 870)

describe('peekDelayMs — 2 tới 3 phút một lần', () => {
  it('nằm trong [2, 3] phút, kể cả khi rand trả số ngoài [0, 1)', () => {
    for (const r of [0, 0.5, 0.999, -3, 7]) {
      const ms = peekDelayMs(() => r)
      expect(ms).toBeGreaterThanOrEqual(120_000)
      expect(ms).toBeLessThanOrEqual(180_000)
    }
  })
})

describe('pickPeekSpot', () => {
  // Thứ tự rand trong một lần bốc: khung → kiểu (nếu khung đủ cao cho cả hai) → độ cao (nếu giữa khung) → x
  const base = { view: VIEW, home: HOME, showW: 150, showH: 140, ringRy: 30 }
  const pad = VRM_PEEK.padPx
  const gap = VRM_PEEK.homeGapPx

  it('kiểu mép: trồi ở mép DƯỚI khung, phần lộ ra nằm trọn trong bề ngang khung', () => {
    const spot = pickPeekSpot({ ...base, candidates: [R(300, 100, 1200, 700)] }, seq(0, 0.99, 0.5))!
    expect(spot.kind).toBe('edge')
    expect(spot.index).toBe(0)
    expect(spot.lineY).toBe(700)
    expect(spot.x - 75).toBeGreaterThanOrEqual(300 + pad)
    expect(spot.x + 75).toBeLessThanOrEqual(1200 - pad)
  })

  it('kiểu giữa khung: đầu không chạm trần, nửa trước vòng sáng còn trong khung', () => {
    for (const r of [0, 0.5, 0.999]) {
      const spot = pickPeekSpot({ ...base, candidates: [R(300, 100, 1200, 700)] }, seq(0, 0.1, r, 0.5))!
      expect(spot.kind).toBe('floor')
      expect(spot.lineY - 140).toBeGreaterThanOrEqual(100 + pad - 0.5)
      expect(spot.lineY + 30).toBeLessThanOrEqual(700 - pad + 0.5)
    }
  })

  it('khung chỉ đủ cao cho đầu + ngực thì chỉ trồi ở mép', () => {
    for (const r of [0, 0.3, 0.999]) {
      expect(pickPeekSpot({ ...base, candidates: [R(300, 500, 1200, 700)] }, seq(0, r, r, r))!.kind).toBe('edge')
    }
  })

  it('bỏ khung quá hẹp cho phần lộ ra, hoặc quá thấp cho đầu + ngực', () => {
    expect(pickPeekSpot({ ...base, candidates: [R(300, 100, 440, 700)] }, Math.random)).toBeNull()
    expect(pickPeekSpot({ ...base, candidates: [R(300, 600, 1200, 700)] }, Math.random)).toBeNull()
  })

  it('khung thò ra ngoài cửa sổ: chỉ tính phần nằm trong, mép dưới là mép vùng làm việc', () => {
    const spot = pickPeekSpot({ ...base, candidates: [R(-200, 300, 900, 2000)] }, seq(0, 0.99, 0))!
    expect(spot.lineY).toBe(876)
    expect(spot.clip.left).toBe(0)
    expect(spot.x - 75).toBeGreaterThanOrEqual(pad)
  })

  it('không bao giờ ló đè lên chỗ nhân vật đang đứng (quét nhiều lần bốc, cả hai kiểu)', () => {
    const kinds = new Set<string>()
    for (let seed = 1; seed <= 300; seed++) {
      const spot = pickPeekSpot({ ...base, candidates: [R(0, 300, 1600, 860), R(0, 0, 1600, 876)] }, seeded(seed))!
      kinds.add(spot.kind)
      const sameBand = spot.lineY - 140 < HOME.bottom + gap && HOME.top - gap < spot.lineY + 30
      if (sameBand) {
        expect(spot.x + 75 <= HOME.left - gap || spot.x - 75 >= HOME.right + gap).toBe(true)
      }
    }
    expect(kinds).toEqual(new Set(['edge', 'floor']))
  })

  it('khung chỉ có chỗ ngay trên đầu nhân vật thì bỏ', () => {
    expect(pickPeekSpot({ ...base, candidates: [R(1380, 300, 1580, 860)] }, Math.random)).toBeNull()
  })

  it('lần sau cách xa chỗ lần trước nếu có chỗ như vậy', () => {
    const cands = [R(0, 0, 600, 400), R(700, 0, 1300, 400)]
    const last = { x: 300, y: 400 }
    const far = VRM_PEEK.moveAwayW * 150
    for (let seed = 1; seed <= 200; seed++) {
      const spot = pickPeekSpot({ ...base, candidates: cands, last }, seeded(seed))!
      expect(Math.hypot(spot.x - last.x, spot.lineY - last.y)).toBeGreaterThanOrEqual(far)
    }
  })

  it('chỉ còn chỗ gần lần trước thì vẫn ló — lấy chỗ xa nhất trong các lần bốc', () => {
    // Khung vừa khít phần lộ ra: mọi chỗ đều trong vòng `far` quanh lần trước
    const spot = pickPeekSpot({ ...base, candidates: [R(100, 200, 300, 380)], last: { x: 200, y: 380 } }, seeded(7))
    expect(spot).not.toBeNull()
    expect(spot!.index).toBe(0)
  })

  it('nhiều khung: lần lượt ra nhiều chỗ khác nhau chứ không dính một chỗ', () => {
    const cands = [R(0, 0, 600, 400), R(700, 0, 1300, 400), R(0, 420, 900, 876)]
    let last: { x: number; y: number } | null = null
    const seen = new Set<string>()
    const rand = seeded(42)
    for (let i = 0; i < 12; i++) {
      const spot: PeekSpot = pickPeekSpot({ ...base, candidates: cands, last }, rand)!
      seen.add(`${spot.index}:${spot.kind}`)
      last = { x: spot.x, y: spot.lineY }
    }
    expect(seen.size).toBeGreaterThanOrEqual(4)
  })

  it('kích thước vô nghĩa (0, NaN) → không ló', () => {
    expect(pickPeekSpot({ ...base, showW: 0, candidates: [R(0, 0, 900, 900)] }, Math.random)).toBeNull()
    expect(pickPeekSpot({ ...base, showH: Number.NaN, candidates: [R(0, 0, 900, 900)] }, Math.random)).toBeNull()
  })
})

/** "translate(12px, 34px)" → [12, 34] ; "inset(1px 2px 3px 4px)" → [1, 2, 3, 4] (trên, phải, dưới, trái) */
const tr = (s: string): number[] => s.match(/-?[\d.]+(?=px)/g)!.map(Number)

describe('khung hình ló lên ở chỗ đích', () => {
  // Canvas 300×440 đứng ở góc dưới phải, phóng 1,2 lần (đang đi dạo dở)
  const canvas: PeekCanvas = { left: 1300, top: 380, w: 300, h: 440, scale: 1.2, cx: 150, cutY: 150 }
  const spot: PeekSpot = { index: 0, kind: 'edge', x: 600, lineY: 700, clip: R(300, 200, 1100, 700) }
  const rise = peekSpotRiseKeyframes(canvas, spot)
  const onScreen = (k: { transform: string; clipPath: string }) => {
    const [dx, dy] = tr(k.transform)
    const [top, right, bottom, left] = tr(k.clipPath)
    const s = canvas.scale
    return {
      bodyX: canvas.left + s * (canvas.cx + dx!),
      cutLine: canvas.top + s * (canvas.h - bottom! + dy!),
      clipLeft: canvas.left + s * (left! + dx!),
      clipRight: canvas.left + s * (canvas.w - right! + dx!),
      clipTop: canvas.top + s * (top! + dy!),
      chestY: canvas.top + s * (canvas.cutY + dy!),
      canvasTop: canvas.top + s * dy!
    }
  }

  it('thân người đứng đúng tâm chỗ ló, đường cắt đứng YÊN ở mép khung suốt lượt trồi', () => {
    for (const k of rise) {
      const p = onScreen(k)
      expect(p.bodyX).toBeCloseTo(600, 0)
      expect(p.cutLine).toBeCloseTo(700, 0)
      // Phần hiện ra không bao giờ tràn khỏi khung đích
      expect(p.clipLeft).toBeGreaterThanOrEqual(300 - 0.5)
      expect(p.clipRight).toBeLessThanOrEqual(1100 + 0.5)
    }
  })

  it('canvas thò ra ngoài mép khung (ló sát mép trái) thì bị cắt đúng ở mép khung', () => {
    const edge: PeekSpot = { ...spot, x: 400 }
    for (const k of peekSpotRiseKeyframes(canvas, edge)) expect(onScreen(k).clipLeft).toBeCloseTo(300, 0)
  })

  it('khung đầu chưa lộ gì; khung cuối lộ tới ngực', () => {
    expect(onScreen(rise[0]!).canvasTop).toBeCloseTo(700, 0)
    expect(onScreen(rise[1]!).chestY).toBeCloseTo(700, 0)
  })

  it('đường cắt trên không xén đỉnh đầu khi khung đủ cao', () => {
    for (const k of rise) expect(tr(k.clipPath)[0]).toBe(0)
  })

  it('trồi giữa khung: đường cắt đứng yên ở tâm vòng sáng, ngực tới đúng đó', () => {
    const floor: PeekSpot = { ...spot, kind: 'floor', lineY: 480 }
    const frames = peekSpotRiseKeyframes(canvas, floor)
    for (const k of frames) expect(onScreen(k).cutLine).toBeCloseTo(480, 0)
    expect(onScreen(frames[0]!).canvasTop).toBeCloseTo(480, 0)
    expect(onScreen(frames[1]!).chestY).toBeCloseTo(480, 0)
    // Đỉnh đầu (480 − 150·1,2 = 300) vẫn dưới trần khung (200) → không bị xén
    expect(onScreen(frames[1]!).clipTop).toBeLessThanOrEqual(300)
  })

  it('lượt chìm là lượt trồi đảo ngược', () => {
    const sink = peekSpotSinkKeyframes(canvas, spot)
    expect(sink[0]!.transform).toBe(rise[1]!.transform)
    expect(sink[1]!.clipPath).toBe(rise[0]!.clipPath)
  })
})

describe('pickPeekSpot — kiểu nghiêng người ló từ mép dọc', () => {
  const D = 60
  const base = { view: VIEW, home: HOME, showW: 150, showH: 140, ringRy: 30, headD: D }
  const pad = VRM_PEEK.padPx
  const gap = VRM_PEEK.homeGapPx

  it('không đưa headD thì không bao giờ ra kiểu này', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const spot = pickPeekSpot({ ...base, headD: undefined, candidates: [R(0, 0, 1300, 876)] }, seeded(seed))!
      expect(spot.kind).not.toBe('side')
    }
  })

  it('đứng ở mép trái (ló sang phải) hoặc mép phải (ló sang trái), đầu không chạm trần, dưới không chạm đáy', () => {
    const box = R(200, 100, 900, 700)
    const dirs = new Set<number>()
    for (let seed = 1; seed <= 200; seed++) {
      const spot = pickPeekSpot({ ...base, candidates: [box] }, seeded(seed))!
      if (spot.kind !== 'side') continue
      dirs.add(spot.dir!)
      expect(spot.x).toBe(spot.dir === 1 ? 200 : 900)
      expect(spot.lineY - VRM_PEEK.sideUp * D).toBeGreaterThanOrEqual(100 + pad - 0.5)
      expect(spot.lineY + VRM_PEEK.sideDown * D).toBeLessThanOrEqual(700 + 0.5)
    }
    expect(dirs).toEqual(new Set([1, -1]))
  })

  it('phần lộ ra không đè lên chỗ nhân vật đang đứng — mép phía đó đụng thì dùng mép bên kia', () => {
    // Khung có mép phải sát chỗ đứng: ló sang trái từ mép phải sẽ đè lên người → chỉ được ló từ mép trái
    const box = R(900, 300, 1420, 876)
    for (let seed = 1; seed <= 200; seed++) {
      const spot = pickPeekSpot({ ...base, candidates: [box] }, seeded(seed))
      if (!spot || spot.kind !== 'side') continue
      const reach = VRM_PEEK.sideW * D
      const [x0, x1] = spot.dir === 1 ? [spot.x, spot.x + reach] : [spot.x - reach, spot.x]
      const clear = x1 <= HOME.left - gap || x0 >= HOME.right + gap
      const vClear = spot.lineY + VRM_PEEK.sideDown * D <= HOME.top - gap
      expect(clear || vClear).toBe(true)
    }
  })

  it('khung quá hẹp cho đầu + vai + tay vẫy thì không chọn kiểu này', () => {
    for (let seed = 1; seed <= 100; seed++) {
      // Rộng 140: đủ cho kiểu thường (showW 100 + 2·pad) nhưng thiếu cho kiểu này (sideW·D + pad = 154)
      const spot = pickPeekSpot({ ...base, showW: 100, candidates: [R(0, 0, 140, 876)] }, seeded(seed))
      if (spot) expect(spot.kind).not.toBe('side')
    }
  })
})

/** Chỗ trên màn hình của điểm `q` (toạ độ canvas) khi canvas mang khung hình `k` của kiểu nghiêng. */
const sideScreen = (c: PeekCanvas, k: { transform: string }, q: [number, number]): [number, number] => {
  const [dx, dy, ax, ay] = tr(k.transform)
  const deg = Number(k.transform.match(/rotate\(([-\d.]+)deg\)/)![1])
  const m = Number(k.transform.match(/scaleX\(([-\d.]+)\)/)![1])
  const r = (deg * Math.PI) / 180
  // transform-origin mặc định = tâm canvas
  const vx = (q[0] - c.w / 2 - ax!) * m
  const vy = q[1] - c.h / 2 - ay!
  const rx = Math.cos(r) * vx - Math.sin(r) * vy + ax! + dx!
  const ry = Math.sin(r) * vx + Math.cos(r) * vy + ay! + dy!
  return [c.left + c.scale * (c.w / 2 + rx), c.top + c.scale * (c.h / 2 + ry)]
}

describe('peekSideFrames — nghiêng người ló ra từ sau mép dọc', () => {
  const canvas: PeekCanvas = { left: 1300, top: 380, w: 300, h: 440, scale: 1.2, cx: 150, cutY: 150, hipY: 240, headX: 150, headY: 70 }
  const D = (150 - 70) * 1.2
  const box = R(300, 100, 1000, 760)

  for (const dir of [1, -1] as const) {
    const spot: PeekSpot = { index: 0, kind: 'side', x: dir === 1 ? 300 : 1000, lineY: 400, dir, clip: box }
    const f = peekSideFrames(canvas, spot)
    const label = dir === 1 ? 'ló sang phải từ mép trái' : 'ló sang trái từ mép phải'

    it(`${label}: mép cắt đứng YÊN trên màn hình — đa giác cắt luôn trùng khung đích`, () => {
      for (const k of f.rise) {
        const pts = tr(k.clipPath)
        const screen = [0, 1, 2, 3].map((i) => sideScreen(canvas, k, [pts[2 * i]!, pts[2 * i + 1]!]))
        expect(screen[0]![0]).toBeCloseTo(box.left, 0)
        expect(screen[0]![1]).toBeCloseTo(box.top, 0)
        expect(screen[2]![0]).toBeCloseTo(box.right, 0)
        expect(screen[2]![1]).toBeCloseTo(box.bottom, 0)
      }
    })

    it(`${label}: lúc đầu khuất sau mép, lúc cuối tâm đầu thò qua mép đúng sideOut, hông vẫn khuất`, () => {
      const [h0] = sideScreen(canvas, f.rise[0]!, [150, 70])
      expect(dir * (h0 - spot.x)).toBeLessThan(-1.5 * D)
      const [h1, y1] = sideScreen(canvas, f.rise[1]!, [150, 70])
      expect(h1).toBeCloseTo(spot.x + dir * VRM_PEEK.sideOut * D, 0)
      expect(y1).toBeCloseTo(400, 0)
      expect(f.head.x).toBeCloseTo(h1, 0)
      const [hip] = sideScreen(canvas, f.rise[1]!, [150, 240])
      expect(dir * (hip - spot.x)).toBeLessThan(0)
    })

    it(`${label}: nghiêng về phía ló, tay vẫy (bên trái màn hình) nằm ở phía lộ ra`, () => {
      expect(f.mirror).toBe(dir === 1)
      // Đỉnh đầu lệch về phía ló so với hông
      const [top] = sideScreen(canvas, f.rise[1]!, [150, 20])
      const [hip] = sideScreen(canvas, f.rise[1]!, [150, 240])
      expect(dir * (top - hip)).toBeGreaterThan(0)
      // "Tay phải" của nhân vật nằm bên trái canvas (x nhỏ): sau khi lật/nghiêng phải ở phía lộ ra
      const [hand] = sideScreen(canvas, f.rise[1]!, [80, 60])
      const [other] = sideScreen(canvas, f.rise[1]!, [220, 60])
      expect(dir * (hand - other)).toBeGreaterThan(0)
    })

    it(`${label}: lượt thụt vào là lượt ló ra đảo ngược`, () => {
      expect(f.sink[0]!.transform).toBe(f.rise[1]!.transform)
      expect(f.sink[1]!.clipPath).toBe(f.rise[0]!.clipPath)
    })
  }
})

describe('peekHomeSinkKeyframes — chìm xuống vòng sáng ở chỗ cũ', () => {
  const H = 440
  const ground = 420
  const front = 432
  const k = peekHomeSinkKeyframes(H, ground, front)
  const insetBottom = (clip: string): number => tr(clip)[2]!
  const shift = (tf: string): number => tr(tf)[0]!

  it('bắt đầu đúng chỗ lượt xuất hiện kết thúc, kết thúc đúng chỗ lượt xuất hiện bắt đầu', () => {
    const rise = introRiseKeyframes(H, ground, front)
    expect(k[0]!.clipPath).toBe(rise[rise.length - 1]!.clipPath)
    expect(k[k.length - 1]!.transform).toBe(rise[0]!.transform)
    expect(k[k.length - 1]!.clipPath).toBe(rise[0]!.clipPath)
  })

  it('đường cắt đứng YÊN ở mặt sàn trong lúc canvas trượt xuống', () => {
    for (const f of k.slice(1)) expect(H - insetBottom(f.clipPath) + shift(f.transform)).toBeCloseTo(ground, 1)
  })
})
