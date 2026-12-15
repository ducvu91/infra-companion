import { useState } from 'react'
import { useWidth } from '../services/ServiceCharts'

/** Một phần của vòng "theo user". `value` là số đem chia tỉ lệ, `text` là số in ở chú thích. */
export interface DonutPart {
  key: string
  label: string
  value: number
  text: string
  color: string
}

/**
 * Vòng chia theo user: các cung cách nhau 2px nền (dataviz: khoảng hở giữa các phần), số ở giữa là
 * số của cả máy. Màu theo user chứ không theo thứ hạng — cùng một user cùng một màu ở cả hai vòng.
 */
export function UserDonut({ parts, center, sub, size = 104 }: { parts: DonutPart[]; center: string; sub: string; size?: number }) {
  const stroke = 13
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const total = parts.reduce((n, p) => n + Math.max(0, p.value), 0)
  const gap = parts.filter((p) => p.value > 0).length > 1 ? 2 : 0
  let offset = 0
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0" role="img" aria-label={`${center} ${sub}`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--c-input)" strokeWidth={stroke} />
      {total > 0 &&
        parts.map((p) => {
          const len = (Math.max(0, p.value) / total) * c
          const seg = (
            <circle
              key={p.key}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={p.color}
              strokeWidth={stroke}
              strokeDasharray={`${Math.max(0, len - gap)} ${c}`}
              strokeDashoffset={-offset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            >
              <title>{`${p.label} · ${p.text}`}</title>
            </circle>
          )
          offset += len
          return seg
        })}
      <text x={size / 2} y={size / 2 + 2} textAnchor="middle" className="fill-[var(--c-content)] text-[19px] font-semibold tabular-nums">
        {center}
      </text>
      <text x={size / 2} y={size / 2 + 17} textAnchor="middle" className="fill-[var(--c-subtle)] text-[9px]">
        {sub}
      </text>
    </svg>
  )
}

/** Đường nhỏ trong ô CPU: không trục, chỉ hình dáng của vài phút gần đây. Thang 0–100. */
export function MiniSpark({ values, color = 'var(--pu-1)' }: { values: number[]; color?: string }) {
  const [ref, w] = useWidth<HTMLDivElement>()
  const h = 30
  const vals = values.slice(-40)
  const pts = vals.map((v, i) => [vals.length === 1 ? w : (i / (vals.length - 1)) * w, h - 2 - (Math.min(100, Math.max(0, v)) / 100) * (h - 4)] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('')
  return (
    <div ref={ref} className="min-w-0 flex-1">
      {w > 0 && vals.length > 1 && (
        <svg width={w} height={h} aria-hidden>
          <path d={`${line}L${w},${h}L0,${h}Z`} fill={color} opacity={0.14} />
          <path d={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      )}
    </div>
  )
}

export interface TrendPoint {
  ts: number
  cpu: number | null
  mem: number | null
}

function hhmm(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * CPU và RAM của cả máy qua các lượt quét kể từ lúc mở trang (tối đa 1 giờ). Một trục 0–100%, hai
 * đường 2px, chú thích bên dưới; rê chuột: vạch dọc + số của lượt quét gần nhất.
 */
export function HostTrend({ points, labels }: { points: TrendPoint[]; labels: { cpu: string; mem: string; empty: string } }) {
  const [ref, w] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<TrendPoint | null>(null)
  const h = 110
  const left = 30
  const top = 6
  const bottom = 18
  const plotW = Math.max(0, w - left - 4)
  const plotH = h - top - bottom
  const t0 = points[0]?.ts ?? 0
  const t1 = points[points.length - 1]?.ts ?? 0
  const span = Math.max(1, t1 - t0)
  const x = (ts: number): number => left + ((ts - t0) / span) * plotW
  const y = (v: number): number => top + plotH - (Math.min(100, Math.max(0, v)) / 100) * plotH
  const path = (key: 'cpu' | 'mem'): string => {
    let d = ''
    let pen = false
    for (const p of points) {
      const v = p[key]
      if (v === null) {
        pen = false
        continue
      }
      d += `${pen ? 'L' : 'M'}${x(p.ts).toFixed(1)},${y(v).toFixed(1)}`
      pen = true
    }
    return d
  }
  const enough = points.length > 1 && w > 0
  return (
    <div ref={ref}>
      {enough ? (
        <svg
          width={w}
          height={h}
          role="img"
          aria-label={`${labels.cpu} / ${labels.mem}`}
          onMouseMove={(e) => {
            const bx = e.currentTarget.getBoundingClientRect().left
            const ts = t0 + ((e.clientX - bx - left) / Math.max(1, plotW)) * span
            let best = points[0]!
            for (const p of points) if (Math.abs(p.ts - ts) < Math.abs(best.ts - ts)) best = p
            setHover(best)
          }}
          onMouseLeave={() => setHover(null)}
        >
          {[0, 50, 100].map((v) => (
            <g key={v}>
              <line x1={left} x2={left + plotW} y1={y(v)} y2={y(v)} stroke="var(--c-edge)" strokeDasharray={v === 0 ? undefined : '2 3'} />
              <text x={left - 4} y={y(v) + 3} textAnchor="end" className="fill-[var(--c-subtle)] text-[9px] tabular-nums">
                {v}%
              </text>
            </g>
          ))}
          <text x={left} y={h - 4} className="fill-[var(--c-subtle)] text-[9px] tabular-nums">
            {hhmm(t0)}
          </text>
          <text x={left + plotW} y={h - 4} textAnchor="end" className="fill-[var(--c-subtle)] text-[9px] tabular-nums">
            {hhmm(t1)}
          </text>
          <path d={path('mem')} fill="none" stroke="var(--pu-5)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <path d={path('cpu')} fill="none" stroke="var(--pu-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {hover && (
            <g pointerEvents="none">
              <line x1={x(hover.ts)} x2={x(hover.ts)} y1={top} y2={top + plotH} stroke="var(--c-muted)" strokeDasharray="2 2" />
              {hover.cpu !== null && <circle cx={x(hover.ts)} cy={y(hover.cpu)} r={3.5} fill="var(--pu-1)" stroke="var(--c-panel)" strokeWidth={2} />}
              {hover.mem !== null && <circle cx={x(hover.ts)} cy={y(hover.mem)} r={3.5} fill="var(--pu-5)" stroke="var(--c-panel)" strokeWidth={2} />}
            </g>
          )}
        </svg>
      ) : (
        <p className="text-subtle flex h-[110px] items-center justify-center text-center text-[11px]">{labels.empty}</p>
      )}
      <div className="text-subtle mt-1 flex items-center justify-center gap-4 text-[10px]">
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-0.5 w-3 rounded" style={{ background: 'var(--pu-1)' }} />
          {labels.cpu}
          {hover?.cpu != null && <span className="text-content tabular-nums">{hover.cpu.toFixed(1)}%</span>}
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-0.5 w-3 rounded" style={{ background: 'var(--pu-5)' }} />
          {labels.mem}
          {hover?.mem != null && <span className="text-content tabular-nums">{hover.mem.toFixed(1)}%</span>}
        </span>
        {hover && <span className="tabular-nums">{hhmm(hover.ts)}</span>}
      </div>
    </div>
  )
}
