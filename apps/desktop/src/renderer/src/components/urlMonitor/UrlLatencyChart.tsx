import { useEffect, useId, useRef, useState } from 'react'
import type { HttpCheckDetailDto } from '@infra/shared'
import { useT } from '../../i18n'
import { fmtMs, fmtStamp } from './umFormat'

const H = 188
const PAD = { left: 48, right: 10, top: 12, bottom: 24 }
/** Dải đỏ ở đáy cho ô có lần lỗi: lỗi không có độ trễ nên không vẽ được trên đường. */
const FAIL_BAND = 5

/** Trục Y tròn số: 1 · 2 · 2,5 · 5 × 10ⁿ. */
function niceMax(v: number): number {
  if (v <= 0) return 100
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

/**
 * Thời gian phản hồi theo ô (trung bình các lần ok trong ô), một chuỗi số nên không cần chú giải.
 * Ô có lần lỗi tô dải đỏ ở đáy; ngưỡng chậm là nét đứt vàng. Rê chuột: đường dọc + hộp số của ô.
 * SVG vẽ đúng số pixel của khung (đo bằng ResizeObserver) để chữ trên trục không bị kéo giãn.
 */
export function UrlLatencyChart({
  detail,
  slowMs,
  locale,
  withDate
}: {
  readonly detail: HttpCheckDetailDto
  readonly slowMs: number
  readonly locale: string
  readonly withDate: boolean
}) {
  const t = useT()
  const gid = `um${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const [wrapRef, W] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)

  const buckets = detail.buckets
  const n = buckets.length
  const plotW = Math.max(1, W - PAD.left - PAD.right)
  const plotH = H - PAD.top - PAD.bottom
  const bw = plotW / Math.max(1, n)
  const dataMax = Math.max(0, ...buckets.map((b) => b.avgMs ?? 0))
  // Ngưỡng chậm chỉ kéo trục lên khi nó gần dữ liệu — ngưỡng 5 s mà đường chạy quanh 200 ms thì
  // đường sẽ bẹp dí dưới đáy. Ngưỡng nằm ngoài trục vẫn ghi ở đầu biểu đồ.
  const slowOnAxis = slowMs > 0 && slowMs <= Math.max(dataMax, 1) * 2.5
  const yMax = niceMax(Math.max(dataMax * 1.12, slowOnAxis ? slowMs * 1.1 : 0, 10))
  const x = (i: number): number => PAD.left + i * bw + bw / 2
  const y = (ms: number): number => PAD.top + plotH - (ms / yMax) * plotH

  const segments: { i: number; v: number }[][] = []
  buckets.forEach((b, i) => {
    if (b.avgMs === null) {
      if (segments.length && segments[segments.length - 1]!.length) segments.push([])
      return
    }
    if (!segments.length) segments.push([])
    segments[segments.length - 1]!.push({ i, v: b.avgMs })
  })

  const ticks = [0, yMax / 2, yMax]
  const xLabels = [0, Math.floor(n / 2), n - 1].filter((v, i, a) => n > 0 && a.indexOf(v) === i)
  const hb = hover !== null ? buckets[hover] : undefined

  return (
    <div ref={wrapRef} className="relative w-full select-none" onMouseLeave={() => setHover(null)}>
      {W > 0 && (
        <svg width={W} height={H} className="block" role="img" aria-label={t('um.chart')}>
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" style={{ stopColor: 'var(--c-accent)', stopOpacity: 0.32 }} />
              <stop offset="1" style={{ stopColor: 'var(--c-accent)', stopOpacity: 0 }} />
            </linearGradient>
          </defs>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} style={{ stroke: 'var(--c-edge)' }} strokeDasharray={v === 0 ? undefined : '3 4'} />
              <text x={PAD.left - 8} y={y(v) + 3.5} textAnchor="end" className="um-axis">
                {fmtMs(v)}
              </text>
            </g>
          ))}
          {xLabels.map((i) => (
            <text key={i} x={Math.min(Math.max(x(i), PAD.left + 24), W - PAD.right - 24)} y={H - 6} textAnchor="middle" className="um-axis">
              {fmtStamp(buckets[i]!.from, locale, withDate)}
            </text>
          ))}
          {segments.map((seg, k) => {
            if (seg.length === 0) return null
            // Một ô lẻ loi: kéo ngang hết bề rộng ô cho nhìn thấy được
            const pts = seg.length === 1 ? [{ x: x(seg[0]!.i) - bw / 2, v: seg[0]!.v }, { x: x(seg[0]!.i) + bw / 2, v: seg[0]!.v }] : seg.map((p) => ({ x: x(p.i), v: p.v }))
            const line = pts.map((p, j) => `${j === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${y(p.v).toFixed(1)}`).join(' ')
            const base = y(0)
            const area = `${line} L${pts[pts.length - 1]!.x.toFixed(1)} ${base} L${pts[0]!.x.toFixed(1)} ${base} Z`
            return (
              <g key={k}>
                <path d={area} style={{ fill: `url(#${gid})` }} />
                <path d={line} fill="none" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" style={{ stroke: 'var(--c-accent)' }} className="um-line" />
              </g>
            )
          })}
          {slowOnAxis && (
            <g>
              <line x1={PAD.left} x2={W - PAD.right} y1={y(slowMs)} y2={y(slowMs)} style={{ stroke: 'var(--c-warning)' }} strokeDasharray="5 4" strokeWidth={1.2} />
              <text x={W - PAD.right - 2} y={y(slowMs) - 5} textAnchor="end" className="um-axis">
                {t('um.slowLine', { ms: slowMs })}
              </text>
            </g>
          )}
          {buckets.map((b, i) =>
            b.fails > 0 ? (
              <rect
                key={i}
                x={PAD.left + i * bw + (bw > 4 ? 1 : 0)}
                y={PAD.top + plotH - FAIL_BAND}
                width={Math.max(1.5, bw - (bw > 4 ? 2 : 0))}
                height={FAIL_BAND}
                rx={1.5}
                style={{ fill: 'var(--c-danger)' }}
              />
            ) : null
          )}
          {hb && hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} style={{ stroke: 'var(--c-muted)' }} strokeDasharray="2 3" />
              {hb.avgMs !== null && <circle cx={x(hover)} cy={y(hb.avgMs)} r={4.5} strokeWidth={2} style={{ fill: 'var(--c-accent)', stroke: 'var(--c-panel)' }} />}
            </g>
          )}
          <rect
            x={PAD.left}
            y={0}
            width={plotW}
            height={H}
            fill="transparent"
            onMouseMove={(e) => {
              const box = e.currentTarget.getBoundingClientRect()
              const i = Math.floor(((e.clientX - box.left) / box.width) * n)
              setHover(Math.min(n - 1, Math.max(0, i)))
            }}
          />
        </svg>
      )}
      {hb && hover !== null && (
        <div
          className="um-tip pointer-events-none absolute z-10 rounded-md px-2.5 py-1.5 text-[11px] leading-relaxed whitespace-nowrap"
          style={{
            top: 4,
            ...(x(hover) > W * 0.6 ? { right: W - x(hover) + 12 } : { left: x(hover) + 12 })
          }}
        >
          <div className="text-muted">
            {fmtStamp(hb.from, locale, withDate)} – {fmtStamp(hb.to, locale, withDate)}
          </div>
          {hb.total === 0 ? (
            <div className="text-subtle">{t('um.tipNoData')}</div>
          ) : (
            <>
              {hb.avgMs !== null && (
                <div className="text-content flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: 'var(--c-accent)' }} />
                  {t('um.tipAvg')}: <b className="tabular-nums">{fmtMs(hb.avgMs)}</b>
                </div>
              )}
              {hb.maxMs !== null && (
                <div className="text-muted">
                  {t('um.tipMax')}: <span className="tabular-nums">{fmtMs(hb.maxMs)}</span>
                </div>
              )}
              <div className={hb.fails > 0 ? 'text-content' : 'text-muted'}>
                {hb.fails > 0 && <span className="mr-1.5 inline-block size-2 rounded-sm" style={{ background: 'var(--c-danger)' }} />}
                {hb.fails > 0 ? t('um.tipFails', { fails: hb.fails, total: hb.total }) : t('um.tipChecks', { total: hb.total })}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
