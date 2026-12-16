import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  binlogRates,
  latestBinlogRate,
  replClusterSummary,
  replicaBucket,
  replicaTone,
  type ReplBucket,
  type ReplPairDto,
  type ReplRunDto,
  type ReplSnapshotDto
} from '@infra/shared'
import type { PairRuntime } from '../../stores/replication'
import { useDataStore } from '../../stores/data'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { DatabaseIcon } from '../diagram'
import { DIcon } from '../docker/DockerArt'
import { DiagnosisList } from './ReplDiagnosis'
import { Card, StatTile, ThreadState } from './ReplParts'
import { ReplTopology, type ReplicaNode } from './ReplTopology'
import { TimeChart, type TimeSeries } from './ReplCharts'
import {
  BUCKET_COLOR,
  OVERALL_COLOR,
  OVERALL_KEY,
  SERIES_COLORS,
  TONE_COLOR,
  ago,
  boolText,
  fmtBytes,
  fmtDuration,
  fmtGap,
  fmtRate,
  headlineText,
  lagBadge,
  posText,
  type Translate
} from './replFormat'

const BUCKETS: readonly ('all' | Exclude<ReplBucket, 'none'>)[] = ['all', 'ok', 'warn', 'error']
const BUCKET_KEY: Record<(typeof BUCKETS)[number], I18nKey> = { all: 'rp.f.all', ok: 'rp.f.ok', warn: 'rp.f.warn', error: 'rp.f.error' }

interface Measured {
  id: string
  label: string
  snapshot: ReplSnapshotDto | null
  lagHistory: { ts: number; lag: number | null }[]
}

/** Cuộn khung cuộn gần nhất tới phần tử. Không dùng `scrollIntoView`: nó cuộn cả những khung
 *  `overflow:hidden` phía trên và làm cả app trượt (xem overflow-hidden-van-cuon-duoc). */
function scrollToEl(el: HTMLElement | null): void {
  const sc = el?.closest('.overflow-y-auto')
  if (!el || !sc) return
  const top = el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 12
  sc.scrollTo({ top, behavior: 'smooth' })
}

export function ReplStatusView({
  pair,
  runtime,
  lagWarnSec,
  masterLabel,
  now,
  onOpenCompare,
  onOpenHistory
}: {
  readonly pair: ReplPairDto
  readonly runtime: PairRuntime | undefined
  /** Ngưỡng trễ hiệu lực của cụm (cài đặt cảnh báo), không phải hằng 60s. */
  readonly lagWarnSec: number
  readonly masterLabel: string
  readonly now: number
  readonly onOpenCompare: () => void
  readonly onOpenHistory: () => void
}) {
  const t = useT()
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [bucket, setBucket] = useState<(typeof BUCKETS)[number]>('all')
  const [query, setQuery] = useState('')
  const [lastRun, setLastRun] = useState<ReplRunDto | null | undefined>(undefined)
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const hosts = useDataStore((s) => s.hosts)

  const measured: Measured[] = pair.replicas.map((r) => {
    const rt = runtime?.replicas[r.id]
    return { id: r.id, label: r.label || rt?.snapshot.sample.replicaLabel || hosts.find((h) => h.id === r.hostId)?.label || r.hostId, snapshot: rt?.snapshot ?? null, lagHistory: rt?.lagHistory ?? [] }
  })
  const summary = replClusterSummary(measured.map((m) => m.snapshot), lagWarnSec)
  const masterSample = measured.find((m) => m.snapshot?.sample.master)?.snapshot?.sample ?? measured.find((m) => m.snapshot)?.snapshot?.sample ?? null
  const marks = runtime?.binlog ?? []
  const rate = latestBinlogRate(marks)
  const masterTracked = pair.masterHostId !== null || pair.masterTunnelId !== null

  // Cụm 1 slave hoặc slave đang có sự cố nặng thì bung sẵn: đóng lại chỉ tốn thêm một cú bấm
  const autoOpen = useRef<string>('')
  useEffect(() => {
    const ids = measured.filter((m) => measured.length === 1 || replicaBucket(m.snapshot, lagWarnSec) === 'error').map((m) => m.id)
    const key = ids.join(',')
    if (!key || key === autoOpen.current) return
    autoOpen.current = key
    setExpanded((prev) => new Set([...prev, ...ids]))
  })

  // So lệch gần nhất của cụm: đọc lại mỗi lần mở tab, vì lần quét mới nằm ở tab bên cạnh
  useEffect(() => {
    let alive = true
    setLastRun(undefined)
    window.infra.replication
      .historyList(pair.id)
      .then((runs) => alive && setLastRun(runs[0] ?? null))
      .catch(() => alive && setLastRun(null))
    return () => {
      alive = false
    }
  }, [pair.id])

  const pick = (id: string): void => {
    setBucket('all')
    setQuery('')
    setExpanded((prev) => new Set([...prev, id]))
    requestAnimationFrame(() => scrollToEl(rowRefs.current[id] ?? null))
  }

  const nodes: ReplicaNode[] = measured.map((m) => {
    const s = m.snapshot?.sample
    return {
      id: m.id,
      label: m.label,
      headline: s ? headlineText(s, t) : '',
      lagText: s ? lagBadge(s) : '',
      tone: s ? replicaTone(s, lagWarnSec) : 'none',
      io: s?.replica ? s.replica.ioRunning === 'yes' : null,
      sql: s?.replica ? s.replica.sqlRunning === 'yes' : null,
      issues: m.snapshot?.diagnoses.length ?? 0,
      selected: expanded.has(m.id)
    }
  })

  const masterRo = masterSample?.masterVars?.readOnly
  const masterRole =
    masterRo === false ? { text: t('rp.master.rw'), tone: 'var(--c-success)' } : masterRo === true ? { text: t('rp.master.ro'), tone: 'var(--c-warning)' } : null

  // Biểu đồ trễ: tối đa 5 đường (5 màu đã kiểm); nhiều hơn thì giữ 5 con trễ nhất lúc này
  const lagSeries: TimeSeries[] = (() => {
    const ranked = [...measured].sort((a, b) => (b.snapshot?.sample.drift?.effectiveLagSec ?? -1) - (a.snapshot?.sample.drift?.effectiveLagSec ?? -1))
    const keep = new Set(ranked.slice(0, SERIES_COLORS.length).map((m) => m.id))
    return measured
      .filter((m) => keep.has(m.id))
      .map((m, i) => ({ id: m.id, label: m.label, color: SERIES_COLORS[i]!, points: m.lagHistory.map((p) => ({ ts: p.ts, v: p.lag })) }))
  })()
  const rateSeries: TimeSeries[] = [{ id: 'binlog', label: t('rp.chart.binlog'), color: 'var(--c-accent)', points: binlogRates(marks).map((p) => ({ ts: p.ts, v: p.bps })) }]

  const counts = { all: measured.length, ok: summary.ok, warn: summary.warn, error: summary.error }
  const q = query.trim().toLowerCase()
  const rows = measured.filter((m) => (bucket === 'all' || replicaBucket(m.snapshot, lagWarnSec) === bucket) && (!q || m.label.toLowerCase().includes(q) || (m.snapshot !== null && headlineText(m.snapshot.sample, t).toLowerCase().includes(q))))

  const overallTone = OVERALL_COLOR[summary.overall]
  const issues = summary.critical + summary.warnings

  return (
    <div className="grid gap-4">
      {/* ── 6 ô số ── */}
      <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-3 @6xl:grid-cols-6">
        <StatTile icon={<DatabaseIcon size={20} />} tone="var(--tone-blue)" label={t('rp.tile.replicas')} value={String(summary.total)} sub={summary.measured < summary.total ? t('rp.tile.measured', { n: summary.measured }) : t('rp.tile.allMeasured')} />
        <StatTile
          icon={<DIcon name="play" size={16} />}
          tone={summary.measured === 0 ? 'var(--c-subtle)' : summary.running === summary.total ? 'var(--c-success)' : 'var(--c-danger)'}
          label={t('rp.tile.running')}
          value={summary.measured ? `${summary.running}/${summary.total}` : '—'}
          sub={t('rp.tile.runningSub')}
          alert={summary.measured > 0 && summary.running < summary.total}
        />
        <StatTile
          icon={<DIcon name="clock" size={18} />}
          tone={summary.maxLagSec !== null && summary.maxLagSec >= lagWarnSec ? 'var(--c-warning)' : 'var(--tone-violet)'}
          label={t('rp.tile.maxLag')}
          value={summary.maxLagSec === null ? '—' : fmtDuration(summary.maxLagSec)}
          sub={t('rp.tile.maxLagSub', { n: lagWarnSec })}
          alert={summary.maxLagSec !== null && summary.maxLagSec >= lagWarnSec}
        />
        <StatTile icon={<DIcon name="refresh" size={17} />} tone="var(--tone-cyan)" label={t('rp.tile.binlog')} value={rate === null ? '—' : fmtRate(rate)} sub={rate === null ? t('rp.tile.binlogWait') : t('rp.tile.binlogSub')} />
        <StatTile
          icon={<DIcon name="stack" size={17} />}
          tone="var(--tone-blue)"
          label={t('rp.tile.applyGap')}
          value={summary.applyGapBytes === null ? '—' : fmtBytes(summary.applyGapBytes)}
          sub={summary.fetchGapBytes ? t('rp.tile.fetchGap', { v: fmtBytes(summary.fetchGapBytes) }) : t('rp.tile.applyGapSub')}
        />
        <StatTile icon={<DIcon name="heart" size={18} />} tone={overallTone} label={t('rp.tile.state')} value={t(OVERALL_KEY[summary.overall])} sub={issues > 0 ? t('repl.issueCount', { n: issues }) : summary.measured ? t('rp.tile.noIssue') : t('rp.tile.pressRefresh')} alert={summary.overall === 'broken' || summary.overall === 'warn'} />
      </div>

      {summary.measured === 0 && (
        <p className="ui-card text-muted px-4 py-3 text-center text-xs">{runtime?.busy ? t('rp.measuring') : t('rp.notMeasured')}</p>
      )}

      {/* ── sơ đồ + cột tình trạng ── */}
      <div className="grid items-start gap-4 @5xl:grid-cols-[minmax(0,1fr)_320px]">
        <Card icon="topology" title={t('rp.topoTitle')} right={<span className="text-subtle text-[11px] font-semibold tracking-wider uppercase">{t('repl.diag.replicas', { n: measured.length })}</span>}>
          <ReplTopology
            masterLabel={masterLabel}
            masterSub={masterSample?.master ? posText(masterSample.master.file, masterSample.master.position) : ''}
            masterRole={masterRole}
            masterTracked={masterTracked}
            masterError={Boolean(summary.masterError)}
            replicas={nodes}
            onPick={pick}
          />
        </Card>
        <div className="grid gap-4">
          <Card icon="status" title={t('rp.healthTitle')}>
            <div className="mb-3 flex items-center gap-2.5">
              <span className="rp-big-dot flex size-9 shrink-0 items-center justify-center rounded-full" style={{ '--tone': overallTone } as CSSProperties}>
                {summary.overall === 'ok' ? '✓' : summary.overall === 'unmeasured' ? '·' : '!'}
              </span>
              <div className="min-w-0">
                <div className="text-base font-semibold" style={{ color: overallTone }}>
                  {t(OVERALL_KEY[summary.overall])}
                </div>
                <div className="text-subtle text-[11px]">{summary.lastTs ? t('rp.lastMeasured', { ago: ago(summary.lastTs, now, t) }) : t('rp.tile.pressRefresh')}</div>
              </div>
            </div>
            <div className="grid gap-1.5 text-xs">
              <HealthLine label={t('rp.h.io')} ok={summary.measured === 0 ? null : measured.every((m) => !m.snapshot || m.snapshot.sample.replica?.ioRunning === 'yes')} value={countThreads(measured, 'io', t)} />
              <HealthLine label={t('rp.h.sql')} ok={summary.measured === 0 ? null : measured.every((m) => !m.snapshot || m.snapshot.sample.replica?.sqlRunning === 'yes')} value={countThreads(measured, 'sql', t)} />
              <HealthLine
                label={t('rp.h.master')}
                ok={!masterTracked || summary.measured === 0 ? null : !summary.masterError}
                value={!masterTracked ? t('repl.diag.noMaster') : summary.measured === 0 ? '—' : summary.masterError ? t('rp.h.masterErr') : t('rp.h.masterOk')}
                title={summary.masterError ?? undefined}
              />
              <HealthLine label={t('rp.h.watch')} ok={runtime?.watching ? true : null} value={runtime?.watching ? t('rp.h.watchOn', { n: pair.pollIntervalSec }) : t('rp.h.watchOff')} />
            </div>
            {summary.masterError && <p className="text-warning mt-2 text-[11px] leading-relaxed">{t('repl.masterUnreadable', { error: summary.masterError })}</p>}
          </Card>
          <Card
            icon="table"
            title={t('rp.lastDiffTitle')}
            right={
              <button type="button" className="um-icon-btn flex size-7 cursor-pointer items-center justify-center" title={t('rp.openCompare')} onClick={onOpenCompare}>
                <DIcon name="arrow" size={13} />
              </button>
            }
          >
            <LastRun run={lastRun} now={now} onOpenHistory={onOpenHistory} onOpenCompare={onOpenCompare} />
          </Card>
        </div>
      </div>

      {/* ── master ── */}
      <MasterStrip sample={masterSample} label={masterLabel} tracked={masterTracked} t={t} />

      {/* ── biểu đồ ── */}
      <div className="grid gap-4 @4xl:grid-cols-2">
        <Card icon="clock" title={t('rp.chart.lagTitle')} right={<span className="text-subtle text-[11px]">{t('rp.chart.session')}</span>}>
          <TimeChart series={lagSeries} fmt={(v) => fmtDuration(Math.round(v))} threshold={{ v: lagWarnSec, label: t('rp.chart.lagLine', { n: lagWarnSec }) }} emptyText={t('rp.chart.empty')} legend />
          {measured.length > SERIES_COLORS.length && <p className="text-subtle mt-1.5 text-[10.5px]">{t('rp.chart.top', { n: SERIES_COLORS.length })}</p>}
        </Card>
        <Card icon="refresh" title={t('rp.chart.binlogTitle')} right={<span className="text-subtle text-[11px]">{t('rp.chart.session')}</span>}>
          <TimeChart series={rateSeries} fmt={fmtRate} area emptyText={masterTracked ? t('rp.chart.binlogEmpty') : t('repl.diag.noMaster')} />
          <p className="text-subtle mt-1.5 text-[10.5px] leading-relaxed">{t('rp.chart.binlogNote')}</p>
        </Card>
      </div>

      {/* ── danh sách replica ── */}
      <Card
        icon={<DatabaseIcon size={17} />}
        title={t('rp.listTitle', { n: measured.length })}
        right={
          <label className="ui-field border-edge-strong bg-input focus-within:border-accent flex w-56 items-center gap-2 rounded-md border px-2.5 py-1">
            <span className="text-subtle">
              <DIcon name="search" size={13} />
            </span>
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('rp.search')} className="text-content placeholder-subtle min-w-0 flex-1 bg-transparent text-xs outline-none" />
          </label>
        }
      >
        <div className="mb-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label={t('rp.filter')}>
          {BUCKETS.map((b) => (
            <button
              key={b}
              type="button"
              role="radio"
              aria-checked={bucket === b}
              className="rp-chip inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs"
              style={{ '--tone': b === 'all' ? 'var(--c-accent)' : BUCKET_COLOR[b] } as CSSProperties}
              onClick={() => setBucket(b)}
            >
              {b !== 'all' && <span className="size-2 rounded-full" style={{ background: BUCKET_COLOR[b] }} />}
              {t(BUCKET_KEY[b])}
              <span className="tabular-nums opacity-80">({counts[b]})</span>
            </button>
          ))}
        </div>
        <div className="grid gap-2">
          {rows.map((m) => (
            <ReplicaRow
              key={m.id}
              lagWarnSec={lagWarnSec}
              innerRef={(el) => {
                rowRefs.current[m.id] = el
              }}
              label={m.label}
              snapshot={m.snapshot}
              open={expanded.has(m.id)}
              onToggle={() =>
                setExpanded((prev) => {
                  const next = new Set(prev)
                  if (next.has(m.id)) next.delete(m.id)
                  else next.add(m.id)
                  return next
                })
              }
            />
          ))}
          {rows.length === 0 && <p className="text-subtle px-2 py-6 text-center text-xs">{t('rp.noMatch')}</p>}
        </div>
      </Card>
    </div>
  )
}

function countThreads(measured: Measured[], which: 'io' | 'sql', t: Translate): string {
  const known = measured.filter((m) => m.snapshot?.sample.replica)
  if (known.length === 0) return '—'
  const running = known.filter((m) => (which === 'io' ? m.snapshot!.sample.replica!.ioRunning : m.snapshot!.sample.replica!.sqlRunning) === 'yes').length
  return t('rp.h.running', { n: running, total: known.length })
}

function HealthLine({ label, ok, value, title }: { label: string; ok: boolean | null; value: string; title?: string }) {
  const tone = ok === null ? 'var(--c-edge-strong)' : ok ? 'var(--c-success)' : 'var(--c-danger)'
  return (
    <div className="flex items-center gap-2" title={title}>
      <span className="rp-check flex size-4 shrink-0 items-center justify-center rounded-full text-[9px]" style={{ '--tone': tone } as CSSProperties}>
        {ok === null ? '' : ok ? '✓' : '✕'}
      </span>
      <span className="text-muted min-w-0 flex-1 truncate">{label}</span>
      <span className={`shrink-0 tabular-nums ${ok === false ? 'text-danger font-medium' : 'text-content'}`}>{value}</span>
    </div>
  )
}

function LastRun({ run, now, onOpenHistory, onOpenCompare }: { run: ReplRunDto | null | undefined; now: number; onOpenHistory: () => void; onOpenCompare: () => void }) {
  const t = useT()
  if (run === undefined) return <p className="text-subtle py-2 text-xs">…</p>
  if (run === null)
    return (
      <div className="text-xs">
        <p className="text-muted mb-2 leading-relaxed">{t('rp.lastDiffNone')}</p>
        <button type="button" className="um-chip cursor-pointer px-2.5 py-1 text-xs" onClick={onOpenCompare}>
          {t('rp.lastDiffRun')}
        </button>
      </div>
    )
  const diffs = run.kind === 'scan' ? run.tableDiffs + run.columnDiffs + run.indexDiffs : run.mismatches
  const clean = diffs === 0
  const tone = clean ? 'var(--c-success)' : 'var(--c-warning)'
  return (
    <div className="text-xs">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="rp-big-dot flex size-7 shrink-0 items-center justify-center rounded-full text-[12px]" style={{ '--tone': tone } as CSSProperties}>
          {clean ? '✓' : '!'}
        </span>
        <div className="min-w-0">
          <div className="font-semibold" style={{ color: tone }}>
            {clean ? t('rp.lastDiffClean') : run.kind === 'scan' ? t('rp.lastDiffScan', { n: run.tableDiffs, c: run.columnDiffs + run.indexDiffs }) : t('repl.hist.sumMismatch', { n: run.mismatches, total: run.checked })}
          </div>
          <div className="text-subtle truncate text-[11px]">
            {t(run.kind === 'scan' ? 'repl.hist.kind.scan' : run.kind === 'count' ? 'repl.hist.kind.count' : 'repl.hist.kind.checksum')} · {run.replicaLabel || '—'} · {ago(run.createdAt, now, t)}
          </div>
        </div>
      </div>
      <button type="button" className="text-accent-fg cursor-pointer text-[11px] hover:underline" onClick={onOpenHistory}>
        {t('rp.lastDiffHistory')} →
      </button>
    </div>
  )
}

function MasterStrip({ sample, label, tracked, t }: { sample: ReplSnapshotDto['sample'] | null; label: string; tracked: boolean; t: Translate }) {
  const vars = sample?.masterVars ?? null
  const cell = (k: string, v: string, mono = false, badge = false) => (
    <div className="min-w-0">
      <div className="text-subtle truncate text-[10.5px]">{k}</div>
      {badge ? (
        <span className="rp-badge mt-0.5 inline-block rounded px-1.5 py-px text-[11px] font-semibold uppercase">{v}</span>
      ) : (
        <div className={`text-content truncate text-[13px] ${mono ? 'font-mono text-xs' : 'font-medium'}`} title={v}>
          {v}
        </div>
      )}
    </div>
  )
  return (
    <section className="ui-card flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3">
      <div className="text-accent-fg flex shrink-0 items-center gap-2">
        <DatabaseIcon size={26} />
        <span className="text-content text-sm font-semibold uppercase">{t('repl.masterLabel')}</span>
      </div>
      <div className="grid min-w-0 flex-1 grid-cols-2 gap-x-6 gap-y-2.5 @3xl:grid-cols-4 @6xl:grid-cols-7">
        {cell(t('rp.m.host'), label)}
        {cell(t('rp.m.serverId'), vars?.serverId != null ? String(vars.serverId) : '—')}
        {cell(t('rp.m.binlog'), tracked ? posText(sample?.master?.file, sample?.master?.position) : '—', true)}
        {cell(t('rp.m.format'), vars?.binlogFormat ?? '—', false, Boolean(vars?.binlogFormat))}
        {cell('GTID', vars?.gtidMode ?? '—', false, Boolean(vars?.gtidMode))}
        {cell(t('rp.m.version'), vars?.version ?? '—')}
        {cell(t('rp.m.readOnly'), vars ? boolText(vars.readOnly, t) : '—')}
      </div>
    </section>
  )
}

/** Một replica: hàng số luôn hiện, bấm để bung chẩn đoán + runbook của riêng nó. */
function ReplicaRow({ label, snapshot, lagWarnSec, open, onToggle, innerRef }: { label: string; snapshot: ReplSnapshotDto | null; lagWarnSec: number; open: boolean; onToggle: () => void; innerRef: (el: HTMLDivElement | null) => void }) {
  const t = useT()
  const s = snapshot?.sample
  const tone = s ? TONE_COLOR[replicaTone(s, lagWarnSec)] : TONE_COLOR.none
  const bucket = replicaBucket(snapshot, lagWarnSec)
  const lag = s?.drift?.effectiveLagSec ?? null
  const cell = (k: string, v: ReactNode, cls = '') => (
    <div className={`min-w-0 ${cls}`}>
      <div className="text-subtle truncate text-[10.5px]">{k}</div>
      <div className="text-content mt-0.5 truncate text-xs">{v}</div>
    </div>
  )
  return (
    <div ref={innerRef} className="rp-row rounded-lg" data-bucket={bucket} style={{ '--tone': BUCKET_COLOR[bucket] } as CSSProperties}>
      <div role="button" tabIndex={0} aria-expanded={open} className="rp-rowgrid cursor-pointer px-3 py-2.5" onClick={onToggle} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onToggle())}>
        <div className="rp-c-name flex min-w-0 items-center gap-2.5">
          <span className="rp-node-icon shrink-0" style={{ '--tone': tone } as CSSProperties}>
            <DatabaseIcon size={26} />
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="size-2 shrink-0 rounded-full" style={{ background: tone }} />
              <span className="text-content truncate text-[13px] font-semibold" title={label}>
                {label}
              </span>
            </div>
            <div className="mt-0.5 truncate text-[11px]" style={{ color: s ? tone : undefined }}>
              {s ? headlineText(s, t) : <span className="text-subtle">{t('repl.notMeasuredYet')}</span>}
            </div>
            <div className="mt-1 flex flex-wrap gap-1">
              <span className="rp-badge rounded px-1.5 py-px text-[10px] font-medium">Replica</span>
              {s?.mode === 'cli' && (
                <span className="um-pill px-1.5 py-px text-[10px]" style={{ '--tone': 'var(--c-warning)' } as CSSProperties} title={t('repl.viaCliCost')}>
                  {t('repl.viaCli')}
                </span>
              )}
              {s?.mode === 'driver' && <span className="text-subtle border-edge rounded border px-1.5 py-px text-[10px]">{t('repl.viaDriver')}</span>}
            </div>
          </div>
        </div>
        {s?.replica ? (
          <>
            {cell('IO thread', <ThreadState state={s.replica.ioRunning} label={t(`rp.thread.${s.replica.ioRunning}` as I18nKey)} />)}
            {cell('SQL thread', <ThreadState state={s.replica.sqlRunning} label={t(`rp.thread.${s.replica.sqlRunning}` as I18nKey)} />)}
            {cell(
              t('repl.stat.lag'),
              <span className={`font-mono ${lag !== null && lag >= lagWarnSec ? 'text-warning font-semibold' : ''}`}>{lag === null ? '—' : fmtDuration(lag)}</span>
            )}
            {cell(t('rp.col.fetchGap'), <span className="font-mono">{fmtGap(s.drift?.fetchGapBytes ?? null, s.drift?.fetchFilesBehind ?? null, t)}</span>)}
            {cell(t('rp.col.applyGap'), <span className="font-mono">{fmtGap(s.drift?.applyGapBytes ?? null, s.drift?.applyFilesBehind ?? null, t)}</span>)}
            {cell(t('rp.col.readPos'), <span className="font-mono text-[11px]">{posText(s.replica.readFile, s.replica.readPos)}</span>, 'rp-c-pos')}
            {cell(t('rp.col.execPos'), <span className="font-mono text-[11px]">{posText(s.replica.execFile, s.replica.execPos)}</span>, 'rp-c-pos')}
          </>
        ) : (
          <div className="rp-c-wide text-muted self-center text-xs">{s?.error ?? (s ? headlineText(s, t) : t('repl.notMeasuredYet'))}</div>
        )}
        <div className="rp-c-act flex items-center justify-end gap-2 self-center">
          {snapshot && snapshot.diagnoses.length > 0 && (
            <span className="um-pill whitespace-nowrap px-1.5 py-px text-[10.5px]" style={{ '--tone': BUCKET_COLOR[bucket === 'ok' ? 'warn' : bucket] } as CSSProperties}>
              {t('repl.issueCount', { n: snapshot.diagnoses.length })}
            </span>
          )}
          <span className={`text-subtle transition-transform ${open ? 'rotate-90' : ''}`}>
            <DIcon name="chevron" size={13} />
          </span>
        </div>
      </div>
      {open && snapshot && (
        <div className="border-edge/60 border-t px-3 py-3">
          {s?.error && <p className="text-danger mb-2 text-xs">{s.error}</p>}
          <div className="text-subtle mb-2.5 flex flex-wrap gap-x-5 gap-y-1 text-[11px]">
            {s?.replica?.sqlRunningState && <span>{t('repl.sqlState', { state: s.replica.sqlRunningState })}</span>}
            {s?.replicaVars && (
              <span>
                read_only: <b className={s.replicaVars.readOnly === false ? 'text-danger' : 'text-content'}>{boolText(s.replicaVars.readOnly, t)}</b>
              </span>
            )}
            {s?.replicaVars?.serverId != null && (
              <span>
                server_id: <b className="text-content">{s.replicaVars.serverId}</b>
              </span>
            )}
            {s?.replicaVars?.version && (
              <span>
                {t('rp.m.version')}: <b className="text-content">{s.replicaVars.version}</b>
              </span>
            )}
            {s && <span>{t('repl.measuredAt', { time: new Date(s.ts).toLocaleTimeString() })}</span>}
          </div>
          <DiagnosisList diagnoses={snapshot.diagnoses} />
        </div>
      )}
      {open && !snapshot && <p className="text-subtle border-edge/60 border-t px-3 py-3 text-xs">{t('rp.notMeasured')}</p>}
    </div>
  )
}
