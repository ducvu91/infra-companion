import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createIdleRelease, VRM_RELEASE, type IdleRelease } from '@infra/shared'

describe('createIdleRelease: ẩn đủ lâu thì nhả, hiện lại thì lấy lại', () => {
  const onRelease = vi.fn()
  const onRestore = vi.fn()
  let r: IdleRelease

  beforeEach(() => {
    vi.useFakeTimers()
    onRelease.mockReset()
    onRestore.mockReset()
    r = createIdleRelease({ afterMs: 60_000, onRelease, onRestore })
  })
  afterEach(() => vi.useRealTimers())

  it('chưa đủ giờ thì chưa nhả, đủ giờ thì nhả đúng một lần', () => {
    r.hidden()
    vi.advanceTimersByTime(59_999)
    expect(onRelease).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onRelease).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(600_000)
    expect(onRelease).toHaveBeenCalledTimes(1)
  })

  it('mở lại trong thời gian chờ: không nhả, và không dựng lại thứ chưa từng bị gỡ', () => {
    r.hidden()
    vi.advanceTimersByTime(30_000)
    r.shown()
    vi.advanceTimersByTime(600_000)
    expect(onRelease).not.toHaveBeenCalled()
    expect(onRestore).not.toHaveBeenCalled()
  })

  it('nhả rồi hiện lại: lấy lại đúng một lần dù sự kiện hiện bắn hai lần (show + restore)', () => {
    r.hidden()
    vi.advanceTimersByTime(60_000)
    r.shown()
    r.shown()
    expect(onRestore).toHaveBeenCalledTimes(1)
  })

  it('sự kiện ẩn bắn lặp lại không đẩy lùi giờ nhả, và không nhả lần hai', () => {
    r.hidden()
    vi.advanceTimersByTime(50_000)
    r.hidden()
    vi.advanceTimersByTime(10_000)
    expect(onRelease).toHaveBeenCalledTimes(1)
    r.hidden()
    vi.advanceTimersByTime(600_000)
    expect(onRelease).toHaveBeenCalledTimes(1)
  })

  it('ẩn → hiện → ẩn: đếm lại từ đầu, vòng sau nhả và lấy lại bình thường', () => {
    r.hidden()
    vi.advanceTimersByTime(59_000)
    r.shown()
    r.hidden()
    vi.advanceTimersByTime(59_000)
    expect(onRelease).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_000)
    expect(onRelease).toHaveBeenCalledTimes(1)
    r.shown()
    r.hidden()
    vi.advanceTimersByTime(60_000)
    expect(onRelease).toHaveBeenCalledTimes(2)
    expect(onRestore).toHaveBeenCalledTimes(1)
  })

  it('cancel giữa chừng: không gọi gì, và lần ẩn sau vẫn đếm được', () => {
    r.hidden()
    r.cancel()
    vi.advanceTimersByTime(600_000)
    expect(onRelease).not.toHaveBeenCalled()
    r.hidden()
    vi.advanceTimersByTime(60_000)
    expect(onRelease).toHaveBeenCalledTimes(1)
  })

  it('cancel gọi từ TRONG onRelease (cửa sổ tự đóng lúc nhả): cửa sổ dựng sau vẫn đếm được', () => {
    const calls: string[] = []
    const self: IdleRelease = createIdleRelease({
      afterMs: 1_000,
      onRelease: () => {
        calls.push('release')
        self.cancel()
      },
      onRestore: () => calls.push('restore')
    })
    self.hidden()
    vi.advanceTimersByTime(1_000)
    self.shown()
    expect(calls).toEqual(['release'])
    self.hidden()
    vi.advanceTimersByTime(1_000)
    expect(calls).toEqual(['release', 'release'])
  })

  it('mốc giờ: cửa sổ ngoài desktop phải đứng đủ lâu cho lượt hiện 15 giây, và chỉ đóng sau khi gỡ xong', () => {
    expect(VRM_RELEASE.trayMs).toBe(60_000)
    expect(VRM_RELEASE.overlayMs).toBeGreaterThan(15_000)
    expect(VRM_RELEASE.overlayDisposeMs).toBeLessThan(VRM_RELEASE.overlayMs)
  })
})
