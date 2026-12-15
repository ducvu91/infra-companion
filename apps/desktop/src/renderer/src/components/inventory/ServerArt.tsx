import { useId, type ReactNode } from 'react'
import type { InvRole } from '@infra/shared'

/**
 * Hình máy chủ trên thẻ Inventory: ba tủ rack isometric xếp lùi về sau, đứng trên một vầng sáng.
 * Màu theo vai trò (`--art`, đặt bởi class `inv-role-*`); máy DB có thêm chồng đĩa dữ liệu, máy cache
 * có thêm chồng khối nhỏ. Vẽ bằng SVG để đổi màu theo theme và không làm nặng bundle.
 *
 * Mặt trước (trái) có các ngăn máy + đèn; đèn chỉ sáng khi máy đang online.
 */

type Pt = readonly [number, number]
const poly = (p: readonly Pt[]): string => p.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')

/** Hộp isometric: góc đáy trước ở (cx, cy), mặt trái rộng a, mặt phải rộng b, cao h. */
function box(cx: number, cy: number, a: number, b: number, h: number) {
  return {
    left: [[cx, cy], [cx - a, cy - a / 2], [cx - a, cy - a / 2 - h], [cx, cy - h]] as Pt[],
    right: [[cx, cy], [cx + b, cy - b / 2], [cx + b, cy - b / 2 - h], [cx, cy - h]] as Pt[],
    top: [[cx, cy - h], [cx - a, cy - a / 2 - h], [cx - a + b, cy - a / 2 - b / 2 - h], [cx + b, cy - b / 2 - h]] as Pt[]
  }
}

function Rack({ cx, cy, a, b, h, lit }: { cx: number; cy: number; a: number; b: number; h: number; lit: boolean }) {
  const f = box(cx, cy, a, b, h)
  const units: ReactNode[] = []
  const n = Math.floor((h - 8) / 7)
  for (let i = 0; i < n; i++) {
    const y = cy - 5 - i * 7
    // ngăn máy: một vạch chạy theo mặt trái + hai đèn ở mép gần
    units.push(<line key={`u${i}`} className="art-unit" x1={cx - a + 3} y1={y - (a - 3) / 2} x2={cx - 2} y2={y - 1} />)
    units.push(<circle key={`l${i}`} className={lit ? (i % 3 === 1 ? 'art-led2' : 'art-led') : 'art-led-off'} cx={cx - a + 6} cy={y - (a - 6) / 2 - 2.6} r={0.9} />)
    if (i % 2 === 0) units.push(<circle key={`m${i}`} className={lit ? 'art-led' : 'art-led-off'} cx={cx - a + 9} cy={y - (a - 9) / 2 - 2.6} r={0.9} />)
  }
  const vents: ReactNode[] = []
  for (let k = 1; k <= 3; k++) {
    const x = cx + (b * k) / 4
    vents.push(<line key={k} className="art-vent" x1={x} y1={cy - (b * k) / 8 - 4} x2={x} y2={cy - (b * k) / 8 - h + 5} />)
  }
  return (
    <g>
      <polygon className="art-left" points={poly(f.left)} />
      <polygon className="art-right" points={poly(f.right)} />
      <polygon className="art-top" points={poly(f.top)} />
      {units}
      {vents}
      <polyline className="art-edge" points={poly([f.left[2]!, f.top[0]!, f.right[2]!])} />
    </g>
  )
}

/** Chồng đĩa dữ liệu (máy DB): các hình trụ dẹt màu vàng. */
function Coins({ x, y }: { x: number; y: number }) {
  const rx = 10
  const ry = 4.5
  return (
    <g>
      {[0, 1, 2, 3].map((i) => {
        const cy = y - i * 6
        return (
          <g key={i}>
            <path className="art-coin-side" d={`M${x - rx} ${cy} v-5 a${rx} ${ry} 0 0 0 ${2 * rx} 0 v5 a${rx} ${ry} 0 0 1 ${-2 * rx} 0Z`} />
            <ellipse className="art-coin-top" cx={x} cy={cy - 5} rx={rx} ry={ry} />
          </g>
        )
      })}
    </g>
  )
}

/** Chồng khối nhỏ (máy cache). */
function Cubes({ x, y }: { x: number; y: number }) {
  const cube = (cx: number, cy: number, k: number) => {
    const f = box(cx, cy, 9, 9, 9)
    return (
      <g key={k}>
        <polygon className="art-left" points={poly(f.left)} />
        <polygon className="art-right" points={poly(f.right)} />
        <polygon className="art-top" points={poly(f.top)} />
      </g>
    )
  }
  return <g>{[cube(x, y, 0), cube(x + 10, y - 5, 1), cube(x + 5, y - 11.5, 2)]}</g>
}

export function ServerArt({ role, lit, dim, size = 120 }: { role: InvRole; lit: boolean; dim?: boolean; size?: number }) {
  const glow = `art-glow-${useId().replace(/:/g, '')}`
  return (
    <svg viewBox="10 6 120 106" width={size} height={(size * 106) / 120} className={`inv-art inv-role-${role} ${dim ? 'inv-art-dim' : ''}`} aria-hidden>
      <defs>
        <radialGradient id={glow}>
          <stop offset="0%" stopColor="var(--art)" stopOpacity={0.55} />
          <stop offset="60%" stopColor="var(--art)" stopOpacity={0.18} />
          <stop offset="100%" stopColor="var(--art)" stopOpacity={0} />
        </radialGradient>
      </defs>
      <ellipse cx={70} cy={96} rx={64} ry={16} fill={`url(#${glow})`} />
      <ellipse className="art-ring" cx={70} cy={96} rx={50} ry={11} />
      {/* xa → gần: tủ sau vẽ trước */}
      <Rack cx={92} cy={80} a={24} b={15} h={50} lit={lit} />
      <Rack cx={73} cy={89} a={24} b={15} h={56} lit={lit} />
      <Rack cx={54} cy={98} a={24} b={15} h={60} lit={lit} />
      {role === 'db' && <Coins x={104} y={100} />}
      {role === 'cache' && <Cubes x={98} y={103} />}
    </svg>
  )
}

/** Biểu tượng nhỏ cạnh tên máy, theo vai trò. */
export function RoleIcon({ role }: { role: InvRole }) {
  return (
    <svg viewBox="0 0 20 20" width={20} height={20} className={`inv-role-${role} shrink-0`} aria-hidden>
      {role === 'db' ? (
        <g className="art-icon">
          <ellipse cx={10} cy={5} rx={6.5} ry={2.6} />
          <path d="M3.5 5v10c0 1.4 2.9 2.6 6.5 2.6s6.5-1.2 6.5-2.6V5" />
          <path d="M3.5 10c0 1.4 2.9 2.6 6.5 2.6s6.5-1.2 6.5-2.6" />
        </g>
      ) : role === 'cache' ? (
        <g className="art-icon">
          <path d="M10 2.5 16.5 6v8L10 17.5 3.5 14V6Z" />
          <path d="M10 9.5 16.5 6M10 9.5 3.5 6M10 9.5v8" />
          <path d="M11.5 4.8 7 13h3.5L9 15.5" />
        </g>
      ) : (
        <g className="art-icon">
          <path d="M10 2.5 16.5 5.8 10 9.1 3.5 5.8Z" />
          <path d="M3.5 9.6 10 12.9l6.5-3.3M3.5 13.4 10 16.7l6.5-3.3" />
        </g>
      )}
    </svg>
  )
}
