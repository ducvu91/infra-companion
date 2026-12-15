import { describe, expect, it } from 'vitest'
import { VRM_INTRO, VRM_WAVE, introRiseKeyframes, wavePose, waveWeight } from '@infra/shared'

/** "inset(0px 0px 123.4px 0px)" → 123.4 ; "translateY(56px)" → 56 */
const insetBottom = (clip: string): number => Number(clip.match(/inset\(0px 0px ([\d.]+)px 0px\)/)![1])
const shift = (tf: string): number => Number(tf.match(/translateY\(([\d.-]+)px\)/)![1])

describe('introRiseKeyframes', () => {
  const H = 400
  const ground = 380
  const front = 392
  const k = introRiseKeyframes(H, ground, front)

  it('khung đầu: không lọt gì qua đường cắt; khung cuối: canvas về đúng chỗ', () => {
    expect(insetBottom(k[0]!.clipPath)).toBe(H)
    expect(shift(k[0]!.transform)).toBe(ground)
    expect(shift(k[k.length - 1]!.transform)).toBe(0)
  })

  it('đường cắt đứng YÊN trên màn hình ở mặt sàn trong lúc canvas trượt lên', () => {
    for (const f of k.slice(0, 2)) {
      const visibleBottomOnScreen = H - insetBottom(f.clipPath) + shift(f.transform)
      expect(visibleBottomOnScreen).toBeCloseTo(ground, 1)
    }
  })

  it('khung cuối hạ đường cắt xuống mép trước của vòng — không xén mũi chân', () => {
    expect(H - insetBottom(k[2]!.clipPath)).toBeCloseTo(front, 1)
  })

  it('số lạ (vòng nằm ngoài canvas, chiều cao 0) không cho ra inset âm', () => {
    for (const f of [...introRiseKeyframes(400, 520, 600), ...introRiseKeyframes(0, 10, 5)]) {
      expect(insetBottom(f.clipPath)).toBeGreaterThanOrEqual(0)
    }
  })

  it('mốc thời gian nằm trong 1,8 giây và theo đúng thứ tự', () => {
    expect(VRM_INTRO.totalMs).toBe(1800)
    expect(VRM_INTRO.riseStartMs).toBeLessThan(VRM_INTRO.riseEndMs)
    expect(VRM_INTRO.riseEndMs).toBeLessThanOrEqual(VRM_INTRO.totalMs)
    expect(VRM_INTRO.beamEndMs).toBeLessThanOrEqual(VRM_INTRO.totalMs)
    expect(VRM_INTRO.waveStartMs).toBeLessThan(VRM_INTRO.riseEndMs)
  })
})

describe('vẫy tay chào', () => {
  it('trọng số: 0 ở hai đầu và ngoài lượt, 1 ở giữa, không nhảy bậc', () => {
    expect(waveWeight(0)).toBe(0)
    expect(waveWeight(-1)).toBe(0)
    expect(waveWeight(VRM_WAVE.durationSec)).toBe(0)
    expect(waveWeight(VRM_WAVE.durationSec + 5)).toBe(0)
    expect(waveWeight(VRM_WAVE.durationSec / 2)).toBe(1)
    let prev = 0
    for (let s = 0; s <= VRM_WAVE.durationSec; s += 1 / 60) {
      const w = waveWeight(s)
      expect(Math.abs(w - prev)).toBeLessThan(0.08)
      prev = w
    }
  })

  const S = { x: 0.18, y: 1.3, z: 0 }
  const L = 0.5

  it('bàn tay giơ cao hơn vai, ra phía ngoài của đúng tay đó, với tới được', () => {
    for (const sideX of [1, -1]) {
      const s = { ...S, x: sideX * 0.18 }
      for (let sec = 0; sec < VRM_WAVE.durationSec; sec += 0.1) {
        const { target } = wavePose(sideX, s, L, sec)
        expect(target.y).toBeGreaterThan(s.y)
        expect(Math.sign(target.x - s.x)).toBe(sideX)
        expect(Math.hypot(target.x - s.x, target.y - s.y, target.z - s.z)).toBeLessThan(L)
      }
    }
  })

  it('lắc qua lại quanh một chỗ: có cả hai phía, chưa lắc khi tay vừa bắt đầu giơ', () => {
    const xs = Array.from({ length: 60 }, (_, i) => wavePose(1, S, L, VRM_WAVE.rampInSec + i / 60).target.x)
    const mid = S.x + VRM_WAVE.outFrac * L
    expect(Math.max(...xs)).toBeGreaterThan(mid + 0.02)
    expect(Math.min(...xs)).toBeLessThan(mid - 0.02)
    expect(wavePose(1, S, L, 0).target.x).toBeCloseTo(mid, 6)
  })

  it('khuỷu chĩa ra ngoài và xuống; lòng bàn tay hướng ra trước; đều là vectơ đơn vị', () => {
    const { pole, palm } = wavePose(-1, S, L, 0.8)
    expect(pole.x).toBeLessThan(0)
    expect(pole.y).toBeLessThan(0)
    expect(palm.z).toBeGreaterThan(0.9)
    expect(Math.hypot(pole.x, pole.y, pole.z)).toBeCloseTo(1, 6)
    expect(Math.hypot(palm.x, palm.y, palm.z)).toBeCloseTo(1, 6)
  })
})
