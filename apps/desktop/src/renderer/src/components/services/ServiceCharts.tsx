import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  SERVICE_TREND_WINDOW_MS,
  splitTrendRuns,
  type ServiceTone,
  type ServiceToneCounts,
  type ServiceTrendPointDto
} from '@infra/shared'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'

export const ZONE_KEY: Record<ServiceTone, I18nKey> = {
  failed: 'svc.zone.failed',
  running: 'svc.zone.running',
  active: 'svc.zone.active',
  stopped: 'svc.zone.stopped'
}
export const toneVar = (tone: ServiceTone): string => `var(--svc-${tone})`

/**
 * Thứ tự quanh vòng: lỗi nằm giữa đang chạy và chờ, KHÔNG cạnh "dừng" — đỏ và xám chỉ cách nhau
 * ΔE 7.8 với người mù màu đỏ (đã chạy validator), nên không cho hai màu đó đứng sát nhau.
 */
const DONUT_ORDER: readonly ServiceTone[] = ['failed', 'running', 'stopped', 'active']
/** Thứ tự xếp chồng từ dưới lên: lỗi trên cùng, sát "chờ" (xanh dương) chứ không sát xám. */
const STACK_ORDER: readonly ServiceTone[] = ['stopped', 'running', 'active', 'failed']
/** Thứ tự đọc (chú thích, tooltip): thứ cần để ý nhất đứng đầu. */
export const READ_ORDER: readonly ServiceTone[] = ['failed', 'running', 'active', 'stopped']

export function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.round(e!.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

/** Vòng sức khoẻ: % ở giữa, các cung theo 4 trạng thái cách nhau 2px nền. */
export function HealthDonut({ counts, pct, size = 112 }: { counts: ServiceToneCounts; pct: number | null; size?: number }) {
  const t = useT()
  const total = counts.running + counts.active + counts.stopped + counts.failed
  const r = size / 2 - 9
  const c = 2 * Math.PI * r
  const gap = total > 1 ? 2 : 0
  let offset = 0
  const arcs: ReactNode[] = []
  for (const tone of DONUT_ORDER) {
    const n = counts[tone]
    if (!n || !total) continue
    const len = (n / total) * c
    const draw = Math.max(len - gap, 1)
    arcs.push(
      <circle
        key={tone}
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={toneVar(tone)}
        strokeWidth={11}
        strokeDasharray={`${draw} ${c - draw}`}
        strokeDashoffset={-offset}
      />
    )
    offset += len
  }
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} title={t('svc.healthTip')}>
      <svg width={size} height={size} className="-rotate-90" role="img" aria-label={`${pct ?? '–'}% ${t('svc.healthy')}`}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--c-edge)" strokeWidth={11} />
        {arcs}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-content text-2xl leading-none font-semibold tabular-nums">{pct === null ? '–' : `${pct}%`}</span>
        <span className="text-muted mt-1 text-[10px] tracking-wide uppercase">{t('svc.healthy')}</span>
      </div>
    </div>
  )
}

/** Thanh % một tài nguyên: màu theo ngưỡng (≥90 đỏ, ≥75 vàng), số giữ màu chữ. */
export function UsageBar({ label, pct, text, tip }: { label: string; pct: number | null; text?: string; tip?: string }) {
  const v = pct === null ? null : Math.max(0, pct)
  const fill = v === null ? 'transparent' : v >= 90 ? 'var(--c-danger)' : v >= 75 ? 'var(--c-warning)' : 'var(--c-accent)'
  return (
    <div title={tip}>
      <div className="mb-0.5 flex items-baseline justify-between gap-2 text-[11px]">
        <span className="text-muted">{label}</span>
        <span className="text-content tabular-nums">{text ?? (v === null ? '–' : `${Math.round(v)}%`)}</span>
      </div>
      <div className="bg-input h-1.5 overflow-hidden rounded-full">
        <div className="h-full rounded-full" style={{ width: `${Math.min(v ?? 0, 100)}%`, background: fill }} />
      </div>
    </div>
  )
}

/** Đường nhỏ cho load qua các lần quét. Một điểm thì không vẽ (chưa có "đường"). */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  const [ref, w] = useWidth<HTMLDivElement>()
  const h = 30
  const vals = values.slice(-60)
  const max = Math.max(100, ...vals)
  const pts = vals.map((v, i) => [vals.length === 1 ? w : (i / (vals.length - 1)) * w, h - 2 - (v / max) * (h - 4)] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('')
  return (
    <div ref={ref} title={label}>
      <div className="text-subtle mb-0.5 text-[10px]">{label}</div>
      {w > 0 && vals.length > 1 ? (
        <svg width={w} height={h} role="img" aria-label={label}>
          <line x1={0} x2={w} y1={h - 2 - (100 / max) * (h - 4)} y2={h - 2 - (100 / max) * (h - 4)} stroke="var(--c-edge)" strokeDasharray="2 3" />
          <path d={`${line}L${w},${h}L0,${h}Z`} fill="var(--c-accent)" opacity={0.14} />
          <path d={line} fill="none" stroke="var(--c-accent)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      ) : (
        <div className="text-subtle flex h-[30px] items-center text-[10px]">–</div>
      )}
    </div>
  )
}

function hhmm(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * Xu hướng 24 giờ: diện tích xếp chồng theo 4 trạng thái. Trục X cố định 24 giờ tính tới bây giờ, nên
 * khoảng chưa quét hiện ra là khoảng trống thật, không bị kéo giãn cho đầy. Đoạn cách nhau quá 5
 * phút thì ngắt nét. Rê chuột: vạch dọc + số của lần quét gần nhất.
 */
export function TrendChart({ points, now }: { points: ServiceTrendPointDto[]; now: number }) {
  const t = useT()
  const [ref, w] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<ServiceTrendPointDto | null>(null)
  const h = 120
  const padL = 26
  const padB = 16
  const from = now - SERVICE_TREND_WINDOW_MS
  const visible = points.filter((p) => p.ts >= from && p.ts <= now + 60_000)
  const maxTotal = Math.max(1, ...visible.map((p) => p.running + p.active + p.stopped + p.failed))
  const plotW = Math.max(0, w - padL)
  const x = (ts: number): number => padL + ((ts - from) / SERVICE_TREND_WINDOW_MS) * plotW
  const y = (v: number): number => (h - padB) - (v / maxTotal) * (h - padB - 6)

  const bands: ReactNode[] = []
  for (const [ri, run] of splitTrendRuns(visible).entries()) {
    // Một điểm lẻ: vẽ thành vạch rộng 3px để vẫn thấy được
    const series = run.length === 1 ? [{ ...run[0]!, ts: run[0]!.ts - 60_000 }, run[0]!] : run
    let below = series.map(() => 0)
    for (const tone of STACK_ORDER) {
      const above = series.map((p, i) => below[i]! + p[tone])
      if (above.some((v, i) => v !== below[i])) {
        const top = series.map((p, i) => `${i ? 'L' : 'M'}${x(p.ts).toFixed(1)},${y(above[i]!).toFixed(1)}`).join('')
        const bottom = series
          .map((p, i) => [p, i] as const)
          .reverse()
          .map(([p, i]) => `L${x(p.ts).toFixed(1)},${y(below[i]!).toFixed(1)}`)
          .join('')
        bands.push(
          <g key={`${ri}-${tone}`}>
            <path d={`${top}${bottom}Z`} fill={toneVar(tone)} opacity={tone === 'stopped' ? 0.45 : 0.8} />
            {/* viền trên màu nền = khe 2px giữa hai lớp */}
            <path d={top} fill="none" stroke="var(--c-panel)" strokeWidth={1.5} />
          </g>
        )
      }
      below = above
    }
  }

  const onMove = (e: React.MouseEvent<SVGRectElement>): void => {
    if (!visible.length) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ts = from + ((e.clientX - rect.left) / rect.width) * SERVICE_TREND_WINDOW_MS
    let best = visible[0]!
    for (const p of visible) if (Math.abs(p.ts - ts) < Math.abs(best.ts - ts)) best = p
    // quá xa điểm gần nhất (giữa một khoảng trống) thì không hiện gì: khoảng đó không có số đo
    setHover(Math.abs(best.ts - ts) <= 20 * 60_000 ? best : null)
  }

  const ticks = [0, 6, 12, 18, 24].map((hr) => from + hr * 3_600_000)
  return (
    <div>
      <div className="mb-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px]">
        {READ_ORDER.map((tone) => (
          <span key={tone} className="text-muted inline-flex items-center gap-1">
            <span className="size-2 rounded-sm" style={{ background: toneVar(tone) }} />
            {t(ZONE_KEY[tone])}
          </span>
        ))}
      </div>
      <div ref={ref} className="relative">
        {w > 0 && (
          <svg width={w} height={h} role="img" aria-label={t('svc.trend')}>
            <line x1={padL} x2={w} y1={y(0)} y2={y(0)} stroke="var(--c-edge-strong)" />
            <line x1={padL} x2={w} y1={y(maxTotal)} y2={y(maxTotal)} stroke="var(--c-edge)" strokeDasharray="2 3" />
            <text x={padL - 4} y={y(maxTotal) + 3} textAnchor="end" fontSize={9} fill="var(--c-subtle)">
              {maxTotal}
            </text>
            <text x={padL - 4} y={y(0) + 3} textAnchor="end" fontSize={9} fill="var(--c-subtle)">
              0
            </text>
            {ticks.map((ts, i) => (
              <text
                key={ts}
                x={x(ts)}
                y={h - 3}
                textAnchor={i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}
                fontSize={9}
                fill="var(--c-subtle)"
              >
                {hhmm(ts)}
              </text>
            ))}
            {bands}
            {hover && <line x1={x(hover.ts)} x2={x(hover.ts)} y1={6} y2={y(0)} stroke="var(--c-content)" strokeOpacity={0.6} />}
            {/* vùng bắt chuột to hơn phần vẽ */}
            <rect x={padL} y={0} width={plotW} height={h - padB} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
          </svg>
        )}
        {hover && (
          <div
            className="border-edge-strong bg-elevated pointer-events-none absolute top-1 z-10 rounded border px-2 py-1 text-[10px] shadow-lg"
            style={x(hover.ts) > w / 2 ? { right: w - x(hover.ts) + 8 } : { left: x(hover.ts) + 8 }}
          >
            <div className="text-content mb-0.5 font-medium">{hhmm(hover.ts)}</div>
            {READ_ORDER.map((tone) => (
              <div key={tone} className="flex items-center gap-1.5 whitespace-nowrap">
                <span className="size-1.5 rounded-full" style={{ background: toneVar(tone) }} />
                <span className="text-muted">{t(ZONE_KEY[tone])}</span>
                <span className="text-content ml-auto pl-2 tabular-nums">{hover[tone]}</span>
              </div>
            ))}
            {hover.loadPct !== null && (
              <div className="text-subtle mt-0.5 whitespace-nowrap">
                {t('svc.res.load')} {Math.round(hover.loadPct)}%{hover.memPct !== null ? ` · ${t('svc.res.ram')} ${Math.round(hover.memPct)}%` : ''}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
