import { describe, expect, it } from 'vitest'
import { clampVrmLeft, cleanPos, VRM_CENTER_MARGIN, VRM_POS_X_MIN } from '@infra/shared'

/**
 * Vị trí nhân vật đã kéo phải còn nguyên khi mở lại app.
 *
 * Thẻ nhân vật rộng hơn người ~2,2 lần (lề trong suốt), nên đứng sát mép trái là `left` âm. Trước
 * đây số âm bị coi là rác: vị trí không được nhớ và nhân vật nhảy về góc mặc định lúc thả tay.
 */
describe('cleanPos', () => {
  it('posX âm (đứng sát mép trái) là vị trí hợp lệ', () => {
    expect(cleanPos(-0.12, VRM_POS_X_MIN)).toBe(-0.12)
    expect(cleanPos(0.45, VRM_POS_X_MIN)).toBe(0.45)
  })
  it('posY vẫn chỉ nhận 0..1', () => {
    expect(cleanPos(-0.01)).toBeNull()
    expect(cleanPos(0)).toBe(0)
    expect(cleanPos(1)).toBe(1)
  })
  it.each([NaN, Infinity, -9, 1.01, '0.5', null, undefined])('bỏ số rác: %s', (v) => {
    expect(cleanPos(v, VRM_POS_X_MIN)).toBeNull()
  })
})

describe('clampVrmLeft', () => {
  const center = (left: number, w: number): number => left + w / 2

  it('không đụng tới vị trí đang nằm trong cửa sổ, kể cả khi lề thẻ tràn ra ngoài', () => {
    expect(clampVrmLeft(300, 400, 1280)).toBe(300)
    expect(clampVrmLeft(-120, 400, 1280)).toBe(-120)
  })
  it('lưu ở cửa sổ lớn, mở ở cửa sổ nhỏ: người vẫn nằm trong màn hình', () => {
    const left = clampVrmLeft(1700, 400, 1000)
    expect(center(left, 400)).toBe(1000 - VRM_CENTER_MARGIN)
  })
  it('tràn quá mép trái thì kéo vào', () => {
    expect(center(clampVrmLeft(-900, 400, 1280), 400)).toBe(VRM_CENTER_MARGIN)
  })
  it('mọi vị trí lưu được đều ra chỗ nhìn thấy, ở mọi cỡ thẻ và cửa sổ', () => {
    for (const viewport of [480, 1000, 1280, 1920, 3840])
      for (const width of [150, 400, 900, 1600])
        for (let p = VRM_POS_X_MIN; p <= 1; p += 0.05) {
          const c = center(clampVrmLeft(p * viewport, width, viewport), width)
          expect(c).toBeGreaterThanOrEqual(VRM_CENTER_MARGIN - 1e-6)
          expect(c).toBeLessThanOrEqual(viewport - VRM_CENTER_MARGIN + 1e-6)
        }
  })
})
