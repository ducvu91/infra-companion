import { useEffect, useState } from 'react'
import { confettiBurst, confettiEndMs, type ConfettiParticle } from '@infra/shared'
import type { VrmStage } from '../lib/vrmStage'

/**
 * Hiệu ứng DOM quanh nhân vật cho phần "bạn đồng hành": pháo giấy khi hết lỗi, chữ Zzz khi ngủ gật.
 *
 * Cùng cách làm với `VrmHeartBurst`: DOM + Web Animations API, gốc toạ độ lấy từ xương thật
 * (`projectBones`), cỡ theo `pxPerMeter` — đoán theo tỉ lệ khung thì lệch ngay khi user zoom/xoay.
 * Không vẽ vào WebGL: vài chục mảnh giấy không đáng thêm một lớp particle vào scene, và DOM tự dọn
 * khi gỡ. `motion-reduce:hidden` vì máy bật "giảm chuyển động" thì đây đúng là thứ phải tắt.
 */

const CONFETTI_COLORS = ['#22c55e', '#facc15', '#38bdf8', '#f472b6', '#a78bfa'] as const

interface ConfettiShot {
  key: number
  left: number
  top: number
  unitPx: number
  particles: ConfettiParticle[]
}

/** Gốc toạ độ ở đỉnh đầu, % theo khung. `null` = model không có xương nào dùng được. */
function headOrigin(stage: VrmStage): { left: number; top: number } | null {
  const p = stage.projectBones(['head']) ?? stage.projectBones(['upperChest', 'chest'])
  if (!p) return null
  return { left: ((p.nx + 1) / 2) * 100, top: ((1 - p.ny) / 2) * 100 }
}

/**
 * Pháo giấy bắn lên từ đầu nhân vật. `fire` = khoá của lượt bắn (thường là id sự kiện "đã ổn lại");
 * đổi khoá là bắn lượt mới, lượt cũ đang bay bị thay luôn — dồn nhiều lượt chồng nhau chỉ thành rối.
 */
export function VrmConfettiBurst({ stage, fire }: { readonly stage: VrmStage | null; readonly fire: number | null }) {
  const [shot, setShot] = useState<ConfettiShot | null>(null)

  useEffect(() => {
    setShot(null)
    if (!stage || fire === null) return
    const o = headOrigin(stage)
    if (!o) return
    const particles = confettiBurst(Math.random, 26, CONFETTI_COLORS.length)
    setShot({
      key: fire,
      ...o,
      // ~0,35 m là bề rộng vai — cùng thước với tim của `VrmHeartBurst`
      unitPx: Math.max(18, stage.pxPerMeter() * 0.35),
      particles
    })
    const t = window.setTimeout(() => setShot(null), confettiEndMs(particles) + 100)
    return () => clearTimeout(t)
  }, [stage, fire])

  if (!shot) return null
  return (
    <div className="pointer-events-none absolute inset-0 z-50 motion-reduce:hidden" aria-hidden>
      {shot.particles.map((p, i) => (
        <span
          key={`${shot.key}-${i}`}
          className="absolute rounded-[1px]"
          style={{
            left: `${shot.left}%`,
            top: `${shot.top}%`,
            width: p.w,
            height: p.h,
            background: CONFETTI_COLORS[p.color % CONFETTI_COLORS.length],
            boxShadow: '0 0 2px rgba(0,0,0,0.25)',
            opacity: 0
          }}
          ref={(el) => {
            // Chạy đúng một lần cho mỗi mảnh: ref callback gọi lại mỗi render
            if (!el || el.dataset.played) return
            el.dataset.played = '1'
            const u = shot.unitPx
            const peakX = p.dx * 0.55 * u
            const endX = p.dx * u
            const peakY = -p.up * u
            const endY = (-p.up + p.fall) * u
            el.animate(
              [
                // Bắn lên nhanh rồi chậm dần (đoạn đầu), rơi xuống nhanh dần (đoạn sau) — có "trọng lực"
                { transform: 'translate(-50%, -50%) rotate(0deg) scale(0.6)', opacity: 1, easing: 'cubic-bezier(0.15, 0.85, 0.35, 1)' },
                {
                  transform: `translate(calc(-50% + ${peakX}px), calc(-50% + ${peakY}px)) rotate(${p.rot * 0.4}deg) scale(1)`,
                  opacity: 1,
                  offset: 0.3,
                  easing: 'cubic-bezier(0.45, 0, 0.9, 0.6)'
                },
                // Giữ rõ tới gần cuối rồi mới mờ: mờ dần suốt lượt rơi thì mảnh biến mất trên đầu nhân vật
                { opacity: 1, offset: 0.78 },
                { transform: `translate(calc(-50% + ${endX}px), calc(-50% + ${endY}px)) rotate(${p.rot}deg) scale(0.9)`, opacity: 0 }
              ],
              { duration: p.lifeMs, delay: p.delayMs, fill: 'both' }
            )
          }}
        />
      ))}
    </div>
  )
}

/** Một chữ Z đang bay. */
interface Zed {
  key: number
  left: number
  top: number
  size: number
  unitPx: number
}

/** Mỗi chữ Z bay bao lâu, và cách nhau bao lâu. */
const ZZZ_LIFE_MS = 2600
const ZZZ_EVERY_MS = 1100

/**
 * Chữ "Z" bay lên chéo từ bên đầu nhân vật trong lúc ngủ gật. Đo lại vị trí đầu ở MỖI chữ mới: đầu
 * đang gật gù, đặt cố định một chỗ thì chữ Z tách khỏi người sau vài nhịp.
 */
export function VrmZzz({ stage, active }: { readonly stage: VrmStage | null; readonly active: boolean }) {
  const [zeds, setZeds] = useState<Zed[]>([])

  useEffect(() => {
    if (!active || !stage) {
      setZeds([])
      return
    }
    let n = 0
    const spawn = (): void => {
      const o = headOrigin(stage)
      if (!o) return
      const unitPx = Math.max(16, stage.pxPerMeter() * 0.35)
      const key = Date.now() + n
      // Ba cỡ xoay vòng: z nhỏ → Z vừa → Z to, đúng hình "Zzz" quen mắt
      const size = [14, 18, 23][n % 3]!
      n += 1
      setZeds((cur) => [...cur.filter((z) => key - z.key < ZZZ_LIFE_MS), { key, ...o, size, unitPx }])
    }
    spawn()
    const t = window.setInterval(spawn, ZZZ_EVERY_MS)
    return () => clearInterval(t)
  }, [active, stage])

  if (zeds.length === 0) return null
  return (
    <div className="pointer-events-none absolute inset-0 z-50 motion-reduce:hidden" aria-hidden>
      {zeds.map((z) => (
        <span
          key={z.key}
          className="absolute font-extrabold italic leading-none select-none"
          style={{
            left: `${z.left}%`,
            top: `${z.top}%`,
            fontSize: z.size,
            // Màu nhấn pha với MÀU CHỮ của theme: nền tối thì chữ sáng → Z sáng, nền sáng thì chữ tối →
            // Z đậm. Bản đầu dùng thẳng màu nhấn (vô hình trên neon), bản hai pha trắng (vô hình trên
            // theme sáng) — một màu cố định không đọc được trên cả hai.
            color: 'color-mix(in oklab, var(--c-accent) 50%, var(--c-content))',
            textShadow: '0 0 8px color-mix(in oklab, var(--c-accent) 70%, transparent)',
            opacity: 0
          }}
          ref={(el) => {
            if (!el || el.dataset.played) return
            el.dataset.played = '1'
            const u = z.unitPx
            el.animate(
              [
                { transform: `translate(${u * 0.25}px, ${-u * 0.35}px) scale(0.6)`, opacity: 0 },
                { transform: `translate(${u * 0.45}px, ${-u * 0.7}px) scale(1)`, opacity: 1, offset: 0.2 },
                { opacity: 1, offset: 0.65 },
                { transform: `translate(${u * 0.95}px, ${-u * 1.8}px) scale(1.2)`, opacity: 0 }
              ],
              { duration: ZZZ_LIFE_MS, easing: 'ease-out', fill: 'both' }
            )
          }}
        >
          Z
        </span>
      ))}
    </div>
  )
}
