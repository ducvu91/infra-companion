import { useLayoutEffect, useRef, useState } from 'react'
import { VRM_INTRO, introRiseKeyframes } from '@infra/shared'
import type { VrmStage } from './vrmStage'

/** Bán kính vòng sáng theo bề ngang khung — PHẢI trùng `VrmGroundRing` để đường cắt nằm đúng tâm vòng. */
export const VRM_RING_RADIUS_FRAC = 0.32

/** Biểu cảm lúc chào: thử lần lượt, model có cái nào dùng cái đó. */
export const GREET_EXPRESSIONS = ['happy', 'joy', 'fun', 'relaxed'] as const

/** Có chạy hiệu ứng xuất hiện không: máy bật "giảm chuyển động" thì nhân vật hiện thẳng. */
export function vrmIntroWanted(): boolean {
  return !(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
}

/**
 * Nhân vật xuất hiện: trồi lên từ vòng sáng (canvas trượt lên sau một đường cắt đứng yên ở mặt sàn
 * — xem `introRiseKeyframes`), rồi vẫy tay chào. Chạy MỘT lần cho mỗi sân khấu mới: mở app, bật
 * nhân vật, đổi model. Kéo đi chỗ khác, đổi cỡ cửa sổ, đổi tab thì không — sân khấu vẫn là cái cũ.
 *
 * Canvas đã được nơi nạp model ẩn đi (`opacity: 0`) NGAY khi nạp xong, trước khi vòng render kịp
 * vẽ khung đầu — không thì người hiện trọn vẹn một khung rồi mới biến mất để trồi lên. Hook này luôn
 * trả canvas về hiện (kể cả khi lỗi, khi bị huỷ giữa chừng) — ẩn mà quên trả là nhân vật mất hẳn,
 * không báo lỗi gì.
 *
 * `active` = đang trong 1,8 giây xuất hiện: nơi gọi vẽ vòng nở + cột sáng và tắt chuột vào người.
 */
export function useVrmIntro(stage: VrmStage | null, chromeless: boolean): { active: boolean } {
  const [active, setActive] = useState(false)
  /** Sân khấu đã chạy xong hiệu ứng — không chạy lại cho cùng sân khấu. */
  const done = useRef<VrmStage | null>(null)

  // Layout effect: ẩn/hiện canvas phải xong TRƯỚC lần vẽ của commit này
  useLayoutEffect(() => {
    if (!stage || done.current === stage) return
    const canvas = stage.canvas
    const reveal = (): void => {
      canvas.style.opacity = ''
    }
    if (!chromeless || !vrmIntroWanted()) {
      done.current = stage
      reveal()
      return
    }
    canvas.style.opacity = '0'
    const t0 = performance.now()
    let finished = false
    let anim: Animation | null = null
    let raf1 = 0
    let raf2 = 0
    setActive(true)
    /**
     * Chờ hai khung hình rồi mới đo: vừa nạp xong thì khung nhân vật đổi bề ngang theo tỉ lệ thật
     * của model → canvas đổi cỡ → `ResizeObserver` gọi `resize()` → camera căn lại. Đo sớm hơn là
     * lấy mặt sàn của khung CŨ và đường cắt lệch khỏi vòng.
     */
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        try {
          const e = stage.groundEllipse(VRM_RING_RADIUS_FRAC)
          const h = canvas.clientHeight
          if (h > 0 && Number.isFinite(e.cy) && Number.isFinite(e.ry)) {
            const elapsed = performance.now() - t0
            const frames = introRiseKeyframes(h, e.cy, e.cy + e.ry).map((k): Keyframe => ({ ...k }))
            anim = canvas.animate(frames, {
              duration: VRM_INTRO.riseEndMs - VRM_INTRO.riseStartMs,
              delay: Math.max(0, VRM_INTRO.riseStartMs - elapsed),
              // Áp khung đầu trong lúc chờ (người còn nằm dưới sàn); hết thì trình duyệt tự bỏ
              // transform + clip-path — KHÔNG `forwards`, để không còn gì bám lại trên canvas
              fill: 'backwards'
            })
          }
        } catch {
          /* không đo được → hiện thẳng, vẫn còn vòng và cái vẫy tay */
        }
        reveal()
      })
    })
    const greet = window.setTimeout(() => {
      stage.greet()
      stage.playExpression(GREET_EXPRESSIONS)
    }, VRM_INTRO.waveStartMs)
    const end = window.setTimeout(() => {
      finished = true
      done.current = stage
      setActive(false)
    }, VRM_INTRO.totalMs)
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      clearTimeout(greet)
      clearTimeout(end)
      anim?.cancel()
      reveal()
      setActive(false)
      // Bị huỷ giữa chừng (chế độ khung đổi, component dựng lại): cho phép chạy lại lần sau
      if (!finished) done.current = null
    }
  }, [stage, chromeless])

  return { active }
}
