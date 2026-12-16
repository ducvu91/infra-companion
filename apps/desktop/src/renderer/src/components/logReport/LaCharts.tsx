import { useEffect, useRef, useState } from 'react'
import { logKeyLabel } from '@infra/shared'
import { fmtN } from './laFormat'

/**
 * Biểu đồ của trang Phân tích log. Trục X là các ô thời gian ĐẦY ĐỦ của khoảng đã chọn (ô không có
 * request vẫn có mặt với giá trị 0) theo giờ của server — khớp với giờ trong file log.
 */

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

/** Trục Y tròn số: 1 · 2 · 2,5 · 5 × 10ⁿ. */
function niceMax(v: number): number {
  if (v <= 0) return 1
  const exp = 10 ** Math.floor(Math.log10(v))
  for (const step of [1, 2, 2.5, 5, 10]) if (v <= step * exp) return step * exp
  return 10 * exp
}

const fmtAxis = (v: number): string => (v >= 10_000 ? `${Math.round(v / 1000)}k` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v)))

export interface StackSeries {
  id: string
  label: string
  color: string
  values: number[]
}

export interface ChartMark {
  index: number
  label: string
  color: string
}

const PAD = { left: 44, right: 10, top: 18, bottom: 22 }

/**
 * Cột chồng theo ô thời gian. Thứ tự `series` = thứ tự từ đáy lên. Một trục Y duy nhất.
 * `marks` vẽ tam giác + nhãn trên cột có bất thường (ô vọt, ô nhiều 5xx).
 */
export function StackedBars({ keys, series, marks = [], height = 200 }: { readonly keys: string[]; readonly series: StackSeries[]; readonly marks?: ChartMark[]; readonly height?: number }) {
  const [wrapRef, W] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const n = keys.length
  const totals = keys.map((_, i) => series.reduce((s, se) => s + (se.values[i] ?? 0), 0))
  const yMax = niceMax(Math.max(1, ...totals) * 1.08)
  const plotW = Math.max(1, W - PAD.left - PAD.right)
  const plotH = height - PAD.top - PAD.bottom
  const slot = plotW / Math.max(1, n)
  // Khe 2px giữa các cột khi đủ chỗ; quá dày thì cột liền (vẫn đọc được hình dạng)
  const gap = slot >= 6 ? 2 : slot >= 3 ? 1 : 0
  const barW = Math.max(1, slot - gap)
  const y = (v: number): number => PAD.top + plotH - (v / yMax) * plotH
  const sameDay = n > 0 && keys[0]!.slice(0, 8) === keys[n - 1]!.slice(0, 8)
  const tickIdx = n <= 1 ? [0] : [0, Math.round((n - 1) / 4), Math.round((n - 1) / 2), Math.round(((n - 1) * 3) / 4), n - 1]
  const xMid = (i: number): number => PAD.left + i * slot + slot / 2

  return (
    <div>
      <div ref={wrapRef} className="relative w-full select-none" onMouseLeave={() => setHover(null)}>
        {W > 0 && (
          <svg width={W} height={height} className="block" role="img">
            {[0, yMax / 2, yMax].map((v) => (
              <g key={v}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} style={{ stroke: 'var(--c-edge)' }} strokeDasharray={v === 0 ? undefined : '3 4'} />
                <text x={PAD.left - 8} y={y(v) + 3.5} textAnchor="end" className="um-axis">
                  {fmtAxis(v)}
                </text>
              </g>
            ))}
            {keys.map((k, i) => {
              let acc = 0
              const x = PAD.left + i * slot + gap / 2
              return (
                <g key={k} opacity={hover === null || hover === i ? 1 : 0.55}>
                  {series.map((se, si) => {
                    const v = se.values[i] ?? 0
                    if (v <= 0) return null
                    const y0 = y(acc)
                    acc += v
                    const y1 = y(acc)
                    // Đoạn trên cùng bo góc trên; các đoạn khác vuông, cách nhau 1px bằng màu nền
                    const isTop = series.slice(si + 1).every((s2) => (s2.values[i] ?? 0) <= 0)
                    const h = Math.max(0.5, y0 - y1 - (isTop ? 0 : 1))
                    return <rect key={se.id} x={x} y={y1} width={barW} height={h} rx={isTop && barW >= 4 ? 2 : 0} style={{ fill: se.color }} />
                  })}
                </g>
              )
            })}
            {marks.map((m) => {
              const cx = xMid(m.index)
              const top = y(totals[m.index] ?? 0) - 4
              const left = cx > W * 0.7
              return (
                <g key={`${m.index}-${m.label}`} pointerEvents="none">
                  <path d={`M${cx - 5} ${top - 7} L${cx + 5} ${top - 7} L${cx} ${top} Z`} style={{ fill: m.color }} />
                  <text x={left ? cx - 8 : cx + 8} y={Math.max(10, top - 2)} textAnchor={left ? 'end' : 'start'} className="la-mark" style={{ fill: m.color }}>
                    {m.label}
                  </text>
                </g>
              )
            })}
            {[...new Set(tickIdx)].map((i) => (
              <text key={i} x={Math.min(Math.max(xMid(i), PAD.left + 26), W - PAD.right - 26)} y={height - 5} textAnchor="middle" className="um-axis">
                {keys[i] ? logKeyLabel(keys[i]!, !sameDay) : ''}
              </text>
            ))}
            <rect
              x={PAD.left}
              y={0}
              width={plotW}
              height={height}
              fill="transparent"
              onMouseMove={(e) => {
                const box = e.currentTarget.getBoundingClientRect()
                setHover(Math.min(n - 1, Math.max(0, Math.floor((e.clientX - box.left) / slot))))
              }}
            />
          </svg>
        )}
        {hover !== null && keys[hover] && (
          <div className="um-tip pointer-events-none absolute z-10 rounded-md px-2.5 py-1.5 text-[11px] leading-relaxed whitespace-nowrap" style={{ top: 2, ...(xMid(hover) > W * 0.6 ? { right: W - xMid(hover) + 10 } : { left: xMid(hover) + 10 }) }}>
            <div className="text-muted">{logKeyLabel(keys[hover]!)}</div>
            {[...series].reverse().map((se) => (
              <div key={se.id} className="text-content flex items-center gap-1.5">
                <span className="size-2 rounded-sm" style={{ background: se.color }} />
                <span className="text-muted">{se.label}</span>
                <b className="ml-auto pl-3 tabular-nums">{fmtN(se.values[hover] ?? 0)}</b>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
        {series.map((se) => (
          <span key={se.id} className="text-muted inline-flex items-center gap-1.5 text-[11px]">
            <span className="size-2.5 rounded-sm" style={{ background: se.color }} />
            {se.label}
            <span className="text-content tabular-nums">{fmtN(se.values.reduce((a, b) => a + b, 0))}</span>
          </span>
        ))}
      </div>
    </div>
  )
}

export interface DonutPart {
  id: string
  label: string
  color: string
  value: number
}

/** Vòng phân bổ + chú giải có số và %, để không phải đoán theo màu. */
export function Donut({ parts, centerValue, centerLabel, size = 148 }: { readonly parts: DonutPart[]; readonly centerValue: string; readonly centerLabel: string; readonly size?: number }) {
  const total = parts.reduce((s, p) => s + p.value, 0)
  const r = size / 2 - 10
  const c = 2 * Math.PI * r
  let offset = 0
  return (
    <div className="flex flex-wrap items-center gap-4">
      <svg width={size} height={size} className="shrink-0" role="img">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={14} style={{ stroke: 'var(--c-edge)' }} />
        {total > 0 &&
          parts.map((p) => {
            const len = (p.value / total) * c
            // Khe 2px giữa các cung (chỉ khi cung đủ dài để còn thấy)
            const dash = Math.max(0, len - (len > 4 ? 2 : 0))
            const el = <circle key={p.id} cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={14} strokeDasharray={`${dash} ${c - dash}`} strokeDashoffset={-offset} transform={`rotate(-90 ${size / 2} ${size / 2})`} style={{ stroke: p.color }} />
            offset += len
            return p.value > 0 ? el : null
          })}
        <text x="50%" y="47%" textAnchor="middle" className="la-donut-v">
          {centerValue}
        </text>
        <text x="50%" y="61%" textAnchor="middle" className="um-axis">
          {centerLabel}
        </text>
      </svg>
      <div className="grid min-w-[9rem] flex-1 gap-1.5">
        {parts.map((p) => (
          <div key={p.id} className="flex items-center gap-2 text-xs">
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: p.color }} />
            <span className="text-content">{p.label}</span>
            <span className="text-subtle ml-auto tabular-nums">{fmtN(p.value)}</span>
            <span className="text-content w-14 text-right font-medium tabular-nums">{total > 0 ? `${((p.value / total) * 100).toFixed(2)}%` : '—'}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Thanh ngang tỉ lệ (cho bảng top): bề rộng theo `value / max`. */
export function ShareBar({ value, max, color = 'var(--c-accent)' }: { readonly value: number; readonly max: number; readonly color?: string }) {
  const w = max > 0 ? Math.max(2, (value / max) * 100) : 0
  return (
    <span className="bg-input block h-1.5 w-full overflow-hidden rounded-full">
      <span className="block h-full rounded-full" style={{ width: `${w}%`, background: color }} />
    </span>
  )
}
