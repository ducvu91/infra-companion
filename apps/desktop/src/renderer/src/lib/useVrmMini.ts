import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { miniBoxAt, miniFracOf, VRM_MINI_DOT, VRM_MINI_DRAG_PX, type MiniArea, type MiniPoint } from '@infra/shared'

/**
 * Chỗ đứng + kéo dời của dạng bong bóng (xem `vrmMini.ts`).
 *
 * Không dùng lại `useDraggablePanel`: vị trí bong bóng là thứ khác hẳn vị trí nhân vật toàn thân
 * (khác cỡ, khác cách kẹp), dùng chung là đổi qua lại hai dạng thì dạng này giẫm lên chỗ của dạng kia.
 */
export function useVrmMini({
  enabled,
  size,
  collapsed,
  saved,
  area,
  onCommit
}: {
  readonly enabled: boolean
  /** Đường kính khi mở. */
  readonly size: number
  readonly collapsed: boolean
  /** Vị trí đã lưu (phần của khoảng trống, 0..1); `null` = chưa kéo lần nào. */
  readonly saved: MiniPoint | null
  readonly area: Pick<MiniArea, 'bottomReserve' | 'dockW'>
  readonly onCommit: (frac: MiniPoint) => void
}): {
  /** Góc trên trái (px, toạ độ cửa sổ) của bong bóng — hoặc của chấm, lúc thu gọn. */
  box: MiniPoint
  dragging: boolean
  onPointerDown: (e: PointerEvent<HTMLElement>) => void
  /** `true` = đang kéo. */
  onPointerMove: (e: PointerEvent<HTMLElement>) => boolean
  /** Thả tay: `'click'` = bấm mà không kéo, `'drag'` = vừa dời xong, `null` = không phải của mình. */
  onPointerUp: (e: PointerEvent<HTMLElement>) => 'click' | 'drag' | null
  onPointerCancel: () => void
} {
  /**
   * Vị trí user đã đặt mà cấu hình chưa kịp ghi xong (lưu là lời gọi bất đồng bộ). Thiếu nó thì thả
   * tay ra bong bóng nháy về chỗ CŨ một nhịp rồi mới nhảy tới chỗ mới.
   */
  const [placed, setPlaced] = useState<MiniPoint | null>(null)
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{ id: number; offX: number; offY: number; x: number; y: number; moved: boolean } | null>(null)
  const latest = useRef<MiniPoint | null>(null)
  const [, bump] = useState(0)

  const savedX = saved?.x ?? null
  const savedY = saved?.y ?? null
  // Cấu hình vừa đổi (ghi xong, hoặc "về mặc định") → nó là bản đúng
  useEffect(() => setPlaced(null), [savedX, savedY])

  // Cỡ cửa sổ đọc lúc render: đổi cỡ thì phải vẽ lại, không thì bong bóng nằm ngoài cửa sổ vừa thu nhỏ
  useEffect(() => {
    if (!enabled) return
    const onResize = (): void => bump((n) => n + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [enabled])

  const shownSize = collapsed ? VRM_MINI_DOT : size
  const full: MiniArea = { ...area, viewportW: window.innerWidth, viewportH: window.innerHeight }
  const box = miniBoxAt(placed ?? saved, shownSize, full)

  return {
    box,
    dragging,
    onPointerDown: (e) => {
      drag.current = { id: e.pointerId, offX: e.clientX - box.x, offY: e.clientY - box.y, x: e.clientX, y: e.clientY, moved: false }
      latest.current = null
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerMove: (e) => {
      const d = drag.current
      if (!d || d.id !== e.pointerId) return false
      if (!d.moved) {
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < VRM_MINI_DRAG_PX) return false
        d.moved = true
        setDragging(true)
      }
      latest.current = miniFracOf({ x: e.clientX - d.offX, y: e.clientY - d.offY }, shownSize, full)
      setPlaced(latest.current)
      return true
    },
    onPointerUp: (e) => {
      const d = drag.current
      if (!d || d.id !== e.pointerId) return null
      drag.current = null
      setDragging(false)
      if (!d.moved) return 'click'
      // Ghi lúc THẢ TAY: một lần kéo là hàng chục sự kiện, ghi mỗi lần là ngần ấy lượt ghi file
      if (latest.current) onCommit(latest.current)
      return 'drag'
    },
    onPointerCancel: () => {
      drag.current = null
      setDragging(false)
    }
  }
}
