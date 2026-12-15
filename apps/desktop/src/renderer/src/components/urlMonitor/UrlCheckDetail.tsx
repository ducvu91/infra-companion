import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import {
  httpCheckState,
  latencyDelta,
  upStreakSince,
  type HttpCheckDetailDto,
  type HttpCheckDto,
  type HttpCheckEventDto,
  type HttpCheckInput,
  type HttpCheckResultDto,
  type HttpCheckSummaryDto,
  type HttpRange
} from '@infra/shared'
import { useDataStore } from '../../stores/data'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { Button } from '../ui'
import { DIcon, type DIconName } from '../docker/DockerArt'
import { UrlLatencyChart } from './UrlLatencyChart'
import { UrlCheckForm } from './UrlCheckForm'
import { STATE_LABEL, STATE_TONE, WARN_LABEL, fmtAgo, fmtDuration, fmtFull, fmtInterval, fmtMs, fmtPct, httpReason, uptimeTone } from './umFormat'

export type DetailTab = 'overview' | 'history' | 'check' | 'alerts' | 'config'
export const DETAIL_TABS: readonly DetailTab[] = ['overview', 'history', 'check', 'alerts', 'config']
const TAB_LABEL: Record<DetailTab, I18nKey> = {
  overview: 'um.tOverview',
  history: 'um.tHistory',
  check: 'um.tCheck',
  alerts: 'um.tAlerts',
  config: 'um.tConfig'
}
const TAB_ICON: Record<DetailTab, DIconName> = { overview: 'status', history: 'clock', check: 'heart', alerts: 'alert', config: 'list' }

const EVENT_SPEC: Record<HttpCheckEventDto['kind'], { label: I18nKey; tone: string; icon: DIconName }> = {
  down: { label: 'um.evDown', tone: 'var(--c-danger)', icon: 'alert' },
  recover: { label: 'um.evRecover', tone: 'var(--c-success)', icon: 'heart' },
  slow: { label: 'um.evSlow', tone: 'var(--c-warning)', icon: 'clock' },
  normal: { label: 'um.evNormal', tone: 'var(--c-success)', icon: 'clock' }
}
/** Số ô của biểu đồ: 24h → 15 phút/ô, 7 ngày → 2 giờ, 30 ngày → 6 giờ. */
const CHART_BUCKETS: Record<HttpRange, number> = { '24h': 96, '7d': 84, '30d': 120 }
const HISTORY_PAGE = 200

/**
 * Cột chi tiết của trang Theo dõi URL: đầu mục (tên, URL, trạng thái) + 5 tab. Số trong khoảng
 * đã chọn do main tính (`httpChecks.detail` — SQL + hàm thuần `httpCheckDetail`), nạp lại khi đổi
 * khoảng hoặc có lần đo mới.
 */
export function UrlCheckDetail({
  check,
  summary,
  range,
  sinceTs,
  locale,
  tab,
  onTab,
  groups,
  busy,
  onRun,
  onSave,
  onDelete,
  menu
}: {
  readonly check: HttpCheckDto
  readonly summary: HttpCheckSummaryDto | undefined
  readonly range: HttpRange
  readonly sinceTs: number
  readonly locale: string
  readonly tab: DetailTab
  readonly onTab: (tab: DetailTab) => void
  readonly groups: readonly string[]
  readonly busy: boolean
  readonly onRun: () => void
  readonly onSave: (input: HttpCheckInput) => Promise<void>
  readonly onDelete: () => void
  readonly menu: ReactNode
}) {
  const t = useT()
  const [detail, setDetail] = useState<HttpCheckDetailDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lastTs = summary?.last?.ts ?? 0
  const st = httpCheckState(check, summary)
  const last = summary?.last ?? null

  useEffect(() => {
    let alive = true
    setError(null)
    window.infra.httpChecks
      .detail(check.id, sinceTs, CHART_BUCKETS[range])
      .then((d) => {
        if (!alive) return
        setDetail(d)
        if (!d) setError(t('um.loadFail'))
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t không đổi theo lần render
  }, [check.id, range, sinceTs, lastTs, check.slowMs])

  // Chi tiết cũ của URL khác thì đừng hiện dưới tên URL mới
  const d = detail && detail.checkId === check.id ? detail : null

  return (
    <div className="ui-card um-detail flex min-w-0 flex-col p-4" style={{ '--tone': STATE_TONE[st.state] } as CSSProperties}>
      <div className="flex min-w-0 items-start gap-3">
        <span className="um-globe flex size-11 shrink-0 items-center justify-center rounded-xl">
          <DIcon name="globe" size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="text-content truncate text-base font-semibold">{check.label || check.url}</h3>
            <StateBadge state={st.state} warn={st.warn} />
          </div>
          <a href={check.url} target="_blank" rel="noreferrer" className="text-muted hover:text-accent-fg block truncate font-mono text-xs" title={t('um.openBrowser')}>
            {check.method !== 'GET' && <span className="text-subtle">{check.method} </span>}
            {check.url}
            {check.resolveIp && <span className="text-subtle"> → {check.resolveIp}</span>}
          </a>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button type="button" className="!px-2.5 !py-1 !text-xs" disabled={busy} onClick={onRun}>
            <span className="inline-flex items-center gap-1.5">
              <DIcon name="play" size={12} />
              {busy ? t('um.cRunning') : t('http.runNow')}
            </span>
          </Button>
          {menu}
        </div>
      </div>

      <div className="um-tabs mt-3 flex gap-1 overflow-x-auto" role="tablist">
        {DETAIL_TABS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className="um-tab inline-flex shrink-0 cursor-pointer items-center gap-1.5 px-3 py-2 text-xs" onClick={() => onTab(k)}>
            <DIcon name={TAB_ICON[k]} size={13} />
            {t(TAB_LABEL[k])}
            {k === 'alerts' && d && d.events.length > 0 && <span className="um-count tabular-nums">{d.events.length}</span>}
          </button>
        ))}
      </div>

      <div className="pt-4">
        {error && <p className="text-danger mb-3 text-xs">{error}</p>}
        {tab === 'overview' && <Overview check={check} last={last} detail={d} range={range} locale={locale} paused={!check.enabled} onAll={() => onTab('alerts')} />}
        {tab === 'history' && <History check={check} sinceTs={sinceTs} lastTs={lastTs} locale={locale} />}
        {tab === 'check' && <CheckTab check={check} last={last} locale={locale} busy={busy} onRun={onRun} />}
        {tab === 'alerts' && <AlertsTab check={check} detail={d} locale={locale} />}
        {tab === 'config' && <UrlCheckForm key={check.id} initial={check} groups={groups} onSave={onSave} onDelete={onDelete} />}
      </div>
    </div>
  )
}

export function StateBadge({ state, warn }: { readonly state: ReturnType<typeof httpCheckState>['state']; readonly warn: ReturnType<typeof httpCheckState>['warn'] }) {
  const t = useT()
  return (
    <span className="um-badge inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium" style={{ '--tone': STATE_TONE[state] } as CSSProperties}>
      <span className={`size-1.5 rounded-full bg-current ${state === 'pending' ? 'animate-pulse' : ''}`} />
      {t(STATE_LABEL[state])}
      {warn && <span className="opacity-80">· {t(WARN_LABEL[warn])}</span>}
    </span>
  )
}

/** Vòng % sẵn sàng. */
function UptimeRing({ pct, label, sub }: { readonly pct: number | null; readonly label: string; readonly sub: string }) {
  const R = 46
  const C = 2 * Math.PI * R
  const tone = STATE_TONE[uptimeTone(pct)]
  return (
    <div className="relative size-[132px] shrink-0">
      <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden>
        <circle cx="60" cy="60" r={R} fill="none" strokeWidth="10" style={{ stroke: 'var(--c-edge)' }} />
        {pct !== null && (
          <circle cx="60" cy="60" r={R} fill="none" strokeWidth="10" strokeLinecap="round" strokeDasharray={`${(C * pct) / 100} ${C}`} className="um-ring" style={{ stroke: tone }} />
        )}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-content text-xl leading-tight font-semibold tabular-nums">{fmtPct(pct)}</span>
        <span className="text-muted text-[11px]">{label}</span>
        <span className="text-subtle text-[10px]">{sub}</span>
      </div>
    </div>
  )
}

function Kpi({ icon, label, children, sub }: { readonly icon: DIconName; readonly label: string; readonly children: ReactNode; readonly sub?: ReactNode }) {
  return (
    <div className="um-kpi flex min-w-0 items-start gap-2.5 rounded-lg p-3">
      <span className="um-kpi-icon flex size-8 shrink-0 items-center justify-center rounded-lg">
        <DIcon name={icon} size={16} />
      </span>
      <div className="min-w-0">
        <div className="text-muted truncate text-[11px]">{label}</div>
        <div className="text-content truncate text-lg leading-tight font-semibold tabular-nums">{children}</div>
        {sub && <div className="text-subtle truncate text-[11px]">{sub}</div>}
      </div>
    </div>
  )
}

function Overview({
  check,
  last,
  detail,
  range,
  locale,
  paused,
  onAll
}: {
  readonly check: HttpCheckDto
  readonly last: HttpCheckResultDto | null
  readonly detail: HttpCheckDetailDto | null
  readonly range: HttpRange
  readonly locale: string
  readonly paused: boolean
  readonly onAll: () => void
}) {
  const t = useT()
  const now = Date.now()
  const delta = latencyDelta(last?.ok ? last.latencyMs : null, detail?.avgLatencyMs)
  const streakFrom = detail ? upStreakSince(detail, paused ? null : (last?.ok ?? null)) : null
  const rangeLabel = t(range === '24h' ? 'um.range24h' : range === '7d' ? 'um.range7d' : 'um.range30d')
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-4">
        <UptimeRing pct={detail?.uptimePct ?? null} label={t('um.ring')} sub={rangeLabel} />
        <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 @lg:grid-cols-2">
          <Kpi
            icon="clock"
            label={t('um.kLatency')}
            sub={
              delta !== null ? (
                <span className={delta <= 0 ? 'text-success' : delta >= 25 ? 'text-warning' : ''}>
                  {delta <= 0 ? '▼' : '▲'} {t('um.kLatencyDelta', { d: `${delta > 0 ? '+' : ''}${delta}` })}
                </span>
              ) : detail?.avgLatencyMs != null ? (
                t('um.kAvg', { ms: fmtMs(detail.avgLatencyMs) })
              ) : undefined
            }
          >
            {last?.ok ? fmtMs(last.latencyMs) : '—'}
          </Kpi>
          <Kpi icon="hash" label={t('um.kStatus')} sub={last ? (last.error ?? t('um.lastAt', { ago: fmtAgo(last.ts, now, locale) })) : t('http.never')}>
            <span className={last && !last.ok ? 'text-danger' : ''}>{last?.status ?? (last ? 'ERR' : '—')}</span>
            {last?.status != null && last.ok && <span className="text-muted ml-1.5 text-xs font-normal">{httpReason(last.status)}</span>}
          </Kpi>
          <Kpi icon="refresh" label={t('um.kChecks')} sub={t('um.kChecksSub', { every: fmtInterval(check.intervalSec, t) })}>
            {detail ? detail.total.toLocaleString(locale) : '—'}
            {detail && detail.total > detail.okCount && <span className="text-danger ml-1.5 text-xs font-normal">{t('um.kFails', { n: detail.total - detail.okCount })}</span>}
          </Kpi>
          <Kpi icon="heart" label={t('um.kStreak')} sub={streakFrom !== null ? t('um.since', { time: fmtFull(streakFrom, locale) }) : undefined}>
            {streakFrom !== null ? fmtDuration(now - streakFrom, t) : <span className="text-subtle">—</span>}
          </Kpi>
        </div>
      </div>

      <div className="um-panel rounded-lg p-3">
        <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-content text-sm font-medium">{t('um.chart')}</span>
          <span className="text-subtle text-[11px]">{rangeLabel}</span>
          <span className="flex-1" />
          {detail && (
            <span className="text-muted text-[11px] tabular-nums">
              {t('um.chartAvg', { ms: fmtMs(detail.avgLatencyMs) })} · p95 {fmtMs(detail.p95LatencyMs)}
              {check.slowMs > 0 && ` · ${t('um.slowLine', { ms: check.slowMs })}`}
            </span>
          )}
        </div>
        {!detail ? (
          <div className="text-subtle flex h-[188px] items-center justify-center text-xs">{t('um.loading')}</div>
        ) : detail.total === 0 ? (
          <div className="text-subtle flex h-[188px] items-center justify-center text-xs">{t('http.noResults')}</div>
        ) : (
          <UrlLatencyChart detail={detail} slowMs={check.slowMs} locale={locale} withDate={range !== '24h'} />
        )}
      </div>

      <div className="um-panel rounded-lg p-3">
        <div className="mb-1 flex items-center">
          <span className="text-content text-sm font-medium">{t('um.events')}</span>
          <span className="flex-1" />
          {detail && detail.events.length > 0 && (
            <button type="button" className="text-accent-fg cursor-pointer text-xs hover:underline" onClick={onAll}>
              {t('um.eventsAll')}
            </button>
          )}
        </div>
        <EventList events={(detail?.events ?? []).slice(0, 5)} locale={locale} last={last} empty={t('um.eventsNone')} />
      </div>
    </div>
  )
}

function EventList({
  events,
  locale,
  last,
  empty
}: {
  readonly events: readonly HttpCheckEventDto[]
  readonly locale: string
  /** Không có sự kiện nào thì hiện lần đo cuối — để biết là "yên ổn" chứ không phải "chưa đo". */
  readonly last?: HttpCheckResultDto | null
  readonly empty: string
}) {
  const t = useT()
  const now = Date.now()
  if (events.length === 0) {
    return (
      <div className="text-muted flex items-center gap-2 py-2 text-xs">
        <span className="text-success">
          <DIcon name="heart" size={14} />
        </span>
        {empty}
        {last && <span className="text-subtle">· {t('um.lastAt', { ago: fmtAgo(last.ts, now, locale) })}</span>}
      </div>
    )
  }
  return (
    <ul className="divide-edge divide-y">
      {events.map((e) => {
        const spec = EVENT_SPEC[e.kind]
        const what = e.kind === 'down' ? (e.error ?? (e.status !== null ? `HTTP ${e.status}` : '')) : e.latencyMs !== null ? fmtMs(e.latencyMs) : ''
        return (
          <li key={`${e.ts}-${e.kind}`} className="flex min-w-0 items-center gap-2.5 py-2">
            <span className="um-ev-icon flex size-6 shrink-0 items-center justify-center rounded-full" style={{ '--tone': spec.tone } as CSSProperties}>
              <DIcon name={spec.icon} size={13} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-content truncate text-xs">
                {t(spec.label)}
                {what && <span className="text-muted"> · {what}</span>}
              </div>
              <div className="text-subtle text-[11px]">{fmtFull(e.ts, locale)}</div>
            </div>
            <span className="text-subtle shrink-0 text-[11px]">{fmtAgo(e.ts, now, locale)}</span>
          </li>
        )
      })}
    </ul>
  )
}

/** Bảng từng lần đo, mới nhất trước — cũng là "bảng số" thay cho biểu đồ. */
function History({ check, sinceTs, lastTs, locale }: { readonly check: HttpCheckDto; readonly sinceTs: number; readonly lastTs: number; readonly locale: string }) {
  const t = useT()
  const [rows, setRows] = useState<HttpCheckResultDto[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [shown, setShown] = useState(HISTORY_PAGE)
  const [onlyFails, setOnlyFails] = useState(false)

  useEffect(() => {
    let alive = true
    window.infra.httpChecks
      .results(check.id, sinceTs)
      .then((r) => {
        if (alive) setRows([...r].reverse())
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
  }, [check.id, lastTs, sinceTs])

  if (error) return <p className="text-danger text-xs">{error}</p>
  if (!rows) return <p className="text-subtle text-xs">{t('um.loading')}</p>
  const list = onlyFails ? rows.filter((r) => !r.ok) : rows
  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <label className="text-muted flex cursor-pointer items-center gap-1.5 text-xs">
          <input type="checkbox" checked={onlyFails} onChange={(e) => setOnlyFails(e.target.checked)} className="accent-accent" />
          {t('um.hOnlyFails')}
        </label>
        <span className="flex-1" />
        <span className="text-subtle text-[11px]">{t('um.hShowing', { n: Math.min(shown, list.length), total: list.length })}</span>
      </div>
      {list.length === 0 ? (
        <p className="text-subtle py-6 text-center text-xs">{onlyFails ? t('um.eventsNone') : t('http.noResults')}</p>
      ) : (
        <div className="um-panel overflow-x-auto rounded-lg">
          <table className="w-full text-left text-xs">
            <thead className="text-muted text-[11px]">
              <tr className="border-edge border-b">
                <th className="px-3 py-2 font-medium">{t('um.hTime')}</th>
                <th className="px-3 py-2 font-medium">{t('um.hResult')}</th>
                <th className="px-3 py-2 font-medium">{t('um.hStatus')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('um.hLatency')}</th>
                <th className="px-3 py-2 font-medium">{t('um.hDetail')}</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(0, shown).map((r) => (
                <tr key={r.ts} className="border-edge/60 border-b last:border-0">
                  <td className="text-muted px-3 py-1.5 whitespace-nowrap tabular-nums">{fmtFull(r.ts, locale)}</td>
                  <td className="px-3 py-1.5">
                    <span className="inline-flex items-center gap-1.5" style={{ color: r.ok ? (check.slowMs > 0 && (r.latencyMs ?? 0) > check.slowMs ? 'var(--c-warning)' : 'var(--c-success)') : 'var(--c-danger)' }}>
                      <span className="size-1.5 rounded-full bg-current" />
                      <span className="text-content">{r.ok ? t('um.hOk') : t('um.hFail')}</span>
                    </span>
                  </td>
                  <td className="text-content px-3 py-1.5 font-mono">{r.status ?? '—'}</td>
                  <td className="text-content px-3 py-1.5 text-right tabular-nums">{fmtMs(r.latencyMs)}</td>
                  <td className="text-muted max-w-[22rem] truncate px-3 py-1.5" title={r.error ?? undefined}>
                    {r.error ?? (r.certDaysLeft !== null ? t('um.cCert', { n: r.certDaysLeft }) : '')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.length > shown && (
        <div className="mt-2 text-center">
          <Button type="button" className="!py-1 !text-xs" onClick={() => setShown((n) => n + HISTORY_PAGE)}>
            {t('um.hMore')}
          </Button>
        </div>
      )}
    </div>
  )
}

function Row({ k, children }: { readonly k: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-2 py-1.5 text-xs">
      <dt className="text-muted">{k}</dt>
      <dd className="text-content min-w-0 break-words">{children}</dd>
    </div>
  )
}

function CheckTab({
  check,
  last,
  locale,
  busy,
  onRun
}: {
  readonly check: HttpCheckDto
  readonly last: HttpCheckResultDto | null
  readonly locale: string
  readonly busy: boolean
  readonly onRun: () => void
}) {
  const t = useT()
  const hosts = useDataStore((s) => s.hosts)
  const host = check.hostId ? hosts.find((h) => h.id === check.hostId) : undefined
  return (
    <div className="grid gap-3 @3xl:grid-cols-2">
      <div className="um-panel rounded-lg p-3">
        <div className="mb-1 flex items-center">
          <span className="text-content text-sm font-medium">{t('um.cLast')}</span>
          <span className="flex-1" />
          <Button type="button" variant="primary" className="!px-2.5 !py-1 !text-xs" disabled={busy} onClick={onRun}>
            {busy ? t('um.cRunning') : t('http.runNow')}
          </Button>
        </div>
        {!last ? (
          <p className="text-subtle py-3 text-xs">{t('http.never')}</p>
        ) : (
          <dl className="divide-edge divide-y">
            <Row k={t('um.hTime')}>{fmtFull(last.ts, locale)}</Row>
            <Row k={t('um.hResult')}>
              <span className={last.ok ? 'text-success' : 'text-danger'}>{last.ok ? t('um.hOk') : t('um.hFail')}</span>
            </Row>
            <Row k={t('um.hStatus')}>
              <span className="font-mono">{last.status ?? '—'}</span> <span className="text-muted">{httpReason(last.status)}</span>
            </Row>
            <Row k={t('um.hLatency')}>{fmtMs(last.latencyMs)}</Row>
            <Row k={t('http.cert')}>
              {last.certDaysLeft === null ? (
                <span className="text-subtle">{t('um.cNoCert')}</span>
              ) : (
                <span className={last.certDaysLeft < 30 ? 'text-warning' : ''}>{t('um.cCert', { n: last.certDaysLeft })}</span>
              )}
            </Row>
            {last.error && (
              <Row k={t('um.hDetail')}>
                <span className="text-danger font-mono">{last.error}</span>
              </Row>
            )}
          </dl>
        )}
      </div>
      <div className="um-panel rounded-lg p-3">
        <div className="text-content mb-1 text-sm font-medium">{t('um.cHow')}</div>
        <dl className="divide-edge divide-y">
          <Row k={t('http.method')}>
            <span className="font-mono">{check.method}</span>
          </Row>
          <Row k={t('http.expect')}>
            <span className="font-mono">{check.expectStatus}</span>
          </Row>
          <Row k={t('http.keyword')}>{check.keyword ? <span className="font-mono">{check.keyword}</span> : <span className="text-subtle">—</span>}</Row>
          <Row k={t('http.interval')}>{fmtInterval(check.intervalSec, t)}</Row>
          <Row k={t('http.timeout')}>{fmtMs(check.timeoutMs)}</Row>
          <Row k={t('http.resolveIp')}>{check.resolveIp ? <span className="font-mono">{check.resolveIp}</span> : <span className="text-subtle">{t('um.cDns')}</span>}</Row>
          <Row k={t('http.host')}>{host ? host.label : <span className="text-subtle">{t('http.hostNone')}</span>}</Row>
        </dl>
      </div>
    </div>
  )
}

function AlertsTab({ check, detail, locale }: { readonly check: HttpCheckDto; readonly detail: HttpCheckDetailDto | null; readonly locale: string }) {
  const t = useT()
  return (
    <div className="grid gap-3">
      <div className="um-panel rounded-lg p-3">
        <div className="text-content mb-2 text-sm font-medium">{t('um.aRule')}</div>
        <ul className="text-muted grid gap-1.5 text-xs leading-relaxed">
          <li className="flex gap-2">
            <span className="text-danger mt-0.5">
              <DIcon name="alert" size={13} />
            </span>
            {t('um.aFails', { n: check.failsBeforeAlert })}
          </li>
          <li className="flex gap-2">
            <span className="text-warning mt-0.5">
              <DIcon name="clock" size={13} />
            </span>
            {check.slowMs > 0 ? t('um.aSlow', { ms: check.slowMs }) : t('um.aSlowOff')}
          </li>
          <li className="flex gap-2">
            <span className="text-warning mt-0.5">
              <DIcon name="status" size={13} />
            </span>
            {t('um.aCert')}
          </li>
        </ul>
      </div>
      <div className="um-panel rounded-lg p-3">
        <div className="text-content mb-1 text-sm font-medium">{t('um.aEvents', { n: detail?.events.length ?? 0 })}</div>
        {!detail ? <p className="text-subtle text-xs">{t('um.loading')}</p> : <EventList events={detail.events} locale={locale} empty={t('um.eventsNone')} />}
      </div>
    </div>
  )
}
