import { useState } from 'react'
import { logKeyLabel, logSourceLabel, type AccessReport, type ErrorReport, type ErrorSignature, type LogArea, type LogFinding } from '@infra/shared'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { DIcon } from '../docker/DockerArt'
import { Card, StatTile } from '../replication/ReplParts'
import { ShareBar, StackedBars } from './LaCharts'
import { AccessSourcesTable, ErrorSourcesTable, FindingCard, FilesNote, MiniTable, SevBadge } from './LaParts'
import { accessSeries, chartMarks, errorSeries, TopList } from './LaOverview'
import { LEVEL_COLOR, LEVEL_KEY, fmtN, fmtPct } from './laFormat'

// --- Bất thường -------------------------------------------------------------------------------

const AREAS: Array<LogArea | 'all'> = ['all', 'traffic', 'errors', 'security', 'bots', 'source']

export function LaFindingsView({ findings }: { readonly findings: LogFinding[] }) {
  const t = useT()
  const [area, setArea] = useState<LogArea | 'all'>('all')
  const shown = area === 'all' ? findings : findings.filter((f) => f.area === area)
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <div className="flex flex-wrap items-center gap-1.5" role="radiogroup">
        {AREAS.map((a) => {
          const n = a === 'all' ? findings.length : findings.filter((f) => f.area === a).length
          if (a !== 'all' && n === 0) return null
          return (
            <button key={a} type="button" role="radio" aria-checked={area === a} className="rp-chip inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-xs" style={{ '--tone': 'var(--c-accent)' } as React.CSSProperties} onClick={() => setArea(a)}>
              {t(`la.area.${a}` as I18nKey)}
              <span className="text-subtle tabular-nums">{n}</span>
            </button>
          )
        })}
      </div>
      {shown.length === 0 ? (
        <div className="ui-card flex items-center gap-2.5 px-4 py-6">
          <SevBadge severity="ok" />
          <span className="text-muted text-xs">{t('la.noFindings')}</span>
        </div>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-2.5 @5xl:grid-cols-2">
          {shown.map((f) => (
            <FindingCard key={f.id} finding={f} />
          ))}
        </div>
      )}
      <p className="text-subtle text-[10.5px] leading-relaxed">{t('la.rulesNote')}</p>
    </div>
  )
}

// --- Bảo mật ----------------------------------------------------------------------------------

export function LaSecurityView({ access, findings }: { readonly access: AccessReport | null; readonly findings: LogFinding[] }) {
  const t = useT()
  const sec = findings.filter((f) => f.area === 'security')
  if (!access) return <p className="text-subtle ui-card px-4 py-8 text-center text-xs">{t('la.needAccess')}</p>
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
        <StatTile icon={<DIcon name="search" size={18} />} tone="var(--c-warning)" label={t('la.s.probes')} value={fmtN(access.sensitiveHits)} sub={t('la.s.probesSub', { n: access.sensitiveIps.length })} />
        <StatTile icon={<DIcon name="alert" size={18} />} tone="var(--c-danger)" label={t('la.s.exposed')} value={fmtN(access.secretExposed)} sub={t('la.s.exposedSub')} alert={access.secretExposed > 0} />
        <StatTile icon={<DIcon name="terminal" size={18} />} tone="var(--tone-violet)" label={t('la.s.login')} value={fmtN(access.loginPosts)} sub={t('la.s.loginSub', { n: access.loginIps.length })} />
        <StatTile icon={<DIcon name="globe" size={18} />} tone="var(--tone-blue)" label={t('la.s.bots')} value={fmtPct(access.botHits, access.total - access.noUaField, 1)} sub={t('la.s.botsSub', { bots: fmtN(access.botHits), n: fmtN(access.noUaHits) })} />
      </div>
      {sec.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-2.5 @5xl:grid-cols-2">
          {sec.map((f) => (
            <FindingCard key={f.id} finding={f} />
          ))}
        </div>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @4xl:grid-cols-2">
        <Card icon="search" title={t('la.s.paths')}>
          <MiniTable
            rows={access.sensitive}
            empty={t('la.s.none')}
            columns={[
              { key: 'p', label: t('la.col.path'), className: 'w-[55%]', render: (r) => <span className="block truncate font-mono text-[11px]" title={r.path}>{r.path}</span> },
              { key: 'k', label: t('la.col.kind'), render: (r) => <span className={`rp-badge rounded px-1.5 py-px text-[10px] ${r.kind === 'secret' ? 'text-danger' : ''}`}>{t(r.kind === 'secret' ? 'la.s.kSecret' : 'la.s.kProbe')}</span> },
              { key: 'n', label: t('la.col.count'), className: 'text-right', render: (r) => <span className="tabular-nums">{fmtN(r.count)}</span> },
              { key: 'ok', label: '2xx', className: 'text-right', render: (r) => <span className={`tabular-nums ${r.ok > 0 && r.kind === 'secret' ? 'text-danger font-semibold' : 'text-subtle'}`}>{fmtN(r.ok)}</span> }
            ]}
          />
        </Card>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          <Card icon="globe" title={t('la.s.ips')}>
            <TopList rows={access.sensitiveIps.map((r) => ({ label: r.ip, value: r.count }))} total={access.sensitiveHits} mono />
          </Card>
          <Card icon="terminal" title={t('la.s.loginIps')}>
            <MiniTable
              rows={access.loginIps}
              empty={t('la.s.none')}
              columns={[
                { key: 'ip', label: 'IP', className: 'w-[45%]', render: (r) => <span className="font-mono text-[11px]">{r.ip}</span> },
                { key: 'n', label: 'POST', className: 'text-right', render: (r) => <span className="tabular-nums">{fmtN(r.count)}</span> },
                { key: 'f', label: '401/403/429', className: 'text-right', render: (r) => <span className={`tabular-nums ${r.fail >= 20 ? 'text-warning font-semibold' : 'text-subtle'}`}>{fmtN(r.fail)}</span> }
              ]}
            />
          </Card>
          <Card icon="alert" title={t('la.s.notFound')}>
            <TopList rows={access.notFoundIps.map((r) => ({ label: r.ip, value: r.count }))} total={access.c4} mono />
          </Card>
        </div>
      </div>
    </div>
  )
}

// --- Truy cập chi tiết ------------------------------------------------------------------------

/** Đường dẫn + tên file nguồn (chỉ khi đọc nhiều file: `/` của hai vhost là hai dòng khác nhau). */
export function PathCell({ path, file, badge }: { readonly path: string; readonly file?: string; readonly badge?: React.ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={file ? `${path} — ${file}` : path}>
      <span className="min-w-0 truncate font-mono text-[11px]">{path}</span>
      {badge}
      {file && <span className="la-src-tag max-w-[45%] shrink-0 truncate rounded px-1.5 text-[10px]">{file}</span>}
    </span>
  )
}

export function LaAccessView({ access, findings, paths }: { readonly access: AccessReport; readonly findings: LogFinding[]; readonly paths: readonly string[] }) {
  const t = useT()
  const a = access
  const keys = a.buckets.map((b) => b.key)
  const multi = a.sources.length > 1
  const fileOf = (src: number): string | undefined => (multi ? logSourceLabel(paths[src] ?? '') : undefined)
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <Card icon="status" title={t('la.c.traffic')} right={<FilesNote files={a.files} lines={a.linesRead} />}>
        <StackedBars keys={keys} series={accessSeries(t, a)} marks={chartMarks(t, keys, findings)} height={230} />
      </Card>
      {multi && (
        <Card icon="file" title={t('la.c.sources')}>
          <AccessSourcesTable sources={a.sources} />
        </Card>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @4xl:grid-cols-2">
        <Card icon="globe" title={t('la.c.topIps')}>
          <MiniTable
            rows={a.topIps}
            empty={t('la.empty')}
            columns={[
              { key: 'ip', label: 'IP', className: 'w-[34%]', render: (r) => <span className="block truncate font-mono text-[11px]" title={r.ip}>{r.ip}</span> },
              { key: 'bar', label: '', className: 'w-[18%]', render: (r) => <ShareBar value={r.count} max={a.topIps[0]?.count ?? 1} /> },
              { key: 'n', label: t('la.col.count'), className: 'text-right', render: (r) => <span className="tabular-nums">{fmtN(r.count)}</span> },
              { key: 'p', label: '%', className: 'text-right', render: (r) => <span className="text-subtle tabular-nums">{fmtPct(r.count, a.total, 1)}</span> },
              { key: '4', label: '4xx', className: 'text-right', render: (r) => <span className="text-subtle tabular-nums">{fmtN(r.c4)}</span> },
              { key: '5', label: '5xx', className: 'text-right', render: (r) => <span className={`tabular-nums ${r.c5 > 0 ? 'text-danger' : 'text-subtle'}`}>{fmtN(r.c5)}</span> }
            ]}
          />
        </Card>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
          <Card icon="network" title={t('la.c.nets')}>
            <MiniTable
              rows={a.topNets}
              empty={t('la.empty')}
              columns={[
                { key: 'net', label: t('la.col.net'), className: 'w-[42%]', render: (r) => <span className="block truncate font-mono text-[11px]">{r.net}</span> },
                { key: 'ips', label: t('la.col.ips'), className: 'text-right', render: (r) => <span className="text-subtle tabular-nums">{fmtN(r.ips)}</span> },
                { key: 'n', label: t('la.col.count'), className: 'text-right', render: (r) => <span className="tabular-nums">{fmtN(r.count)}</span> },
                { key: 'p', label: '%', className: 'text-right', render: (r) => <span className="text-subtle tabular-nums">{fmtPct(r.count, a.total, 1)}</span> }
              ]}
            />
          </Card>
          <Card icon="hash" title={t('la.c.methods')}>
            <div className="flex flex-wrap gap-1.5">
              {a.methods.map((m) => (
                <span key={m.method} className="rp-badge rounded px-2 py-0.5 text-[11px] tabular-nums">
                  {m.method} · {fmtN(m.count)}
                </span>
              ))}
            </div>
            <p className="text-subtle mt-3 text-[11px]">{t('la.c.staticShare', { p: fmtPct(a.staticHits, a.total, 1) })}</p>
          </Card>
        </div>
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @4xl:grid-cols-2">
        <Card icon="folder" title={t('la.c.topPaths')}>
          <MiniTable
            rows={a.topPaths}
            empty={t('la.empty')}
            columns={[
              { key: 'p', label: t('la.col.path'), className: 'w-[52%]', render: (r) => <PathCell path={r.path} file={fileOf(r.src)} /> },
              { key: 'n', label: t('la.col.count'), className: 'text-right', render: (r) => <span className="tabular-nums">{fmtN(r.count)}</span> },
              { key: '%', label: '%', className: 'text-right', render: (r) => <span className="text-subtle tabular-nums">{fmtPct(r.count, a.total, 1)}</span> },
              { key: '5', label: '5xx', className: 'text-right', render: (r) => <span className={`tabular-nums ${r.c5 > 0 ? 'text-danger' : 'text-subtle'}`}>{fmtN(r.c5)}</span> }
            ]}
          />
        </Card>
        <Card icon="alert" title={t('la.c.errorPaths')}>
          <MiniTable
            rows={a.errorPaths}
            empty={t('la.no5xx')}
            columns={[
              { key: 'p', label: t('la.col.path'), className: 'w-[52%]', render: (r) => <PathCell path={r.path} file={fileOf(r.src)} /> },
              { key: '5', label: '5xx', className: 'text-right', render: (r) => <span className="text-danger tabular-nums">{fmtN(r.c5)}</span> },
              { key: 'n', label: t('la.col.of'), className: 'text-right', render: (r) => <span className="text-subtle tabular-nums">{fmtN(r.count)}</span> },
              { key: '%', label: '%', className: 'text-right', render: (r) => <span className="tabular-nums">{fmtPct(r.c5, r.count, 1)}</span> }
            ]}
          />
        </Card>
      </div>
      <Card icon="list" title={t('la.c.agents')}>
        <MiniTable
          rows={a.topAgents}
          empty={t('la.empty')}
          columns={[
            { key: 'u', label: 'User-Agent', className: 'w-[70%]', render: (r) => <span className="block truncate font-mono text-[11px]" title={r.agent}>{r.agent || '—'}</span> },
            { key: 'b', label: '', render: (r) => (r.bot ? <span className="rp-badge rounded px-1.5 py-px text-[10px]">bot</span> : null) },
            { key: 'n', label: t('la.col.count'), className: 'text-right', render: (r) => <span className="tabular-nums">{fmtN(r.count)}</span> },
            { key: '%', label: '%', className: 'text-right', render: (r) => <span className="text-subtle tabular-nums">{fmtPct(r.count, a.total, 1)}</span> }
          ]}
        />
      </Card>
    </div>
  )
}

// --- Error log --------------------------------------------------------------------------------

export function LaErrorView({ error, paths }: { readonly error: ErrorReport; readonly paths: readonly string[] }) {
  const t = useT()
  const e = error
  const [showInfo, setShowInfo] = useState(false)
  const multi = e.sources.length > 1
  const filesOf = (srcs: readonly number[]): string[] => (multi ? srcs.map((i) => logSourceLabel(paths[i] ?? '')) : [])
  const sigs = showInfo ? e.signatures : e.signatures.filter((s) => s.level !== 'info')
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
        {(['crit', 'error', 'warn'] as const).map((lv) => (
          <StatTile key={lv} icon={<span className="size-3 rounded-full" style={{ background: LEVEL_COLOR[lv] }} />} tone={LEVEL_COLOR[lv]} label={t(LEVEL_KEY[lv])} value={fmtN(e.byLevel[lv])} sub={t('la.k.prevN', { n: fmtN(e.prevByLevel[lv]) })} alert={lv === 'crit' && e.byLevel.crit > 0} />
        ))}
        <StatTile icon={<DIcon name="hash" size={18} />} tone="var(--tone-violet)" label={t('la.e.kinds')} value={fmtN(e.signatures.filter((s) => s.level !== 'info').length)} sub={t('la.e.newKinds', { n: e.signatures.filter((s) => s.prev === 0 && s.level !== 'info').length })} />
      </div>
      <Card icon="status" title={t('la.e.chart')} right={<FilesNote files={e.files} lines={e.linesRead} />}>
        <StackedBars keys={e.buckets.map((b) => b.key)} series={errorSeries(t, e)} height={190} />
      </Card>
      {multi && (
        <Card icon="file" title={t('la.c.sources')}>
          <ErrorSourcesTable sources={e.sources} />
        </Card>
      )}
      <Card
        icon="log"
        title={t('la.e.sigs')}
        right={
          <label className="text-muted flex cursor-pointer items-center gap-1.5 text-[11px] select-none">
            <input type="checkbox" className="accent-accent" checked={showInfo} onChange={(ev) => setShowInfo(ev.target.checked)} />
            {t('la.e.showInfo')}
          </label>
        }
      >
        {sigs.length === 0 ? <p className="text-subtle py-6 text-center text-xs">{t('la.noErrors')}</p> : <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">{sigs.map((s) => <SignatureRow key={s.sig} s={s} files={filesOf(s.srcs)} />)}</div>}
        <p className="text-subtle mt-3 text-[10.5px] leading-relaxed">{t('la.e.note')}</p>
      </Card>
      {e.exceptions.length > 0 && (
        <Card icon="alert" title={t('la.e.exceptions')}>
          <MiniTable
            rows={e.exceptions}
            empty={t('la.e.noExc')}
            columns={[
              { key: 'c', label: 'Exception', className: 'w-[60%]', render: (r) => <PathCell path={r.cls} file={filesOf(r.srcs).join(', ') || undefined} badge={r.prev === 0 ? <span className="la-new shrink-0 rounded px-1 text-[9.5px] font-semibold uppercase">{t('la.new')}</span> : undefined} /> },
              { key: 'p', label: t('la.e.prevH'), className: 'text-right', render: (r) => <span className="text-subtle tabular-nums">{fmtN(r.prev)}</span> },
              { key: 'n', label: t('la.e.times'), className: 'text-right', render: (r) => <span className="font-semibold tabular-nums">{fmtN(r.count)}</span> },
              { key: 'l', label: t('la.e.lastH'), className: 'text-right', render: (r) => <span className="text-subtle tabular-nums">{r.last ? logKeyLabel(r.last) : ''}</span> }
            ]}
          />
          <p className="text-subtle mt-3 text-[10.5px] leading-relaxed">{t('la.e.excNote')}</p>
        </Card>
      )}
      {e.clients.length > 0 && (
        <Card icon="globe" title={t('la.e.clients')}>
          <TopList rows={e.clients.map((c) => ({ label: c.ip, value: c.count }))} total={e.byLevel.crit + e.byLevel.error + e.byLevel.warn} mono />
        </Card>
      )}
    </div>
  )
}

function SignatureRow({ s, files }: { readonly s: ErrorSignature; readonly files: string[] }) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return (
    <div className="border-edge rounded-md border">
      <button type="button" className="hover:bg-hover flex w-full cursor-pointer items-center gap-2.5 px-2.5 py-1.5 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="um-pill shrink-0 px-1.5 py-px text-[10px] font-semibold" style={{ '--tone': LEVEL_COLOR[s.level] } as React.CSSProperties}>
          {t(LEVEL_KEY[s.level])}
        </span>
        <span className="text-content min-w-0 flex-1 truncate font-mono text-[11px]" title={s.sig}>
          {s.sig}
        </span>
        {files.length > 0 && <span className="la-src-tag hidden max-w-48 shrink-0 truncate rounded px-1.5 text-[10px] @3xl:inline" title={files.join(', ')}>{files.join(', ')}</span>}
        {s.prev === 0 && <span className="la-new shrink-0 rounded px-1 text-[9.5px] font-semibold uppercase">{t('la.new')}</span>}
        <span className="text-subtle hidden shrink-0 text-[10.5px] tabular-nums @3xl:inline">{t('la.e.prev', { n: fmtN(s.prev) })}</span>
        <span className="text-content w-14 shrink-0 text-right font-semibold tabular-nums">{fmtN(s.count)}</span>
        <DIcon name="chevron" size={11} className={`text-subtle transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="border-edge border-t px-2.5 py-2">
          <p className="text-subtle mb-1.5 text-[10.5px]">{t('la.e.span', { first: logKeyLabel(s.first), last: logKeyLabel(s.last) })}</p>
          <pre className="bg-input text-content overflow-x-auto rounded px-2 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">{s.example}</pre>
        </div>
      )}
    </div>
  )
}
