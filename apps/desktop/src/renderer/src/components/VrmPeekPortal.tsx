import { useId, type CSSProperties } from 'react'
import type { PeekPortal } from '../lib/useVrmPeek'

/**
 * Hiệu ứng ở chỗ nhân vật ló lên (`useVrmPeek`), chia HAI LỚP quanh canvas:
 *
 * - `VrmPeekPortal` (SAU người): vòng sáng, cột sáng hắt lên, nửa sau vòng quỹ đạo. Nơi gọi đặt nó
 *   TRƯỚC thẻ nhân vật trong DOM (cùng tầng `z-40`) nên thân người che lên. Nửa trước của vòng sáng
 *   nằm dưới đường cắt — chỗ canvas không vẽ gì — nên vẫn thấy, đúng như người trồi lên giữa vòng.
 * - `VrmPeekFx` (TRƯỚC người): nửa trước vòng quỹ đạo, tia lửa, cánh hoa, lấp lánh, dấu "!" và bong
 *   bóng cạnh đầu. Nơi gọi đặt nó trong lớp nổi SAU thẻ nhân vật.
 *
 * Kiểu nghiêng người ló từ mép dọc (`portal.kind === 'side'`) không có vòng sáng: thay bằng một đường
 * sáng chạy dọc mép (che luôn vết cắt thẳng của canvas), tia lửa và cánh hoa bung ra từ mép.
 *
 * Mọi thứ đi theo `portal.phase` (open → rise → hold → leave → close): hiệu ứng một lượt (cột sáng,
 * tia lửa, cánh hoa) bắt đầu lúc phần tử được gắn vào và tự tắt ở cuối animation; hiệu ứng theo bước
 * (vòng quỹ đạo, dấu "!", bong bóng) mờ đi khi sang bước `leave`.
 *
 * Chi phí: chỉ `transform`/`opacity` của CSS (GPU tự ghép lớp), ~30 phần tử trong ~7 giây, 2–3 phút
 * một lần. Không thêm lượt vẽ WebGL nào. Toạ độ là toạ độ cửa sổ.
 */
export function VrmPeekPortal({ portal }: { readonly portal: PeekPortal }) {
  const gid = `peek${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const { phase } = portal
  if (portal.kind === 'side') return null
  const d = portal.rx * 2
  const beamH = portal.showH * 1.3
  return (
    <>
      {/* Cột sáng: từ vòng hắt lên quá đỉnh đầu, người đứng trong lòng nó */}
      {(phase === 'open' || phase === 'rise' || phase === 'hold') && (
        <div
          aria-hidden
          className="ui-vrm-peek-beam absolute"
          style={{ left: portal.x - portal.rx * 0.62, width: portal.rx * 1.24, top: portal.y - beamH, height: beamH }}
        />
      )}
      {phase !== 'open' && phase !== 'close' && <Orbit portal={portal} half="back" />}
      <div
        aria-hidden
        className={`absolute ${phase === 'close' ? 'ui-vrm-portal-out' : 'ui-vrm-portal-in'}`}
        style={{ left: portal.x - portal.rx, top: portal.y - portal.ry, width: d, height: portal.ry * 2 }}
      >
        {/* Vẽ trong hình vuông rồi ép dẹt — lớp bọc ngoài giữ animation `transform` riêng */}
        <div className="absolute left-0 w-full" style={{ top: portal.ry - portal.rx, height: d, transform: `scaleY(${portal.ry / portal.rx})` }}>
          <svg viewBox="-110 -110 220 220" className="absolute inset-0 size-full overflow-visible">
            <defs>
              <radialGradient id={gid}>
                <stop offset="0" style={{ stopColor: 'var(--c-accent)', stopOpacity: 0.5 }} />
                <stop offset="0.6" style={{ stopColor: 'var(--c-accent)', stopOpacity: 0.22 }} />
                <stop offset="1" style={{ stopColor: 'var(--c-accent)', stopOpacity: 0 }} />
              </radialGradient>
            </defs>
            <circle r="108" fill={`url(#${gid})`} />
            <circle r="92" fill="none" strokeWidth="12" style={{ stroke: 'var(--c-accent)', opacity: 0.28 }} />
            <circle r="92" fill="none" strokeWidth="3.4" style={{ stroke: 'var(--c-accent)' }} />
            <circle r="92" fill="none" strokeWidth="1.2" style={{ stroke: '#fff', opacity: 0.7 }} />
            <circle r="80" fill="none" strokeWidth="1.4" style={{ stroke: 'var(--tone-pink)', opacity: 0.75 }} />
          </svg>
          {/* Vòng ký hiệu xoay chậm + ngôi sao — như vòng ở chỗ cũ, cho ra cùng một "cửa" */}
          <div className="ui-vrm-ring-spin absolute inset-0">
            <svg viewBox="-110 -110 220 220" className="size-full overflow-visible">
              <circle r="68" fill="none" strokeWidth="2" strokeDasharray="3 8" style={{ stroke: 'var(--c-accent)', opacity: 0.9 }} />
              {Array.from({ length: 8 }, (_, i) => (
                <path
                  key={i}
                  d="M0 -76 L3 -70 L0 -64 L-3 -70 Z"
                  transform={`rotate(${i * 45})`}
                  style={{ fill: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)' }}
                />
              ))}
            </svg>
          </div>
          <div className="ui-vrm-ring-spin-rev absolute inset-0">
            <svg viewBox="-110 -110 220 220" className="size-full overflow-visible">
              <path
                d="M0 -50 L43.3 25 L-43.3 25 Z M0 50 L43.3 -25 L-43.3 -25 Z"
                fill="none"
                strokeWidth="1.4"
                style={{ stroke: 'var(--tone-pink)', opacity: 0.6 }}
              />
            </svg>
          </div>
          {/* Lúc mở: vành sáng xoay nhanh rồi tắt */}
          {phase !== 'close' && (
            <div className="ui-vrm-ring-intro-spin absolute inset-0">
              <svg viewBox="-110 -110 220 220" className="size-full overflow-visible">
                <circle r="92" fill="none" strokeWidth="6" strokeLinecap="round" strokeDasharray="90 199" style={{ stroke: 'var(--c-accent)' }} />
                <circle r="92" fill="none" strokeWidth="2" strokeLinecap="round" strokeDasharray="90 199" style={{ stroke: '#fff', opacity: 0.85 }} />
              </svg>
            </div>
          )}
          <div className="ui-vrm-ring-pulse absolute inset-0 rounded-full border-2" style={{ borderColor: 'var(--c-accent)' }} />
        </div>
      </div>
    </>
  )
}

/** Tia lửa bắn lên lúc mở: vị trí ngang theo bán kính vòng, độ trễ theo nhịp nhân vật trồi lên. */
const BURST = [-0.8, -0.52, -0.24, 0.04, 0.3, 0.56, 0.82, -0.06]
/**
 * Cánh hoa: [x theo bán kính vòng, độ trôi ngang (px), độ bay lên theo chiều cao phần lộ ra, độ xoay,
 * độ trễ (s), cỡ (px)]. Viết tay thay vì `Math.random` để mỗi lần render ra cùng một bộ — ngẫu nhiên
 * trong lúc render là mỗi lượt render một vị trí khác, cánh hoa nhảy loạn.
 */
const PETALS: readonly [number, number, number, number, number, number][] = [
  [-0.55, -70, 0.95, 260, 0.15, 11],
  [0.6, 85, 1.1, -300, 0.3, 12],
  [-0.2, -40, 1.25, 200, 0.55, 9],
  [0.25, 55, 0.85, -220, 0.75, 10],
  [-0.75, -105, 0.7, 340, 0.95, 12],
  [0.8, 110, 0.9, -260, 1.15, 11],
  [-0.4, -60, 1.15, 280, 1.45, 10],
  [0.45, 70, 1.2, -320, 1.7, 9],
  [-0.65, -90, 0.8, 240, 2.0, 11],
  [0.7, 95, 1.0, -280, 2.3, 10]
]
/** Lấp lánh quanh đầu lúc vẫy: [x, y theo khoảng ngực→đầu, độ trễ (s), cỡ (px)]. */
const TWINKLES: readonly [number, number, number, number][] = [
  [-1.5, -0.7, 0, 14],
  [1.6, -1.2, 0.35, 12],
  [-1.8, 0.4, 0.7, 10],
  [1.9, 0.3, 0.2, 13],
  [0.3, -1.8, 0.55, 10]
]

export function VrmPeekFx({ portal }: { readonly portal: PeekPortal }) {
  const { phase } = portal
  if (phase === 'close') return null
  if (portal.kind === 'side') return <SideFx portal={portal} />
  const up = phase === 'hold' || phase === 'leave'
  return (
    <>
      {phase !== 'open' && <Orbit portal={portal} half="front" />}
      {phase !== 'leave' &&
        BURST.map((fx, i) => (
          <span
            key={`b${i}`}
            aria-hidden
            className="ui-vrm-burst absolute size-1.5 rounded-full"
            style={{
              left: portal.x + fx * portal.rx,
              top: portal.y - portal.ry * 0.2,
              background: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)',
              boxShadow: '0 0 8px currentColor',
              color: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)',
              animationDelay: `${0.2 + (i % 4) * 0.12}s`
            }}
          />
        ))}
      {phase !== 'open' &&
        PETALS.map(([fx, dx, fy, rot, delay, size], i) => (
          <svg
            key={`p${i}`}
            aria-hidden
            viewBox="0 0 10 12"
            className="ui-vrm-petal absolute overflow-visible"
            width={size}
            height={size * 1.2}
            style={
              {
                left: portal.x + fx * portal.rx - size / 2,
                top: portal.y - portal.ry * 0.5,
                animationDelay: `${delay}s`,
                '--dx': `${dx}px`,
                '--dy': `${-fy * portal.showH}px`,
                '--rot': `${rot}deg`
              } as CSSProperties
            }
          >
            {/* Cánh anh đào: giọt nước có khía ở đỉnh */}
            <path
              d="M5 2 L3.4 0.2 C0.8 2.4 0 7.4 5 12 C10 7.4 9.2 2.4 6.6 0.2 Z"
              style={{ fill: 'color-mix(in srgb, var(--tone-pink) 55%, #fff)', stroke: 'var(--tone-pink)', strokeWidth: 0.6 }}
            />
          </svg>
        ))}
      {phase === 'hold' && <Twinkles portal={portal} />}
      {up && <Emote portal={portal} leaving={phase === 'leave'} />}
    </>
  )
}

function Twinkles({ portal }: { readonly portal: PeekPortal }) {
  return (
    <>
      {TWINKLES.map(([fx, fy, delay, size], i) => (
        <svg
          key={`t${i}`}
          aria-hidden
          viewBox="-6 -6 12 12"
          className="ui-vrm-twinkle absolute overflow-visible"
          width={size}
          height={size}
          style={{
            // Kiểu nghiêng: chỉ rải ở phía lộ ra — phía kia là sau mép, khung khác
            left: portal.headX + (portal.kind === 'side' ? Math.abs(fx) * portal.dir : fx) * portal.headD - size / 2,
            top: portal.headY + fy * portal.headD - size / 2,
            animationDelay: `${delay}s`,
            filter: 'drop-shadow(0 0 3px var(--c-accent))'
          }}
        >
          <path d="M0 -6 L1.3 -1.3 L6 0 L1.3 1.3 L0 6 L-1.3 1.3 L-6 0 L-1.3 -1.3 Z" fill="#fff" />
        </svg>
      ))}
    </>
  )
}

/** Tia lửa bung ra từ mép dọc: [vị trí dọc theo đường sáng 0–1, độ bay ngang (px), độ bay dọc (px), độ trễ (s)]. */
const SIDE_SPARKS: readonly [number, number, number, number][] = [
  [0.15, 60, -40, 0.15],
  [0.3, 85, -10, 0.3],
  [0.45, 70, -55, 0.2],
  [0.6, 95, 15, 0.4],
  [0.75, 65, -25, 0.25],
  [0.9, 80, 20, 0.45],
  [0.38, 45, -70, 0.55],
  [0.68, 50, 40, 0.6]
]

/**
 * Kiểu nghiêng người ló từ mép dọc: đường sáng dọc mép (nằm TRƯỚC người, che vết cắt thẳng của canvas
 * thành một mép cửa phát sáng), tia lửa và cánh hoa bung về phía lộ ra, lấp lánh + dấu "!" + bong bóng.
 */
function SideFx({ portal }: { readonly portal: PeekPortal }) {
  const { phase, dir } = portal
  const up = phase === 'hold' || phase === 'leave'
  const seamH = Math.max(0, portal.seamBottom - portal.seamTop)
  return (
    <>
      <div
        aria-hidden
        className={`absolute ${phase === 'leave' ? 'ui-vrm-seam-out' : 'ui-vrm-seam-in'}`}
        style={{
          left: portal.x - 8,
          top: portal.seamTop,
          width: 16,
          height: seamH,
          WebkitMaskImage: 'linear-gradient(to bottom, transparent, black 18%, black 82%, transparent)',
          maskImage: 'linear-gradient(to bottom, transparent, black 18%, black 82%, transparent)'
        }}
      >
        {/* Quầng màu nhấn hai bên + lõi trắng */}
        <div
          className="ui-vrm-seam-pulse absolute inset-y-0"
          style={{
            left: 2,
            width: 12,
            borderRadius: 6,
            background: 'linear-gradient(to right, transparent, color-mix(in srgb, var(--c-accent) 70%, transparent), transparent)'
          }}
        />
        <div
          className="absolute inset-y-0"
          style={{
            left: 7,
            width: 2,
            borderRadius: 1,
            background: 'linear-gradient(to bottom, var(--tone-pink), #fff 30%, #fff 70%, var(--c-accent))',
            boxShadow: '0 0 6px 1px var(--c-accent)'
          }}
        />
      </div>
      {phase !== 'leave' &&
        SIDE_SPARKS.map(([fy, dx, dy, delay], i) => (
          <span
            key={`s${i}`}
            aria-hidden
            className="ui-vrm-spark absolute size-1.5 rounded-full"
            style={
              {
                left: portal.x - 3,
                top: portal.seamTop + fy * seamH,
                background: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)',
                boxShadow: '0 0 8px currentColor',
                color: i % 2 ? 'var(--tone-pink)' : 'var(--c-accent)',
                animationDelay: `${delay}s`,
                '--dx': `${dir * dx}px`,
                '--dy': `${dy}px`
              } as CSSProperties
            }
          />
        ))}
      {phase !== 'open' &&
        PETALS.map(([fx, dx, fy, rot, delay, size], i) => (
          <svg
            key={`p${i}`}
            aria-hidden
            viewBox="0 0 10 12"
            className="ui-vrm-petal absolute overflow-visible"
            width={size}
            height={size * 1.2}
            style={
              {
                left: portal.x + dir * 6 - size / 2,
                // Rải dọc đường sáng theo `fx` (−0,8…0,8 → 10%…90% chiều dài)
                top: portal.seamTop + ((fx + 1) / 2) * seamH,
                animationDelay: `${delay}s`,
                '--dx': `${dir * Math.abs(dx) * 1.2}px`,
                '--dy': `${-fy * portal.headD * 1.4}px`,
                '--rot': `${rot}deg`
              } as CSSProperties
            }
          >
            <path
              d="M5 2 L3.4 0.2 C0.8 2.4 0 7.4 5 12 C10 7.4 9.2 2.4 6.6 0.2 Z"
              style={{ fill: 'color-mix(in srgb, var(--tone-pink) 55%, #fff)', stroke: 'var(--tone-pink)', strokeWidth: 0.6 }}
            />
          </svg>
        ))}
      {phase === 'hold' && <Twinkles portal={portal} />}
      {up && <Emote portal={portal} leaving={phase === 'leave'} />}
    </>
  )
}

/**
 * Vòng quỹ đạo quanh vai, xoay: một vòng tròn ép dẹt theo phối cảnh, cắt làm hai nửa. Nửa XA (trên)
 * vẽ sau người, nửa GẦN (dưới) vẽ trước người — ba lớp lồng nhau để ba animation (hiện ra, ép dẹt,
 * xoay) không đè `transform` của nhau.
 */
function Orbit({ portal, half }: { readonly portal: PeekPortal; readonly half: 'back' | 'front' }) {
  const rx = portal.rx * 0.95
  const flat = (portal.ry / portal.rx) * 1.15
  const ry = rx * flat
  const cy = portal.y - portal.showH * 0.4
  return (
    <div
      aria-hidden
      className={`absolute ${portal.phase === 'leave' ? 'ui-vrm-peek-orbit-out' : 'ui-vrm-peek-orbit-in'}`}
      style={{
        left: portal.x - rx,
        top: cy - ry,
        width: rx * 2,
        height: ry * 2,
        // Âm ở ba cạnh kia: chừa chỗ cho quầng sáng của nét vẽ
        clipPath: half === 'back' ? 'inset(-24px -24px 50% -24px)' : 'inset(50% -24px -24px -24px)'
      }}
    >
      <div className="absolute left-0 w-full" style={{ top: ry - rx, height: rx * 2, transform: `scaleY(${flat})` }}>
        <div className="ui-vrm-peek-orbit-spin absolute inset-0">
          <svg viewBox="-110 -110 220 220" className="size-full overflow-visible">
            <circle r="100" fill="none" strokeWidth="5" style={{ stroke: 'var(--c-accent)', opacity: 0.25 }} />
            <circle r="100" fill="none" strokeWidth="1.6" strokeDasharray="26 10 4 10" style={{ stroke: 'var(--c-accent)' }} />
            <circle r="100" fill="none" strokeWidth="2.6" strokeLinecap="round" strokeDasharray="60 568" style={{ stroke: '#fff', opacity: 0.9 }} />
            {[20, 140, 250].map((a) => (
              <circle key={a} r="3.4" cx={100 * Math.cos((a * Math.PI) / 180)} cy={100 * Math.sin((a * Math.PI) / 180)} style={{ fill: 'var(--tone-pink)' }} />
            ))}
          </svg>
        </div>
      </div>
    </div>
  )
}

/**
 * Dấu "!" ngạc nhiên trên đầu + bong bóng mặt mèo cạnh mặt — bật ra khi đã trồi hết, mờ đi lúc chìm.
 *
 * Đặt sao cho KHÔNG đè tay đang vẫy: kiểu trồi lên thì tay vẫy ở bên trái màn hình → đặt bên phải,
 * cạnh mặt. Kiểu nghiêng thì tay vẫy nằm ở phía lộ ra, ngang đầu → đặt cao hơn, cũng về phía lộ ra
 * (phía kia là mép, sau mép là khung khác); ló sang trái thì lật gương cả hai.
 */
function emotePlace(p: PeekPortal): { bangX: number; bangY: number; bubbleX: number; bubbleY: number; flip: boolean } {
  const D = p.headD
  if (p.kind !== 'side') {
    return { bangX: p.headX + D * 0.45, bangY: p.headY - D * 1.25, bubbleX: p.headX + D * 0.95, bubbleY: p.headY - D * 0.6, flip: false }
  }
  if (p.dir === 1) {
    return { bangX: p.headX + D * 0.1, bangY: p.headY - D * 1.55, bubbleX: p.headX + D * 1.2, bubbleY: p.headY - D * 1.75, flip: false }
  }
  return { bangX: p.headX - D * 0.1 - 36, bangY: p.headY - D * 1.55, bubbleX: p.headX - D * 1.2 - 48, bubbleY: p.headY - D * 1.75, flip: true }
}

function Emote({ portal, leaving }: { readonly portal: PeekPortal; readonly leaving: boolean }) {
  const place = emotePlace(portal)
  const clampX = (x: number): number => Math.max(4, Math.min(window.innerWidth - 56, x))
  const bangX = clampX(place.bangX)
  const bangY = Math.max(4, place.bangY)
  const bubbleX = clampX(place.bubbleX)
  const bubbleY = Math.max(4, place.bubbleY)
  const origin = place.flip ? '100% 100%' : '0% 100%'
  return (
    <>
      <svg
        aria-hidden
        viewBox="0 0 36 36"
        width={36}
        height={36}
        className={`absolute overflow-visible ${leaving ? 'ui-vrm-emote-out' : 'ui-vrm-emote-in'}`}
        style={{ left: bangX, top: bangY, transformOrigin: origin }}
      >
        {/* Lật gương bằng thuộc tính SVG, không bằng CSS: `transform` CSS đang dùng cho nhịp đập */}
        <g transform={place.flip ? 'translate(36 0) scale(-1 1)' : undefined}>
        <g className={leaving ? '' : 'ui-vrm-emote-bang'} style={{ transformOrigin: '4px 32px' }}>
          {[-95, -55, -15].map((a) => {
            const r = (a * Math.PI) / 180
            const p = (k: number): string => `${4 + k * Math.cos(r)} ${32 + k * Math.sin(r)}`
            return (
              <g key={a}>
                <path d={`M${p(10)} L${p(26)}`} strokeWidth="6" strokeLinecap="round" style={{ stroke: '#b45309' }} />
                <path d={`M${p(10)} L${p(26)}`} strokeWidth="3.6" strokeLinecap="round" style={{ stroke: '#fcd34d' }} />
              </g>
            )
          })}
        </g>
        </g>
      </svg>
      <div
        aria-hidden
        className={`absolute ${leaving ? 'ui-vrm-emote-out' : 'ui-vrm-emote-in'}`}
        style={{ left: bubbleX, top: bubbleY, transformOrigin: origin, animationDelay: leaving ? undefined : '0.12s' }}
      >
        <svg
          viewBox="0 0 48 42"
          width={48}
          height={42}
          className="ui-vrm-emote-float overflow-visible"
          style={{ filter: 'drop-shadow(0 0 5px var(--c-accent))' }}
        >
          <g transform={place.flip ? 'translate(48 0) scale(-1 1)' : undefined}>
          {/* Bong bóng tròn, đuôi chỉ về phía mặt (dưới trái; lật gương thì dưới phải) */}
          <path
            d="M24 3 C36 3 45 10 45 19 C45 28 36 35 24 35 C21 35 18 34.5 15.5 33.5 L6 39 L9 30 C5 27 3 23 3 19 C3 10 12 3 24 3 Z"
            strokeWidth="2"
            style={{ fill: 'color-mix(in srgb, var(--c-panel) 82%, var(--c-accent))', stroke: 'var(--c-accent)' }}
          />
          {/* Mặt mèo */}
          <g strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" fill="none" style={{ stroke: 'color-mix(in srgb, var(--c-accent) 45%, #fff)' }}>
            <path d="M14 15 L15 8 L19.5 12 C22.5 11 25.5 11 28.5 12 L33 8 L34 15 C35.5 17 35.5 21 34 23.5 C32 27 28 28.5 24 28.5 C20 28.5 16 27 14 23.5 C12.5 21 12.5 17 14 15 Z" />
            <path d="M20.5 22.6 C21.5 24 23 24 24 22.8 C25 24 26.5 24 27.5 22.6" />
          </g>
          <circle cx="19.5" cy="19" r="1.7" style={{ fill: 'color-mix(in srgb, var(--c-accent) 45%, #fff)' }} />
          <circle cx="28.5" cy="19" r="1.7" style={{ fill: 'color-mix(in srgb, var(--c-accent) 45%, #fff)' }} />
          <circle cx="16.5" cy="23" r="1.6" style={{ fill: 'var(--tone-pink)', opacity: 0.7 }} />
          <circle cx="31.5" cy="23" r="1.6" style={{ fill: 'var(--tone-pink)', opacity: 0.7 }} />
          </g>
        </svg>
      </div>
    </>
  )
}
