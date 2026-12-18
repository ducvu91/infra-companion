import { useEffect, useRef, useState, type MutableRefObject } from 'react'
import { restDue } from '@infra/shared'
import type { VrmStage } from './vrmStage'

/** Bao lâu xét lại một lần — ngủ trễ vài giây không ai thấy, xét mỗi frame thì tốn vô ích. */
const CHECK_MS = 5_000
/** Sự kiện nào tính là "user còn ở đây". `pointermove` đủ bắt cả lúc chỉ rê chuột đọc log. */
const INPUTS = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const

/**
 * Ngủ gật lúc rảnh: để yên đủ lâu (`restDue` — ban ngày 5 phút, về đêm 90 giây) thì nhân vật lim
 * dim, gật gù. Chạm chuột/phím trong cửa sổ, có thông báo, mở chat/menu là tỉnh ngay.
 *
 * `busy` = những thứ đang diễn ra trên nhân vật (chat, menu, bong bóng, đang ló ra chào…): có là
 * tỉnh, và không ngủ trong lúc đó. Truyền GIÁ TRỊ lúc render chứ không ref, để chuyển sang bận là
 * tỉnh liền thay vì chờ tới lượt xét sau.
 *
 * Trả `resting` để nơi gọi cho đi dạo/ló ra/gợi ý chờ (ngủ mà vẫn đi dạo thì vô lý) và vẽ Zzz.
 */
export function useVrmRest({
  stage,
  enabled,
  busy,
  strollingRef
}: {
  readonly stage: VrmStage | null
  readonly enabled: boolean
  readonly busy: boolean
  /** Đang đi dạo dở thì chưa ngủ — đứng lại rồi mới gật gù được. */
  readonly strollingRef: MutableRefObject<boolean>
}): { resting: boolean } {
  const [resting, setResting] = useState(false)
  const lastInput = useRef(Date.now())
  const busyRef = useRef(busy)
  busyRef.current = busy

  // Có việc là tỉnh, và tính lại thời gian rảnh từ lúc hết việc
  useEffect(() => {
    if (!busy) return
    lastInput.current = Date.now()
    setResting(false)
  }, [busy])

  useEffect(() => {
    if (!enabled) {
      setResting(false)
      return
    }
    lastInput.current = Date.now()
    const onInput = (): void => {
      lastInput.current = Date.now()
      setResting(false)
    }
    const check = (): void => {
      if (busyRef.current || strollingRef.current) {
        lastInput.current = Date.now()
        return
      }
      if (restDue(Date.now() - lastInput.current, new Date().getHours())) setResting(true)
    }
    for (const t of INPUTS) window.addEventListener(t, onInput, { capture: true, passive: true })
    const timer = window.setInterval(check, CHECK_MS)
    // Cho console/harness: `vrmRestNow()` ngủ ngay, khỏi chờ 5 phút; `vrmRestNow(false)` đánh thức
    const w = window as unknown as { vrmRestNow?: (on?: boolean) => void }
    const now = (on = true): void => {
      if (on) {
        lastInput.current = 0
        setResting(true)
      } else onInput()
    }
    w.vrmRestNow = now
    return () => {
      for (const t of INPUTS) window.removeEventListener(t, onInput, { capture: true })
      clearInterval(timer)
      if (w.vrmRestNow === now) delete w.vrmRestNow
    }
  }, [enabled, strollingRef])

  const on = resting && enabled
  useEffect(() => {
    stage?.setDrowsy(on)
  }, [stage, on])
  // Gỡ panel lúc đang ngủ: stage mới dựng lại phải thức, không thừa hưởng trạng thái cũ
  useEffect(() => () => stage?.setDrowsy(false), [stage])

  return { resting: on }
}
