import { useEffect, useRef, useState } from 'react'
import { bubbleText, expressionForEvent, statusForEvent, type AppEventDto } from '@infra/shared'
import { createVrmStage, type VrmStage } from '../lib/vrmStage'
import { VrmSpeechBubble } from './VrmRadialMenu'

/** Bong bóng tự tắt sau chừng này; cửa sổ thì main ẩn muộn hơn (15 s) để nhân vật còn đứng đó một lát. */
const BUBBLE_MS = 8_000
/** Khoảng trống phía trên khung model — chỗ cho bong bóng đứng trên đầu nhân vật. */
const HEAD_ROOM_PX = 56

/**
 * F70 — nhân vật NGOÀI desktop (route `#vrm-overlay`): cửa sổ trong suốt ở góc màn hình, chỉ
 * hiện khi app đang ở khay / thu nhỏ mà có thông báo. Main quyết định hiện/ẩn (`main/overlay.ts`);
 * ở đây chỉ dựng model, đổi biểu cảm và nói câu thông báo.
 *
 * Cố ý TỐI GIẢN so với `VrmPanel`: không menu, không chat, không kéo thả, không nhìn theo chuột.
 * Cửa sổ này nằm đè lên app KHÁC của user, càng ít thứ càng tốt — mọi tương tác là một cú click
 * đưa về cửa sổ chính, nơi có đủ mọi thứ.
 */
export function VrmOverlayApp() {
  const boxRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<VrmStage | null>(null)
  const buildRef = useRef<AbortController | null>(null)
  const [bubble, setBubble] = useState<{ id: number; text: string; severity: AppEventDto['severity']; tone?: 'success' } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const ac = new AbortController()
    buildRef.current = ac
    let stage: VrmStage | null = null
    void (async () => {
      try {
        const s = await window.infra.vrm.getSettings()
        if (!s.activeId) throw new Error('no active model')
        const res = await window.infra.vrm.read(s.activeId)
        if (!res.ok) throw new Error(res.detail ?? res.reason)
        const box = boxRef.current
        if (ac.signal.aborted || !box) return
        stage = await createVrmStage(
          {
            container: box,
            bytes: res.bytes,
            fpsCap: 30,
            springBones: true,
            lookAtCursor: false,
            rotationY: s.rotationY
          },
          ac.signal
        )
        if (ac.signal.aborted) {
          stage.dispose()
          stage = null
          return
        }
        stageRef.current = stage

        // Từ đây main mới gửi thông báo và cho cửa sổ hiện — hiện sớm hơn là một ô trống
        window.infra.vrmOverlay.ready()
      } catch (e) {
        if (!ac.signal.aborted) setError(e instanceof Error ? e.message : String(e))
      }
    })()
    return () => {
      ac.abort()
      // Qua ref, không qua biến `stage`: main có thể đã cho gỡ từ trước (`dispose` bên dưới)
      stageRef.current?.dispose()
      stageRef.current = null
    }
  }, [])

  /**
   * Cửa sổ này ẩn đi vẫn vẽ đều (main tắt `backgroundThrottling`), nên main phải nói khi nào dừng.
   * `dispose` = sắp đóng hẳn: trả GPU ngay tại đây, đóng cửa sổ không thôi thì không trả hết.
   * (`?.`: chạy `pnpm dev` mà preload còn bản cũ thì chưa có hàm này.)
   */
  useEffect(
    () =>
      window.infra.vrmOverlay.onStage?.((cmd) => {
        if (cmd !== 'dispose') {
          stageRef.current?.setPaused(cmd === 'pause')
          return
        }
        // Bị gọi lúc còn đang nạp model (user mở app ngay sau cảnh báo) → huỷ luôn lượt dựng dở
        buildRef.current?.abort()
        stageRef.current?.dispose()
        stageRef.current = null
      }),
    []
  )

  // Thông báo tới: biểu cảm tức thời + dáng người giữ theo mức độ + bong bóng nói CHUYỆN GÌ.
  // Luôn hiện cái mới nhất, ghi đè cái đang hiện — cùng luật chống bão với `VrmPanel`.
  useEffect(
    () =>
      window.infra.vrmOverlay.onEvent((ev) => {
        stageRef.current?.playExpression(expressionForEvent(ev.kind, ev.severity))
        stageRef.current?.setStatus(statusForEvent(ev.kind, ev.severity))
        // "Đã ổn lại" → bong bóng xanh có ✅, như trong app. Không có nút ở đây: bấm vào nhân vật là
        // mở lại app, thêm nút trên một cửa sổ nhỏ ngoài desktop là hai đích bấm chồng nhau.
        setBubble({
          id: ev.id,
          text: bubbleText(ev.kind, ev.title),
          severity: ev.severity,
          tone: ev.kind === 'recover' ? 'success' : undefined
        })
      }),
    []
  )

  useEffect(() => {
    if (!bubble) return
    const t = window.setTimeout(() => setBubble(null), BUBBLE_MS)
    return () => window.clearTimeout(t)
  }, [bubble?.id])

  const anchor = (): { left: number; top: number; width: number; height: number } => {
    const r = boxRef.current?.getBoundingClientRect()
    // Bong bóng tự lùi lên 56px so với `top` → đặt `top` sát mép trên khung là nó đứng ngay trên đầu
    return r
      ? { left: r.left, top: r.top + 8, width: r.width, height: r.height }
      : { left: 0, top: HEAD_ROOM_PX, width: window.innerWidth, height: window.innerHeight - HEAD_ROOM_PX }
  }

  return (
    <div
      className="relative h-full w-full cursor-pointer select-none"
      style={{ background: 'transparent' }}
      title="Mở Infra Companion"
      onClick={() => window.infra.vrmOverlay.open()}
      onPointerEnter={() => window.infra.vrmOverlay.hold()}
      onPointerLeave={() => window.infra.vrmOverlay.release()}
    >
      <div ref={boxRef} className="absolute inset-x-0 bottom-0" style={{ top: HEAD_ROOM_PX }} />
      {bubble && <VrmSpeechBubble text={bubble.text} severity={bubble.severity} tone={bubble.tone} anchor={anchor()} opaque />}
      {error && (
        // Lỗi nạp thì cửa sổ này không bao giờ được hiện (main chờ READY), dòng này chỉ để đọc khi debug
        <div className="text-subtle absolute bottom-2 left-2 text-[10px]">{error}</div>
      )}
    </div>
  )
}
