import { describe, expect, it } from 'vitest'
import {
  bustChase,
  bustFollow,
  bustFrame,
  cleanMiniSize,
  inMiniCircle,
  miniAlertOf,
  MINI_DECO,
  miniDecoPose,
  miniBoxAt,
  miniFracOf,
  miniSizeStep,
  VRM_MINI_DOT,
  VRM_MINI_EDGE,
  VRM_MINI_SIZE_DEFAULT,
  VRM_MINI_SIZE_MAX,
  VRM_MINI_SIZE_MIN,
  type MiniArea
} from '@infra/shared'

const AREA: MiniArea = { viewportW: 1200, viewportH: 800, bottomReserve: 24, dockW: 0 }

describe('cỡ bong bóng', () => {
  it('số rác thì về mặc định, ngoài dải thì kẹp', () => {
    for (const v of [undefined, null, 'to', NaN, Infinity]) expect(cleanMiniSize(v)).toBe(VRM_MINI_SIZE_DEFAULT)
    expect(cleanMiniSize(5)).toBe(VRM_MINI_SIZE_MIN)
    expect(cleanMiniSize(9999)).toBe(VRM_MINI_SIZE_MAX)
    expect(cleanMiniSize(150.4)).toBe(150)
  })

  it('lăn lên là to, lăn xuống là nhỏ, không vượt hai đầu', () => {
    expect(miniSizeStep(136, -100)).toBeGreaterThan(136)
    expect(miniSizeStep(136, 100)).toBeLessThan(136)
    expect(miniSizeStep(136, 0)).toBe(136)
    expect(miniSizeStep(VRM_MINI_SIZE_MAX, -100)).toBe(VRM_MINI_SIZE_MAX)
    expect(miniSizeStep(VRM_MINI_SIZE_MIN, 100)).toBe(VRM_MINI_SIZE_MIN)
  })
})

describe('vị trí bong bóng', () => {
  it('chưa kéo lần nào thì ở góc dưới phải, không đè thanh trạng thái', () => {
    const b = miniBoxAt(null, 136, AREA)
    expect(b.x + 136).toBe(AREA.viewportW - VRM_MINI_EDGE)
    expect(b.y + 136).toBe(AREA.viewportH - AREA.bottomReserve - VRM_MINI_EDGE)
  })

  it('kéo ra ngoài mép nào cũng bị kẹp về trong cửa sổ', () => {
    for (const p of [
      { x: -500, y: -500 },
      { x: 5000, y: 5000 },
      { x: -500, y: 5000 }
    ]) {
      const b = miniBoxAt(miniFracOf(p, 136, AREA), 136, AREA)
      expect(b.x).toBeGreaterThanOrEqual(VRM_MINI_EDGE)
      expect(b.y).toBeGreaterThanOrEqual(VRM_MINI_EDGE)
      expect(b.x + 136).toBeLessThanOrEqual(AREA.viewportW - VRM_MINI_EDGE)
      expect(b.y + 136).toBeLessThanOrEqual(AREA.viewportH - AREA.bottomReserve - VRM_MINI_EDGE)
    }
  })

  it('đổi qua đổi lại giữa pixel và phần trăm thì không trôi', () => {
    const p = { x: 431, y: 287 }
    expect(miniBoxAt(miniFracOf(p, 136, AREA), 136, AREA)).toEqual(p)
  })

  it('thu gọn ở góc nào thì chấm nằm đúng góc đó', () => {
    const dot = miniBoxAt({ x: 1, y: 0 }, VRM_MINI_DOT, AREA)
    expect(dot.x + VRM_MINI_DOT).toBe(AREA.viewportW - VRM_MINI_EDGE)
    expect(dot.y).toBe(VRM_MINI_EDGE)
  })

  it('cửa sổ co lại thì bong bóng vẫn nằm trọn trong đó', () => {
    const small: MiniArea = { ...AREA, viewportW: 420, viewportH: 320 }
    const b = miniBoxAt({ x: 0.9, y: 0.9 }, 136, small)
    expect(b.x + 136).toBeLessThanOrEqual(420)
    expect(b.y + 136).toBeLessThanOrEqual(320 - 24)
  })

  it('dock AI đè lên thì nép sang trái, không đè thì đứng yên', () => {
    const dock: MiniArea = { ...AREA, dockW: 400 }
    const corner = miniBoxAt(null, 136, dock)
    expect(corner.x + 136).toBe(1200 - 400 - VRM_MINI_EDGE)
    const left = { x: 0.1, y: 0.5 }
    expect(miniBoxAt(left, 136, dock)).toEqual(miniBoxAt(left, 136, AREA))
  })

  it('cửa sổ nhỏ hơn cả bong bóng thì không ra số vô nghĩa', () => {
    const tiny: MiniArea = { viewportW: 100, viewportH: 90, bottomReserve: 24, dockW: 0 }
    const f = miniFracOf({ x: 40, y: 40 }, 136, tiny)
    expect(Number.isFinite(f.x) && Number.isFinite(f.y)).toBe(true)
    expect(miniBoxAt(f, 136, tiny)).toEqual({ x: VRM_MINI_EDGE, y: VRM_MINI_EDGE })
  })
})

describe('vùng bấm hình tròn', () => {
  it('giữa và mép thì trúng, bốn góc vuông thì trượt', () => {
    expect(inMiniCircle(0, 0)).toBe(true)
    expect(inMiniCircle(1, 0)).toBe(true)
    expect(inMiniCircle(0.9, 0.9)).toBe(false)
  })
})

describe('khung hình đầu–vai', () => {
  it('lấy trọn đỉnh đầu và xuống quá cổ, không tới hông', () => {
    const f = bustFrame({ topY: 1.55, neckY: 1.3, headY: 1.36 })
    const top = f.targetY + f.frameH / 2
    const bottom = f.targetY - f.frameH / 2
    expect(top).toBeGreaterThan(1.55)
    expect(bottom).toBeLessThan(1.3)
    expect(bottom).toBeGreaterThan(1.0)
  })

  it('chibi đầu to thì khung cao theo đầu, không cắt trán', () => {
    const f = bustFrame({ topY: 1, neckY: 0.5, headY: 0.55 })
    expect(f.targetY + f.frameH / 2).toBeGreaterThan(1)
    expect(f.targetY - f.frameH / 2).toBeGreaterThanOrEqual(0)
  })

  it('thiếu xương hoặc số đo vô lý vẫn ra một khung dùng được', () => {
    for (const i of [
      { topY: 1.6, neckY: null, headY: null },
      { topY: 1.6, neckY: 1.7, headY: null },
      { topY: 1.6, neckY: NaN, headY: null }
    ]) {
      const f = bustFrame(i)
      expect(f.frameH).toBeGreaterThan(0.1)
      expect(f.targetY).toBeGreaterThan(1)
    }
  })
})

describe('camera bám đầu', () => {
  it('đu đưa nhỏ thì đứng yên, đi xa thì bám phần dư, hai chiều như nhau', () => {
    expect(bustFollow(0.03, 0.04)).toBe(0)
    expect(bustFollow(0.14, 0.04)).toBeCloseTo(0.1)
    expect(bustFollow(-0.14, 0.04)).toBeCloseTo(-0.1)
    expect(bustFollow(NaN, 0.04)).toBe(0)
  })

  const o = { dead: 0.015, max: 0.045, k: 0.15 }
  it('clip giật nhanh tới đâu thì mặt cũng không lệch tâm quá trần', () => {
    // Đầu rơi 25 cm trong 0,2 giây (12 frame) — chỉ giảm chấn thì trễ hơn 10 cm
    let shift = 0
    let soft = 0
    let worst = 0
    let worstSoft = 0
    for (let i = 1; i <= 12; i++) {
      const y = (-0.25 * i) / 12
      shift = bustChase(shift, y, o)
      soft = bustChase(soft, y, { ...o, max: 1 })
      worst = Math.max(worst, Math.abs(y - shift))
      worstSoft = Math.max(worstSoft, Math.abs(y - soft))
    }
    expect(worstSoft).toBeGreaterThan(0.1) // ca đối chứng: không có trần thì đúng là trễ
    expect(worst).toBeLessThanOrEqual(o.max + 1e-9)
  })
  it('đứng yên thì camera cũng đứng yên, và về đúng chỗ cũ khi đầu quay lại', () => {
    expect(bustChase(0, 0.01, o)).toBe(0)
    let shift = 0.2
    for (let i = 0; i < 120; i++) shift = bustChase(shift, 0, o)
    expect(shift).toBeCloseTo(0, 4)
  })
  it('số đo hỏng thì giữ nguyên chỗ đứng, không ném camera đi mất', () => {
    expect(bustChase(0.07, NaN, o)).toBe(0.07)
  })
})

describe('trang trí bong bóng theo thời gian', () => {
  it('lặp đúng nhịp: hết một vòng là về y chỗ cũ', () => {
    const a = miniDecoPose(3.3, false)
    expect(miniDecoPose(3.3 + MINI_DECO.breathe * MINI_DECO.twinkle * 10, false).halo.opacity).toBeCloseTo(a.halo.opacity, 6)
    expect(miniDecoPose(3.3 + MINI_DECO.orbit, false).orbitDeg).toBeCloseTo(a.orbitDeg, 6)
    expect(miniDecoPose(3.3 + MINI_DECO.twinkle, false).sparkles[2]!.opacity).toBeCloseTo(a.sparkles[2]!.opacity, 6)
  })
  it('mọi số nằm trong khoảng vẽ được', () => {
    for (let t = 0; t < 40; t += 0.37) {
      const p = miniDecoPose(t, t > 20)
      expect(p.halo.opacity).toBeGreaterThanOrEqual(0.55 - 1e-9)
      expect(p.halo.opacity).toBeLessThanOrEqual(0.95 + 1e-9)
      expect(p.ripple.scale).toBeGreaterThanOrEqual(1)
      expect(p.rimDeg).toBeGreaterThanOrEqual(0)
      expect(p.rimDeg).toBeLessThan(360)
      for (const s of p.sparkles) {
        expect(s.opacity).toBeGreaterThanOrEqual(0)
        expect(s.opacity).toBeLessThanOrEqual(1)
      }
    }
  })
  it('sao thay nhau sáng: lúc nào cũng có, không bao giờ cả năm cùng lúc', () => {
    for (let t = 0; t < MINI_DECO.twinkle; t += 0.05) {
      const lit = miniDecoPose(t, false).sparkles.filter((s) => s.opacity > 0.6).length
      expect(lit).toBeGreaterThanOrEqual(1)
      expect(lit).toBeLessThanOrEqual(3)
    }
  })
  it('lỗi nặng thì quầng sáng thở nhanh hơn', () => {
    const swings = (critical: boolean): number => {
      let n = 0
      let prev = miniDecoPose(0, critical).halo.opacity
      let up = true
      for (let t = 0.02; t < 10; t += 0.02) {
        const o = miniDecoPose(t, critical).halo.opacity
        if (up && o < prev) n++
        up = o >= prev
        prev = o
      }
      return n
    }
    expect(swings(true)).toBeGreaterThan(swings(false) * 2)
  })
  it('thời gian hỏng không làm vỡ hình', () => {
    const p = miniDecoPose(NaN, false)
    expect(Number.isFinite(p.halo.scale) && Number.isFinite(p.orbitDeg)).toBe(true)
  })
})

describe('dấu báo trên chấm thu gọn', () => {
  it('chỉ cảnh báo và "đã ổn lại" mới để dấu', () => {
    expect(miniAlertOf(null)).toBeNull()
    expect(miniAlertOf({ severity: 'info' })).toBeNull()
    expect(miniAlertOf({ severity: 'critical' })).toBe('critical')
    expect(miniAlertOf({ severity: 'info', tone: 'success' })).toBe('success')
  })
})
