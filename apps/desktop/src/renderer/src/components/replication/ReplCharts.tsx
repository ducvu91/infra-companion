import { useEffect, useId, useRef, useState } from 'react'
import { useT } from '../../i18n'

/**
 * Biểu đồ theo thời gian của trang Replication. Số liệu chỉ có trong bộ nhớ từ lúc app chạy (mỗi
 * lần đo một điểm), nên trục X là thời gian THẬT của các lần đo chứ không phải ô cố định — đo thưa
 * thì điểm thưa, không nội suy. Điểm `null` (không đo được) làm đường gãy, không nối bừa qua.
 */

export interface TimeSeries {
  id: string
  label: string
  color: string
  points: { ts: number; v: number | null }[]
}

const H = 176
const PAD = { left: 52, right: 12, top: 12, bottom: 24 }

/** Trục Y tròn số: 1 · 2 · 2,5 · 5 × 10ⁿ. */
function niceMax(v: number): number {
  if (v <= 0) return 1
  const exp = 10 ** Math.floor(Math.log10(v))
  for (const step of [1, 2, 2.5, 5, 10]) if (v <= step * exp) return step * exp
  return 10 * exp
}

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

const clock = (ts: number): string => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const clockSec = (ts: number): string => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })

export function TimeChart({
  series,
  fmt,
  threshold,
  area,
  emptyText,
  legend
}: {
  readonly series: TimeSeries[]
  readonly fmt: (v: number) => string
  /** Vạch ngưỡng (nét đứt vàng) — chỉ vẽ khi nằm gần dữ liệu, không kéo bẹp đường xuống đáy. */
  readonly threshold?: { v: number; label: string }
  /** Tô vùng dưới đường (chỉ hợp với biểu đồ một chuỗi). */
  readonly area?: boolean
  readonly emptyText: string
  /** Chú giải dưới biểu đồ kèm số mới nhất — nền sáng có màu dưới 3:1 nên phải có chữ đi kèm. */
  readonly legend?: boolean
}) {
  const t = useT()
  const gid = `rp${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const [wrapRef, W] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)

  const allTs = [...new Set(series.flatMap((s) => s.points.map((p) => p.ts)))].sort((a, b) => a - b)
  const known = series.flatMap((s) => s.points.map((p) => p.v).filter((v): v is number => v !== null))
  const enough = allTs.length >= 2 && known.length > 0
  const t0 = allTs[0] ?? 0
  const t1 = allTs[allTs.length - 1] ?? 1
  const plotW = Math.max(1, W - PAD.left - PAD.right)
  const plotH = H - PAD.top - PAD.bottom
  const dataMax = Math.max(0, ...known)
  const thrOnAxis = threshold !== undefined && threshold.v <= Math.max(dataMax, 1) * 2.5
  const yMax = niceMax(Math.max(dataMax * 1.15, thrOnAxis ? threshold!.v * 1.1 : 0, 1))
  const x = (ts: number): number => PAD.left + (t1 === t0 ? plotW / 2 : ((ts - t0) / (t1 - t0)) * plotW)
  const y = (v: number): number => PAD.top + plotH - (v / yMax) * plotH
  const ticks = [0, yMax / 2, yMax]
  const hoverTs = hover !== null ? allTs[hover] : undefined

  const latest = (s: TimeSeries): number | null => {
    for (let i = s.points.length - 1; i >= 0; i--) if (s.points[i]!.v !== null) return s.points[i]!.v
    return null
  }

  return (
    <div>
      <div ref={wrapRef} className="relative w-full select-none" onMouseLeave={() => setHover(null)}>
        {W > 0 && !enough && (
          <div className="text-subtle flex items-center justify-center text-center text-xs" style={{ height: H }}>
            {emptyText}
          </div>
        )}
        {W > 0 && enough && (
          <svg width={W} height={H} className="block" role="img">
            {area && (
              <defs>
                <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" style={{ stopColor: series[0]?.color, stopOpacity: 0.3 }} />
                  <stop offset="1" style={{ stopColor: series[0]?.color, stopOpacity: 0 }} />
                </linearGradient>
              </defs>
            )}
            {ticks.map((v) => (
              <g key={v}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} style={{ stroke: 'var(--c-edge)' }} strokeDasharray={v === 0 ? undefined : '3 4'} />
                <text x={PAD.left - 8} y={y(v) + 3.5} textAnchor="end" className="um-axis">
                  {fmt(v)}
                </text>
              </g>
            ))}
            {[t0, (t0 + t1) / 2, t1].map((ts, i) => (
              <text key={i} x={Math.min(Math.max(x(ts), PAD.left + 22), W - PAD.right - 22)} y={H - 6} textAnchor="middle" className="um-axis">
                {clock(ts)}
              </text>
            ))}
            {thrOnAxis && threshold && (
              <g>
                <line x1={PAD.left} x2={W - PAD.right} y1={y(threshold.v)} y2={y(threshold.v)} style={{ stroke: 'var(--c-warning)' }} strokeDasharray="5 4" strokeWidth={1.2} />
                <text x={W - PAD.right - 2} y={y(threshold.v) - 5} textAnchor="end" className="um-axis">
                  {threshold.label}
                </text>
              </g>
            )}
            {series.map((s) => {
              const segs: { ts: number; v: number }[][] = [[]]
              for (const p of s.points) {
                if (p.v === null) {
                  if (segs[segs.length - 1]!.length) segs.push([])
                } else segs[segs.length - 1]!.push({ ts: p.ts, v: p.v })
              }
              return segs
                .filter((seg) => seg.length > 0)
                .map((seg, k) => {
                  const line = seg.map((p, j) => `${j === 0 ? 'M' : 'L'}${x(p.ts).toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ')
                  const base = y(0)
                  return (
                    <g key={`${s.id}-${k}`}>
                      {area && seg.length > 1 && <path d={`${line} L${x(seg[seg.length - 1]!.ts).toFixed(1)} ${base} L${x(seg[0]!.ts).toFixed(1)} ${base} Z`} style={{ fill: `url(#${gid})` }} />}
                      {seg.length === 1 ? (
                        <circle cx={x(seg[0]!.ts)} cy={y(seg[0]!.v)} r={3} style={{ fill: s.color }} />
                      ) : (
                        <path d={line} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" style={{ stroke: s.color }} className="um-line" />
                      )}
                    </g>
                  )
                })
            })}
            {hoverTs !== undefined && (
              <g pointerEvents="none">
                <line x1={x(hoverTs)} x2={x(hoverTs)} y1={PAD.top} y2={PAD.top + plotH} style={{ stroke: 'var(--c-muted)' }} strokeDasharray="2 3" />
                {series.map((s) => {
                  const p = s.points.find((q) => q.ts === hoverTs)
                  return p && p.v !== null ? <circle key={s.id} cx={x(hoverTs)} cy={y(p.v)} r={4.5} strokeWidth={2} style={{ fill: s.color, stroke: 'var(--c-panel)' }} /> : null
                })}
              </g>
            )}
            <rect
              x={PAD.left - 6}
              y={0}
              width={plotW + 12}
              height={H}
              fill="transparent"
              onMouseMove={(e) => {
                const box = e.currentTarget.getBoundingClientRect()
                const ts = t0 + ((e.clientX - box.left - 6) / plotW) * (t1 - t0)
                let best = 0
                for (let i = 1; i < allTs.length; i++) if (Math.abs(allTs[i]! - ts) < Math.abs(allTs[best]! - ts)) best = i
                setHover(best)
              }}
            />
          </svg>
        )}
        {hoverTs !== undefined && enough && (
          <div className="um-tip pointer-events-none absolute z-10 rounded-md px-2.5 py-1.5 text-[11px] leading-relaxed whitespace-nowrap" style={{ top: 4, ...(x(hoverTs) > W * 0.6 ? { right: W - x(hoverTs) + 12 } : { left: x(hoverTs) + 12 }) }}>
            <div className="text-muted">{clockSec(hoverTs)}</div>
            {series.map((s) => {
              const p = s.points.find((q) => q.ts === hoverTs)
              if (!p) return null
              return (
                <div key={s.id} className="text-content flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: s.color }} />
                  {series.length > 1 && <span className="text-muted">{s.label}</span>}
                  <b className="ml-auto pl-2 tabular-nums">{p.v === null ? t('rp.chart.noValue') : fmt(p.v)}</b>
                </div>
              )
            })}
          </div>
        )}
      </div>
      {legend && series.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {series.map((s) => {
            const v = latest(s)
            return (
              <span key={s.id} className="text-muted inline-flex items-center gap-1.5 text-[11px]">
                <span className="h-0.5 w-3.5 rounded-full" style={{ background: s.color }} />
                {s.label}
                <span className="text-content tabular-nums">{v === null ? '—' : fmt(v)}</span>
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
