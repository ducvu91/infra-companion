import { useId, type CSSProperties, type ReactNode } from 'react'

/**
 * Hình và icon của trang Docker. Vẽ bằng SVG (đổi màu theo theme, không nặng bundle), dùng chung các
 * class `inv-art` / `art-*` của trang Inventory nên mặt hộp sáng–tối giống hệt hình máy chủ ở đó.
 * Cố ý KHÔNG vẽ con cá voi của Docker: đó là logo thương hiệu, còn chồng container trên một bệ là
 * hình chung của ngành.
 */

type Pt = readonly [number, number]
const poly = (p: readonly Pt[]): string => p.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')

/** Chiếu isometric 2:1 quanh gốc (ox, oy): trục x đi xuống–phải, trục y đi xuống–trái, z đi lên. */
function iso(ox: number, oy: number) {
  return (x: number, y: number, z: number): Pt => [ox + (x - y), oy + (x + y) / 2 - z]
}

interface Block {
  x: number
  y: number
  z: number
  w: number
  d: number
  h: number
  ribs?: boolean
}

function IsoBlock({ P, b }: { P: ReturnType<typeof iso>; b: Block }) {
  const { x, y, z, w, d, h } = b
  const front = P(x + w, y + d, z)
  const left: Pt[] = [front, P(x, y + d, z), P(x, y + d, z + h), P(x + w, y + d, z + h)]
  const right: Pt[] = [front, P(x + w, y, z), P(x + w, y, z + h), P(x + w, y + d, z + h)]
  const top: Pt[] = [P(x + w, y + d, z + h), P(x, y + d, z + h), P(x, y, z + h), P(x + w, y, z + h)]
  const ribs: ReactNode[] = []
  if (b.ribs) {
    for (let k = 1; k < 6; k++) {
      const [x1, y1] = P(x + (w * k) / 6, y + d, z + 1.5)
      const [x2, y2] = P(x + (w * k) / 6, y + d, z + h - 1.5)
      ribs.push(<line key={k} className="art-unit" x1={x1} y1={y1} x2={x2} y2={y2} />)
    }
  }
  return (
    <g>
      <polygon className="art-left" points={poly(left)} />
      <polygon className="art-right" points={poly(right)} />
      <polygon className="art-top" points={poly(top)} />
      {ribs}
      <polyline className="art-edge" points={poly([left[2]!, top[0]!, right[2]!])} />
    </g>
  )
}

// Bệ + chồng container: tầng dưới 5, tầng giữa 3, trên cùng 1. Thứ tự vẽ: thấp trước, xa trước.
const CW = 30
const CD = 12
const CH = 12
const BLOCKS: Block[] = [
  { x: -38, y: -38, z: -8, w: 76, d: 76, h: 8 },
  ...[
    { x: -34, y: -32, z: 0 },
    { x: 0, y: -32, z: 0 },
    { x: -34, y: -18, z: 0 },
    { x: 0, y: -18, z: 0 },
    { x: -34, y: -4, z: 0 },
    { x: -34, y: -25, z: CH },
    { x: 0, y: -25, z: CH },
    { x: -34, y: -11, z: CH },
    { x: -34, y: -18, z: 2 * CH }
  ]
    .sort((a, b) => a.z - b.z || a.x + a.y - (b.x + b.y))
    .map((p) => ({ ...p, w: CW, d: CD, h: CH, ribs: true }))
]

/**
 * Bệ Docker ở giữa sơ đồ: chồng container trên một bệ sáng. `lit` = có container đang chạy (vầng sáng
 * đậm hơn); `tone` = màu chủ đạo (mặc định cyan).
 */
export function DockerHub({ size = 180, lit = true, tone = 'var(--tone-cyan)' }: { size?: number; lit?: boolean; tone?: string }) {
  const glow = `dk-glow-${useId().replace(/:/g, '')}`
  const P = iso(100, 80)
  return (
    <svg viewBox="0 0 200 140" width={size} height={(size * 140) / 200} className="inv-art" style={{ '--art': tone } as CSSProperties} aria-hidden>
      <defs>
        <radialGradient id={glow}>
          <stop offset="0%" stopColor="var(--art)" stopOpacity={lit ? 0.6 : 0.25} />
          <stop offset="60%" stopColor="var(--art)" stopOpacity={lit ? 0.2 : 0.08} />
          <stop offset="100%" stopColor="var(--art)" stopOpacity={0} />
        </radialGradient>
      </defs>
      <ellipse cx={100} cy={122} rx={96} ry={22} fill={`url(#${glow})`} />
      <ellipse className="art-ring" cx={100} cy={122} rx={84} ry={16} />
      <ellipse className="art-ring" cx={100} cy={122} rx={66} ry={11} opacity={0.6} />
      {BLOCKS.map((b, i) => (
        <IsoBlock key={i} P={P} b={b} />
      ))}
    </svg>
  )
}

export type DIconName =
  | 'cube'
  | 'stack'
  | 'play'
  | 'pause'
  | 'stop'
  | 'alert'
  | 'cpu'
  | 'mem'
  | 'refresh'
  | 'broom'
  | 'plus'
  | 'image'
  | 'volume'
  | 'network'
  | 'disk'
  | 'list'
  | 'table'
  | 'topology'
  | 'log'
  | 'terminal'
  | 'open'
  | 'more'
  | 'folder'
  | 'file'
  | 'clock'
  | 'heart'
  | 'globe'
  | 'copy'
  | 'chevron'
  | 'status'
  | 'hash'
  | 'arrow'
  | 'fleet'
  | 'search'
  | 'shield'
  | 'gauge'
  | 'chart'
  | 'check'
  | 'wrench'

/** Icon nét 24×24 theo màu chữ. `play`, `stop`, `more` tô đặc. */
export function DIcon({ name, size = 16, className }: { name: DIconName; size?: number; className?: string }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={`shrink-0 ${className ?? ''}`} aria-hidden>
      <g {...p}>
        {name === 'cube' && <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9ZM12 12l8-4.5M12 12 4 7.5M12 12v9" />}
        {name === 'stack' && <path d="m12 3 9 4.5-9 4.5-9-4.5ZM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5" />}
        {name === 'play' && <path d="M8 5.5v13l10.5-6.5Z" fill="currentColor" />}
        {name === 'pause' && <path d="M8.5 5.5v13M15.5 5.5v13" strokeWidth={2.6} />}
        {name === 'stop' && <rect x={6.5} y={6.5} width={11} height={11} rx={1.5} fill="currentColor" />}
        {name === 'alert' && <path d="M12 3.5 21.5 20h-19ZM12 10v4.5M12 17.2h.01" />}
        {name === 'cpu' && (
          <>
            <rect x={6} y={6} width={12} height={12} rx={1.5} />
            <rect x={9.5} y={9.5} width={5} height={5} />
            <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
          </>
        )}
        {name === 'mem' && (
          <>
            <rect x={3} y={7} width={18} height={9} rx={1} />
            <path d="M7 10v3M11 10v3M15 10v3M5 16v2M19 16v2M9 16v2M13 16v2" />
          </>
        )}
        {name === 'refresh' && <path d="M20 11.5A8 8 0 1 1 17.7 6M20 4v5h-5" />}
        {name === 'broom' && <path d="M17 3 11 9M8.2 10.2l5.6 5.6M8.2 10.2 4 14.4c-.8 2.4-.8 4.4-1 6.6 2.2-.2 4.2-.2 6.6-1l4.2-4.2M6 16.5l1.5 1.5" />}
        {name === 'plus' && <path d="M12 5v14M5 12h14" />}
        {name === 'image' && (
          <>
            <rect x={3} y={5} width={18} height={14} rx={2} />
            <path d="m3 16 5-5 4 4 3-3 6 6" />
            <circle cx={15.5} cy={9.5} r={1.4} />
          </>
        )}
        {name === 'volume' && (
          <>
            <ellipse cx={12} cy={6} rx={7} ry={2.6} />
            <path d="M5 6v12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6V6M5 12c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6" />
          </>
        )}
        {name === 'network' && (
          <>
            <circle cx={12} cy={5} r={2.2} />
            <circle cx={5} cy={19} r={2.2} />
            <circle cx={19} cy={19} r={2.2} />
            <path d="M12 7.2v4.3M12 11.5 6.5 17.2M12 11.5l5.5 5.7" />
          </>
        )}
        {name === 'disk' && <path d="M12 3a9 9 0 1 0 9 9h-9ZM15 3.5A9 9 0 0 1 20.5 9H15Z" />}
        {name === 'list' && <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />}
        {name === 'table' && (
          <>
            <rect x={3} y={4} width={18} height={16} rx={2} />
            <path d="M3 9h18M3 14.5h18M9 9v11" />
          </>
        )}
        {name === 'topology' && (
          <>
            <circle cx={12} cy={12} r={2.6} />
            <circle cx={5} cy={5} r={2} />
            <circle cx={19} cy={5} r={2} />
            <circle cx={5} cy={19} r={2} />
            <circle cx={19} cy={19} r={2} />
            <path d="m6.5 6.5 3.6 3.6M17.5 6.5l-3.6 3.6M6.5 17.5l3.6-3.6M17.5 17.5l-3.6-3.6" />
          </>
        )}
        {name === 'log' && <path d="M6 3h9l4 4v14H6ZM14 3v5h5M9 12h7M9 16h7" />}
        {name === 'terminal' && (
          <>
            <rect x={3} y={4} width={18} height={16} rx={2} />
            <path d="m7 9 3 3-3 3M12.5 15H17" />
          </>
        )}
        {name === 'open' && <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />}
        {name === 'more' && (
          <>
            <circle cx={5.5} cy={12} r={1.6} fill="currentColor" stroke="none" />
            <circle cx={12} cy={12} r={1.6} fill="currentColor" stroke="none" />
            <circle cx={18.5} cy={12} r={1.6} fill="currentColor" stroke="none" />
          </>
        )}
        {name === 'folder' && <path d="M3 7.5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />}
        {name === 'file' && <path d="M6 3h9l4 4v14H6ZM14 3v5h5" />}
        {name === 'clock' && (
          <>
            <circle cx={12} cy={12} r={8.5} />
            <path d="M12 7.5V12l3 2" />
          </>
        )}
        {name === 'heart' && <path d="M12 19.5s-7-4.3-7-9.7a3.9 3.9 0 0 1 7-2.4 3.9 3.9 0 0 1 7 2.4c0 5.4-7 9.7-7 9.7Z" />}
        {name === 'globe' && (
          <>
            <circle cx={12} cy={12} r={8.5} />
            <path d="M3.5 12h17M12 3.5c2.4 2.4 3.4 5.2 3.4 8.5s-1 6.1-3.4 8.5M12 3.5C9.6 5.9 8.6 8.7 8.6 12s1 6.1 3.4 8.5" />
          </>
        )}
        {name === 'copy' && (
          <>
            <rect x={8.5} y={8.5} width={11.5} height={11.5} rx={2} />
            <path d="M15.5 8.5V5.5a1.5 1.5 0 0 0-1.5-1.5H5.5A1.5 1.5 0 0 0 4 5.5V14a1.5 1.5 0 0 0 1.5 1.5h3" />
          </>
        )}
        {name === 'chevron' && <path d="m9 6 6 6-6 6" />}
        {name === 'status' && (
          <>
            <circle cx={12} cy={12} r={8.5} />
            <path d="m8.5 12 2.5 2.5 4.5-5" />
          </>
        )}
        {name === 'hash' && <path d="M5 9h14M5 15h14M10.5 4 8.5 20M15.5 4l-2 16" />}
        {name === 'arrow' && <path d="M5 12h14M13 6l6 6-6 6" />}
        {name === 'search' && (
          <>
            <circle cx={11} cy={11} r={6.5} />
            <path d="m16 16 4.5 4.5" />
          </>
        )}
        {name === 'fleet' && (
          <>
            <rect x={3} y={4} width={7.5} height={7} rx={1.2} />
            <rect x={13.5} y={4} width={7.5} height={7} rx={1.2} />
            <rect x={3} y={13} width={7.5} height={7} rx={1.2} />
            <rect x={13.5} y={13} width={7.5} height={7} rx={1.2} />
          </>
        )}
        {name === 'shield' && <path d="M12 3 19.5 6v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6ZM8.8 12.2l2.3 2.3 4.2-4.4" />}
        {name === 'gauge' && <path d="M4.2 17.5a8.5 8.5 0 1 1 15.6 0M12 13.5l4-4.5M12 13.5h.01" />}
        {name === 'chart' && <path d="M4 20h16M7 16.5v-5M11 16.5V7M15 16.5v-7M19 16.5v-3" />}
        {name === 'check' && <path d="m5.5 12.5 4.2 4.2 8.8-9.2" strokeWidth={2.4} />}
        {name === 'wrench' && <path d="M14.7 6.3a4 4 0 0 0-5.4 5.1L4 16.7 7.3 20l5.3-5.3a4 4 0 0 0 5.1-5.4l-2.6 2.6-2.4-.6-.6-2.4Z" />}
      </g>
    </svg>
  )
}
