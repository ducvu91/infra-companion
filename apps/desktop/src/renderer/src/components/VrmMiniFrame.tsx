import { useEffect, useId, useRef, type RefObject } from 'react'
import { MINI_DECO_FPS, MINI_SPARKLES, miniDecoPose, type MiniAlert } from '@infra/shared'
import type { VrmStage } from '../lib/vrmStage'

const ALERT_COLOR: Record<MiniAlert, string> = {
  critical: 'var(--c-danger)',
  warning: 'var(--c-warning)',
  success: 'var(--c-success)'
}

/**
 * Vành quỹ đạo nghiêng quanh vai (đơn vị viewBox = 1% cạnh bong bóng): tâm ở 75% chiều cao, rộng hơn
 * bong bóng một nửa. Nửa trên đi SAU bong bóng (nền đặc che mất phần giữa), nửa dưới đi TRƯỚC — một
 * vành phẳng đè hết lên mặt trông như dán, có trước có sau thì mới ra hình quả cầu.
 */
const ORBIT = { cy: 75, rx: 68, ry: 14, tilt: -10 } as const

const reducedMotion = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Vỏ của dạng bong bóng: các lớp sau canvas (quầng sáng, nửa sau vành quỹ đạo, nền tròn), các lớp
 * trước canvas (bóng kính, viền chuyển sắc, nửa trước vành quỹ đạo, sao), nút thu gọn, chấm báo.
 *
 * Nền phải đặc: canvas trong suốt, đặt thẳng lên chữ của terminal thì tóc và chữ lẫn vào nhau. Viền
 * nằm trước canvas để che mép cắt răng cưa của khung hình. Canvas ở `z-40`: lớp sau dùng `z-0`, lớp
 * trước `z-41` trở lên.
 *
 * **Chuyển động đi theo nhịp vẽ của nhân vật** (`stage.onFrame`), không bằng hoạt ảnh CSS: một hoạt
 * ảnh CSS nào cũng bắt trình duyệt ghép cả cửa sổ 60 lần/giây trong khi canvas chỉ vẽ 30 — đo được
 * bong bóng từ 1,8% GPU lên 7%, tức đắt ngang dạng toàn thân, mất luôn lý do có bong bóng. Và chỉ
 * cập nhật ~10 lần/giây (`MINI_DECO_FPS`). Thu gọn
 * thì sân khấu dừng nên trang trí cũng đứng; `still` (chế độ tập trung) giữ hình mà không chạy.
 *
 * Nằm TRONG khung nhân vật nên lúc thu gọn bị `transform: scale` co theo — mọi bề dày ở đây chia lại
 * cho `scale`, không thì viền 2px còn chưa tới 1px và chấm báo nhỏ như hạt bụi.
 */
export function VrmMiniFrame({
  stage,
  size,
  scale,
  alert,
  collapsed,
  still,
  onCollapse
}: {
  readonly stage: VrmStage | null
  /** Cạnh bong bóng lúc mở (px) — cho các bề dày không viết được bằng %. */
  readonly size: number
  readonly scale: number
  /** Màu viền khi đang có chuyện; `null` = viền màu nhấn. */
  readonly alert: MiniAlert | null
  readonly collapsed: boolean
  /** Đứng yên: chế độ tập trung. */
  readonly still: boolean
  readonly onCollapse: () => void
}) {
  const tone = alert ? ALERT_COLOR[alert] : 'var(--c-accent)'
  const px = (n: number): number => n / scale
  // Thu gọn: bỏ vành lẫn sao — co còn 48px thì chỉ là bụi
  const fancy = !collapsed
  const moving = fancy && !still && !!stage && !reducedMotion()
  const critical = alert === 'critical'
  const uid = useId().replace(/:/g, '')

  const haloRef = useRef<HTMLDivElement | null>(null)
  const rippleRef = useRef<HTMLDivElement | null>(null)
  const rimRef = useRef<HTMLDivElement | null>(null)
  const backRefs = { spin: useRef<HTMLDivElement | null>(null), dot: useRef<HTMLDivElement | null>(null) }
  const frontRefs = { spin: useRef<HTMLDivElement | null>(null), dot: useRef<HTMLDivElement | null>(null) }
  const sparkRefs = useRef<(SVGSVGElement | null)[]>([])
  const refs = useRef({ haloRef, rippleRef, rimRef, backRefs, frontRefs, sparkRefs })
  refs.current = { haloRef, rippleRef, rimRef, backRefs, frontRefs, sparkRefs }

  useEffect(() => {
    if (!moving || !stage) return
    const r = refs.current
    let last = -Infinity
    const off = stage.onFrame((now) => {
      // Thưa hơn canvas — xem `MINI_DECO_FPS`. Trừ 2ms: canvas 30 FPS thì đều 3 khung một lần, không lệch nhịp
      if (now - last < 1000 / MINI_DECO_FPS - 2) return
      last = now
      const p = miniDecoPose(now / 1000, critical)
      const halo = r.haloRef.current
      if (halo) {
        halo.style.opacity = String(p.halo.opacity)
        halo.style.transform = `scale(${p.halo.scale})`
      }
      const ripple = r.rippleRef.current
      if (ripple) {
        ripple.style.opacity = String(p.ripple.opacity)
        ripple.style.transform = `scale(${p.ripple.scale})`
      }
      if (r.rimRef.current) r.rimRef.current.style.transform = `rotate(${p.rimDeg}deg)`
      // Bản sau và bản trước của đốm sáng cùng một góc — lệch nhau là đốm nhảy ở chỗ giao hai nửa
      for (const o of [r.backRefs, r.frontRefs]) {
        if (o.spin.current) o.spin.current.style.transform = `rotate(${p.orbitDeg}deg)`
        if (o.dot.current) o.dot.current.style.transform = `rotate(${-p.orbitDeg}deg)`
      }
      p.sparkles.forEach((s, i) => {
        const el = r.sparkRefs.current[i]
        if (!el) return
        el.style.opacity = String(s.opacity)
        el.style.transform = `scale(${s.scale}) rotate(${s.deg}deg)`
      })
    })
    return () => {
      off()
      // Về dáng đứng yên: các giá trị này do tay ghi, React không biết mà dọn
      for (const el of [r.haloRef.current, r.rimRef.current]) {
        if (el) el.style.transform = ''
      }
      if (r.haloRef.current) r.haloRef.current.style.opacity = ''
    }
  }, [moving, stage, critical])

  return (
    <>
      {/* Quầng sáng: thở chậm lúc yên, dồn dập khi có lỗi nặng */}
      <div
        ref={haloRef}
        aria-hidden
        className="pointer-events-none absolute z-0 rounded-full"
        style={{
          inset: '-22%',
          opacity: moving ? undefined : 0.75,
          background: `radial-gradient(closest-side, color-mix(in oklab, ${tone} ${alert ? 62 : 48}%, transparent) 64%, color-mix(in oklab, ${tone} 16%, transparent) 82%, transparent)`
        }}
      />
      {critical && moving && (
        <div
          ref={rippleRef}
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0 rounded-full opacity-0"
          style={{ border: `${px(2)}px solid ${tone}` }}
        />
      )}
      {fancy && <Orbit id={`${uid}b`} tone={tone} half="back" moving={moving} refs={backRefs} />}
      {/* Nền: quả cầu thuỷ tinh — sáng ở đỉnh, đáy hắt màu nhấn lên */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-0 rounded-full"
        style={{
          background:
            'radial-gradient(circle at 50% 30%, color-mix(in oklab, var(--c-accent) 34%, var(--c-elevated)), var(--c-elevated) 72%)',
          boxShadow: `inset 0 ${-px(size * 0.05)}px ${px(size * 0.14)}px color-mix(in oklab, ${tone} 38%, transparent), 0 ${px(6)}px ${px(18)}px rgb(0 0 0 / 0.35)`
        }}
      />
      {/* Bóng kính: vệt cong trên trái + đốm nhỏ + vệt mờ dưới phải. Tĩnh, chỉ ở mép — không che mặt */}
      {fancy && (
        <svg aria-hidden viewBox="0 0 100 100" className="pointer-events-none absolute inset-0 z-[41] size-full">
          <defs>
            <radialGradient id={`${uid}g`} cx="0.5" cy="0.5" r="0.5">
              <stop offset="0" stopColor="#fff" stopOpacity="0.26" />
              <stop offset="1" stopColor="#fff" stopOpacity="0" />
            </radialGradient>
            {/* Đầu cung ở dưới trái, cuối cung ở trên phải của khung bao: sáng ở giữa, tan dần hai đầu */}
            <linearGradient id={`${uid}a`} x1="0" y1="1" x2="1" y2="0">
              <stop offset="0" stopColor="#fff" stopOpacity="0" />
              <stop offset="0.5" stopColor="#fff" stopOpacity="0.95" />
              <stop offset="1" stopColor="#fff" stopOpacity="0.15" />
            </linearGradient>
          </defs>
          <ellipse cx="30" cy="20" rx="15" ry="6" transform="rotate(-38 30 20)" fill={`url(#${uid}g)`} />
          <path d={arc(45.5, 192, 254)} fill="none" stroke={`url(#${uid}a)`} strokeWidth="1.5" strokeLinecap="round" />
          <circle cx={50 + 45.5 * Math.cos(rad(263))} cy={50 + 45.5 * Math.sin(rad(263))} r="1.1" fill="#fff" fillOpacity="0.85" />
          <path d={arc(45.5, 18, 62)} fill="none" stroke="#fff" strokeOpacity="0.2" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      )}
      {/* Viền: quầng ngoài đứng yên, vòng chuyển sắc xoay chậm phía trên */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-[41] rounded-full transition-[box-shadow] duration-300"
        style={{ boxShadow: `0 0 ${px(alert ? 14 : 9)}px color-mix(in oklab, ${tone} ${alert ? 75 : 50}%, transparent)` }}
      />
      <div
        ref={rimRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 z-[41] rounded-full"
        style={{
          background: `conic-gradient(from 0deg, ${tone}, color-mix(in oklab, ${tone} 35%, #fff) 14%, ${tone} 30%, color-mix(in oklab, ${tone} 45%, transparent) 52%, ${tone} 72%, color-mix(in oklab, ${tone} 35%, #fff) 88%, ${tone})`,
          mask: `radial-gradient(farthest-side, transparent calc(100% - ${px(2.5)}px), #000 calc(100% - ${px(2.5)}px + 0.5px))`
        }}
      />
      {fancy && <Orbit id={`${uid}f`} tone={tone} half="front" moving={moving} refs={frontRefs} />}
      {moving &&
        MINI_SPARKLES.map(([deg, dist, s], i) => (
          <svg
            key={deg}
            ref={(el) => {
              sparkRefs.current[i] = el
            }}
            aria-hidden
            viewBox="-6 -6 12 12"
            className="pointer-events-none absolute z-[42] overflow-visible opacity-0"
            width={s}
            height={s}
            style={{
              left: `calc(${50 + 50 * dist * Math.cos(rad(deg))}% - ${s / 2}px)`,
              top: `calc(${50 + 50 * dist * Math.sin(rad(deg))}% - ${s / 2}px)`
            }}
          >
            <circle r="5" fill={tone} fillOpacity="0.28" />
            <path d="M0 -6 L1.3 -1.3 L6 0 L1.3 1.3 L0 6 L-1.3 1.3 L-6 0 L-1.3 -1.3 Z" fill="#fff" />
          </svg>
        ))}
      {collapsed && alert && (
        <span
          aria-hidden
          className="pointer-events-none absolute z-[42] rounded-full"
          style={{
            width: px(13),
            height: px(13),
            right: px(0),
            top: px(0),
            background: tone,
            border: `${px(2)}px solid var(--c-app)`
          }}
        />
      )}
      {!collapsed && (
        <button
          type="button"
          // Đứng trên vành ở hướng 45°: góc vuông của khung nằm NGOÀI hình tròn, đặt ở đó là nút lơ lửng
          className="border-edge-strong bg-elevated text-muted hover:border-accent hover:text-content absolute top-[6%] right-[6%] z-[43] grid size-6 cursor-pointer place-items-center rounded-full border text-sm leading-none opacity-0 shadow-md transition-opacity duration-150 group-hover/mini:opacity-100 focus-visible:opacity-100"
          title="Thu gọn"
          aria-label="Thu gọn trợ lý ảo"
          onClick={onCollapse}
        >
          –
        </button>
      )}
    </>
  )
}

/**
 * Một nửa vành quỹ đạo + đốm sáng chạy trên nó.
 *
 * Đốm sáng chạy elip mà vẫn tròn: quay trong một khung vuông bị bẹp `scaleY` thành elip, còn bản thân
 * đốm quay NGƯỢC cùng góc (luôn đứng thẳng) và cao sẵn gấp `rx/ry` lần — bẹp xong là vừa tròn.
 */
function Orbit({
  id,
  tone,
  half,
  moving,
  refs
}: {
  readonly id: string
  readonly tone: string
  readonly half: 'back' | 'front'
  readonly moving: boolean
  readonly refs: { spin: RefObject<HTMLDivElement | null>; dot: RefObject<HTMLDivElement | null> }
}) {
  const { cy, rx, ry, tilt } = ORBIT
  const w = 2 * rx + 14
  const h = 2 * ry + 14
  const dotW = 7
  const dotH = (dotW * rx) / ry
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute ${half === 'back' ? 'z-0' : 'z-[42]'}`}
      style={{ left: `${50 - w / 2}%`, top: `${cy - h / 2}%`, width: `${w}%`, height: `${h}%`, transform: `rotate(${tilt}deg)` }}
    >
      <svg viewBox={`${-w / 2} ${-h / 2} ${w} ${h}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
        <defs>
          <linearGradient id={`${id}s`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor={tone} stopOpacity="0.15" />
            <stop offset="0.35" stopColor={tone} stopOpacity="0.9" />
            <stop offset="0.6" stopColor="#fff" stopOpacity="0.85" />
            <stop offset="1" stopColor={tone} stopOpacity="0.25" />
          </linearGradient>
          <clipPath id={`${id}c`}>
            <rect x={-w / 2} y={half === 'back' ? -h / 2 : 0} width={w} height={h / 2} />
          </clipPath>
        </defs>
        <ellipse rx={rx} ry={ry} fill="none" stroke={`url(#${id}s)`} strokeWidth="1.3" clipPath={`url(#${id}c)`} />
      </svg>
      {moving && (
        <div
          className="absolute inset-0"
          // Nửa nào thì đốm chỉ hiện ở nửa đó — cắt theo khung chưa xoay, nên đường cắt nghiêng theo vành
          style={{ clipPath: half === 'back' ? 'inset(0 0 50% 0)' : 'inset(50% 0 0 0)' }}
        >
          <div
            className="absolute top-1/2 left-1/2"
            style={{ width: `${((2 * rx) / w) * 100}%`, aspectRatio: '1', transform: `translate(-50%, -50%) scaleY(${ry / rx})` }}
          >
            <div ref={refs.spin} className="absolute inset-0">
              <div
                ref={refs.dot}
                className="absolute top-0 left-1/2"
                style={{
                  width: dotW,
                  height: dotH,
                  marginLeft: -dotW / 2,
                  marginTop: -dotH / 2,
                  background: `radial-gradient(closest-side, #fff, color-mix(in oklab, ${tone} 70%, #fff) 45%, transparent)`
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const rad = (deg: number): number => (deg * Math.PI) / 180

/** Cung tròn quanh tâm (50, 50) từ góc `a0` tới `a1` (độ, chiều kim đồng hồ, 0 = bên phải). */
function arc(r: number, a0: number, a1: number): string {
  const p = (a: number): string => `${(50 + r * Math.cos(rad(a))).toFixed(2)} ${(50 + r * Math.sin(rad(a))).toFixed(2)}`
  return `M ${p(a0)} A ${r} ${r} 0 0 1 ${p(a1)}`
}
