/**
 * Trả bộ nhớ GPU của nhân vật 3D khi không ai nhìn thấy nó.
 *
 * Đo thật (2026-12-17, model 5 MB): thu cửa sổ chính vào khay thì Chromium ngừng vẽ nhưng KHÔNG trả
 * gì, GPU vẫn giữ 343 trên 350 MB; gỡ riêng sân khấu 3D thì còn 152 MB, dựng lại mất khoảng 0,8 giây.
 * Cửa sổ nhân vật ngoài desktop còn tệ hơn: ẩn rồi vẫn vẽ liên tục và giữ ~305 MB tới khi thoát app.
 *
 * Ở đây chỉ có mốc giờ và phần đếm giờ. Gỡ/dựng sân khấu là việc của renderer (`VrmPanel`,
 * `VrmOverlayApp`), còn ẩn/hiện cửa sổ là việc của main (`main/index.ts`, `main/overlay.ts`).
 */
export const VRM_RELEASE = {
  /**
   * Cửa sổ chính ở khay chừng này thì gỡ nhân vật. Không gỡ ngay: thu vào rồi mở lại liền là chuyện
   * thường, mà mỗi lần gỡ là một lần nạp lại model.
   */
  trayMs: 60_000,
  /** Cửa sổ nhân vật ngoài desktop ẩn chừng này mà không có cảnh báo mới thì đóng hẳn. */
  overlayMs: 180_000,
  /**
   * Chờ renderer gỡ cảnh 3D xong rồi mới đóng cửa sổ đó. Đóng thẳng thì tiến trình GPU giữ lại hơn
   * 130 MB (đo được: còn 238 MB, so với 105 MB khi gỡ trước).
   */
  overlayDisposeMs: 1_500
} as const

/** Lệnh main gửi cho cửa sổ nhân vật ngoài desktop: vẽ tiếp, ngừng vẽ, gỡ hẳn cảnh 3D. */
export type VrmOverlayStage = 'run' | 'pause' | 'dispose'

export interface IdleRelease {
  /** Vừa ẩn: bắt đầu đếm. Gọi lặp lại không đếm lại từ đầu. */
  hidden(): void
  /** Hiện lại: thôi đếm; đã nhả rồi thì lấy lại (`onRestore`). */
  shown(): void
  /** Bỏ hẳn, không gọi gì cả (cửa sổ đã đóng) — lần ẩn sau đếm lại từ đầu. */
  cancel(): void
}

/**
 * Ẩn đủ lâu thì nhả tài nguyên, hiện lại thì lấy lại.
 *
 * `onRestore` CHỈ chạy khi đã thật sự nhả: ẩn rồi hiện lại trong thời gian chờ là không có gì xảy ra,
 * nhân vật không bị nạp lại vô cớ. Mỗi lần ẩn nhả đúng một lần, kể cả khi sự kiện ẩn bắn hai lần.
 */
export function createIdleRelease(opts: {
  afterMs: number
  onRelease: () => void
  onRestore?: () => void
}): IdleRelease {
  let timer: ReturnType<typeof setTimeout> | null = null
  let released = false

  const stopTimer = (): void => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  return {
    hidden() {
      if (timer !== null || released) return
      timer = setTimeout(() => {
        timer = null
        // Đổi trạng thái TRƯỚC khi gọi: `onRelease` có thể đóng cửa sổ và gọi ngược `cancel()`
        released = true
        opts.onRelease()
      }, opts.afterMs)
    },
    shown() {
      stopTimer()
      if (!released) return
      released = false
      opts.onRestore?.()
    },
    cancel() {
      stopTimer()
      released = false
    }
  }
}
