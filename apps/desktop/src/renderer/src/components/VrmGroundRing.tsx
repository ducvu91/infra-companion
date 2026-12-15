import { useEffect, useId, useRef, useState } from 'react'
import type { VrmStage } from '../lib/vrmStage'
import { VRM_RING_RADIUS_FRAC } from '../lib/useVrmIntro'

/**
 * Bán kính vòng theo tỉ lệ bề ngang khung nhân vật. Khung đã gồm lề 2,2× bề ngang lúc đứng yên
 * (`VRM_WIDTH_MARGIN`), nên 0,32 ≈ vòng rộng 1,4 lần thân người — vừa lọt khung, không chạm mép.
 * Hằng số nằm ở `useVrmIntro`: đường cắt của hiệu ứng xuất hiện phải nằm đúng tâm vòng này.
 */
const RADIUS_FRAC = VRM_RING_RADIUS_FRAC

/** Tia lửa bắn lên lúc xuất hiện: vị trí ngang theo bán kính vòng. */
const BURST = [-0.78, -0.5, -0.22, 0.05, 0.3, 0.55, 0.8, -0.05]

/**
 * Vòng sáng dưới chân nhân vật khi đứng tự do trong app.
 *
 * Vẽ bằng DOM, **không** trong cảnh 3D:
 * - khung camera chỉ chừa ~4% chiều cao dưới chân, mép trước của một vòng nằm trên sàn sẽ bị cắt;
 *   ở DOM thì vòng được tràn xuống dưới khung;
 * - `measureDrawn` đo bề ngang nhân vật bằng alpha của khung hình — vòng trong cảnh sẽ bị tính
 *   là "người" và khung căn lệch.
 *
 * Nằm SAU canvas (`z-30` < `z-40` của canvas): bàn chân và tóc tự che lên vòng, đúng như vòng ở
 * dưới sàn. Độ dẹt lấy từ chính camera (`stage.groundEllipse`), nên khớp phối cảnh ở mọi cỡ.
 *
 * Chi phí: mọi chuyển động là `transform`/`opacity` của CSS → GPU tự ghép lớp, không vẽ lại
 * SVG mỗi khung hình và không thêm lượt render nào cho WebGL. `pointer-events-none` để vòng
 * không bao giờ nuốt chuột của app phía sau.
 */
export function VrmGroundRing({
  stage,
  onBelow,
  intro = false
}: {
  readonly stage: VrmStage
  /**
   * Đang trong lượt xuất hiện (`useVrmIntro`): vòng nở ra từ một điểm, một vành sáng xoay nhanh,
   * cột sáng hắt lên và tia lửa bắn ra. `'leave'` = user tắt vòng sáng trong cài đặt — vòng chỉ
   * hiện làm "cửa" cho lượt xuất hiện rồi mờ đi.
   */
  readonly intro?: false | 'stay' | 'leave'
  /**
   * Báo vòng (phần nhìn thấy) thò xuống dưới đáy khung bao nhiêu px — nơi gọi nâng vị trí mặc
   * định lên đúng chừng đó, để cả vòng nằm trên thanh trạng thái thay vì đè lên chữ của nó.
   */
  readonly onBelow?: (px: number) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [ell, setEll] = useState<{ cx: number; cy: number; rx: number; ry: number } | null>(null)
  const gid = `ring${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  // Ref: hàm của nơi gọi đổi mỗi lần render, không được làm effect đo lại
  const onBelowRef = useRef(onBelow)
  onBelowRef.current = onBelow

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    let raf = 0
    // Đọc ở khung hình SAU: `stage.resize()` (do VrmPanel gọi khi khung đổi cỡ) phải chạy trước
    // thì camera mới ở vị trí mới
    const measure = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const e = stage.groundEllipse(RADIUS_FRAC)
        if (!(e.rx > 1 && Number.isFinite(e.cx + e.cy + e.ry))) return
        setEll(e)
        // 0,9 ry: mép ngoài của vòng sáng (r 92 + nửa nét 9 trên 110 của hình vuông); hào quang mờ
        // ngoài đó được phép chạm thanh trạng thái
        onBelowRef.current?.(Math.max(0, Math.ceil(e.cy + e.ry * 0.9 - el.clientHeight)))
      })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [stage])

  const d = ell ? ell.rx * 2 : 0
  return (
    <div ref={wrapRef} aria-hidden className="pointer-events-none absolute inset-0 z-30">
      {ell && intro && (
        /* Cột sáng: từ mặt sàn hắt lên tới đỉnh khung, nằm SAU canvas nên người đứng trong lòng nó */
        <div
          className="ui-vrm-beam absolute"
          style={{ left: ell.cx - ell.rx * 0.62, width: ell.rx * 1.24, top: 0, height: Math.max(0, ell.cy) }}
        />
      )}
      {ell && (
        /* Lớp bọc riêng cho hiệu ứng nở ra: animation `transform` đặt thẳng lên hình vuông bên dưới
           sẽ đè mất `scaleY` (độ dẹt theo phối cảnh) đang đặt inline */
        <div
          className={`absolute inset-0 ${intro === 'leave' ? 'ui-vrm-ring-intro-leave' : intro ? 'ui-vrm-ring-intro' : ''}`}
          style={intro ? { transformOrigin: `${ell.cx}px ${ell.cy}px` } : undefined}
        >
          {/* Phần nằm trên sàn: vẽ trong hình vuông rồi ép dẹt theo phối cảnh */}
          <div
            className="absolute"
            style={{
              left: ell.cx - ell.rx,
              top: ell.cy - ell.rx,
              width: d,
              height: d,
              transform: `scaleY(${ell.ry / ell.rx})`
            }}
          >
            <svg viewBox="-110 -110 220 220" className="absolute inset-0 size-full overflow-visible">
              <defs>
                <radialGradient id={`${gid}h`}>
                  <stop offset="0" style={{ stopColor: 'var(--c-accent)', stopOpacity: 0.32 }} />
                  <stop offset="0.6" style={{ stopColor: 'var(--c-accent)', stopOpacity: 0.16 }} />
                  <stop offset="1" style={{ stopColor: 'var(--c-accent)', stopOpacity: 0 }} />
                </radialGradient>
              </defs>
              <circle r="108" fill={`url(#${gid}h)`} />
              <circle r="92" fill="none" strokeWidth="9" style={{ stroke: 'var(--c-accent)', opacity: 0.22 }} />
              <circle r="92" fill="none" strokeWidth="2.6" style={{ stroke: 'var(--c-accent)' }} />
              <circle r="84" fill="none" strokeWidth="1" style={{ stroke: 'var(--tone-pink)', opacity: 0.7 }} />
            </svg>
            {/* Vòng ký hiệu xoay chậm */}
            <div className="ui-vrm-ring-spin absolute inset-0">
              <svg viewBox="-110 -110 220 220" className="size-full overflow-visible">
                <circle r="72" fill="none" strokeWidth="1.6" strokeDasharray="3 7" style={{ stroke: 'var(--c-accent)', opacity: 0.85 }} />
                {Array.from({ length: 8 }, (_, i) => (
                  <path
                    key={i}
                    d="M0 -78 L3 -72 L0 -66 L-3 -72 Z"
                    transform={`rotate(${i * 45})`}
                    style={{ fill: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)', opacity: 0.9 }}
                  />
                ))}
              </svg>
            </div>
            {/* Ngôi sao sáu cánh xoay ngược chiều */}
            <div className="ui-vrm-ring-spin-rev absolute inset-0">
              <svg viewBox="-110 -110 220 220" className="size-full overflow-visible">
                <circle r="52" fill="none" strokeWidth="1" style={{ stroke: 'var(--c-accent)', opacity: 0.55 }} />
                <path
                  d="M0 -50 L43.3 25 L-43.3 25 Z M0 50 L43.3 -25 L-43.3 -25 Z"
                  fill="none"
                  strokeWidth="1.1"
                  style={{ stroke: 'var(--tone-pink)', opacity: 0.5 }}
                />
              </svg>
            </div>
            {/* Sóng lan ra theo nhịp */}
            <div className="ui-vrm-ring-pulse absolute inset-0 rounded-full border-2" style={{ borderColor: 'var(--c-accent)' }} />
            {/* Lúc xuất hiện: vành sáng xoay nhanh hai vòng rồi tắt — cái "xoay xoay" của cửa */}
            {intro && (
              <div className="ui-vrm-ring-intro-spin absolute inset-0">
                <svg viewBox="-110 -110 220 220" className="size-full overflow-visible">
                  <circle r="92" fill="none" strokeWidth="6" strokeLinecap="round" strokeDasharray="90 199" style={{ stroke: 'var(--c-accent)' }} />
                  <circle r="92" fill="none" strokeWidth="2" strokeLinecap="round" strokeDasharray="90 199" style={{ stroke: '#fff', opacity: 0.85 }} />
                  <circle r="66" fill="none" strokeWidth="3" strokeLinecap="round" strokeDasharray="40 98" style={{ stroke: 'var(--tone-pink)' }} />
                </svg>
              </div>
            )}
          </div>
          {/* Hạt sáng bay lên: KHÔNG ép dẹt — chúng bay thẳng đứng trên màn hình */}
          {[-0.62, -0.25, 0.3, 0.7].map((fx, i) => (
            <span
              key={i}
              className="ui-vrm-ring-spark absolute size-1 rounded-full"
              style={{
                left: ell.cx + fx * ell.rx,
                top: ell.cy - ell.ry * 0.2,
                background: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)',
                boxShadow: '0 0 6px currentColor',
                color: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)',
                animationDelay: `${i * 0.9}s`
              }}
            />
          ))}
          {intro &&
            BURST.map((fx, i) => (
              <span
                key={`b${i}`}
                className="ui-vrm-burst absolute size-1.5 rounded-full"
                style={{
                  left: ell.cx + fx * ell.rx,
                  top: ell.cy - ell.ry * 0.15,
                  background: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)',
                  boxShadow: '0 0 8px currentColor',
                  color: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)',
                  animationDelay: `${0.28 + (i % 4) * 0.12}s`
                }}
              />
            ))}
        </div>
      )}
    </div>
  )
}
