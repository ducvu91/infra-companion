import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isTomcatLog, logKeyLabel, logProgressView, LOG_RANGES, type LogFinding, type LogRange } from '@infra/shared'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { useDataStore } from '../../stores/data'
import { EMPTY_LOG_PATHS, useLogReportStore, type LogPaths } from '../../stores/logReport'
import { Button, ModalOrPanel } from '../ui'
import { DIcon, type DIconName } from '../docker/DockerArt'
import { HostPickerPopover } from '../HostPickerPopover'
import { RadarIcon } from '../replication/ReplParts'
import { LaOverview } from './LaOverview'
import { LaAccessView, LaErrorView, LaFindingsView, LaSecurityView } from './LaViews'
import { FilesNote, LaRunContext, MissingSources, ProblemBanner } from './LaParts'
import { LogTailPanel, type LogRunRequest } from './LaTail'
import { SourcePicker } from './LaSources'
import { LaRunning } from './LaRunning'
import { LaHistory } from './LaHistory'
import { LaExport } from './LaExport'
import { findingTitle, fmtCompact } from './laFormat'

export type LaTab = 'overview' | 'findings' | 'security' | 'access' | 'errors' | 'tail'

const TAB_META: Record<LaTab, { key: I18nKey; icon: DIconName }> = {
  overview: { key: 'la.tab.overview', icon: 'status' },
  findings: { key: 'la.tab.findings', icon: 'alert' },
  security: { key: 'la.tab.security', icon: 'search' },
  access: { key: 'la.tab.access', icon: 'table' },
  errors: { key: 'la.tab.errors', icon: 'log' },
  tail: { key: 'la.tab.tail', icon: 'terminal' }
}

const RANGE_KEY: Record<LogRange, I18nKey> = { '1h': 'la.range.1h', '24h': 'la.range.24h', '3d': 'la.range.3d', '7d': 'la.range.7d' }

/**
 * Trang Phân tích log: thay vì đọc từng dòng, chạy một chương trình tổng hợp ngay trên server
 * (chỉ đọc) rồi hiện số liệu, biểu đồ và danh sách bất thường kèm lệnh để kiểm tra tiếp.
 */
export function LogReportPage({ active }: { readonly active: boolean }) {
  const t = useT()
  const hosts = useDataStore((s) => s.hosts)
  const s = useLogReportStore()
  const [tab, setTab] = useState<LaTab>('overview')
  const [picking, setPicking] = useState(false)
  const [now, setNow] = useState(Date.now())
  const hostBtn = useRef<HTMLButtonElement | null>(null)
  // Tab Xem log: dựng lần đầu khi user mở nó (hoặc bấm Chạy), rồi GIỮ (chỉ ẩn) khi sang tab khác —
  // gỡ ra là `tail -F` đang chạy bị dừng và mất output. Yêu cầu chạy gắn với máy đã bấm.
  const [tailOpen, setTailOpen] = useState(false)
  const [runReq, setRunReq] = useState<{ hostId: string; req: LogRunRequest } | null>(null)
  const nonce = useRef(0)

  const host = hosts.find((h) => h.id === s.hostId) ?? null
  const paths: LogPaths = (s.hostId && s.paths[s.hostId]) || EMPTY_LOG_PATHS
  const detected = s.hostId ? s.detected[s.hostId] : undefined
  const rep = s.hostId ? s.reports[s.hostId] : undefined
  const running = s.run && s.run.hostId === s.hostId ? s.run : null
  const busyElsewhere = !!s.run && !running

  useEffect(() => window.infra.logReport.onProgress((p) => p.ev && useLogReportStore.getState().onProgress(p.runId, p.kind, p.ev)), [])

  // Mở lại trang với host đã nhớ mà chưa có đường dẫn nào → dò file log một lần
  useEffect(() => {
    if (!active || !s.hostId || !host) return
    const st = useLogReportStore.getState()
    if (!st.paths[s.hostId] && !st.detected[s.hostId] && st.detecting !== s.hostId) void st.detect(s.hostId)
    // Lần chạy đã lưu (vault): chưa có báo cáo nào trong bộ nhớ thì mở lần gần nhất
    if (!st.history[s.hostId]) void st.loadHistory(s.hostId, true)
  }, [active, s.hostId, host])

  useEffect(() => {
    if (!running) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [running])

  const canRun = !!host && !running && !busyElsewhere && (paths.access.length > 0 || paths.error.length > 0)
  const mixedTomcat = paths.access.some(isTomcatLog) && paths.access.some((p) => !isTomcatLog(p))

  const dto = rep?.dto
  const findings = rep?.findings ?? []
  const access = dto?.access?.ok ? dto.access.report : null
  const error = dto?.error?.ok ? dto.error.report : null
  // Chưa có báo cáo (hoặc đang chạy) thì chỉ còn Tổng quan + Xem log: Xem log không cần báo cáo
  const showReport = !!dto && !running
  const tabs: LaTab[] = showReport
    ? ['overview', 'findings', 'security', ...(access ? (['access'] as const) : []), ...(error ? (['errors'] as const) : []), 'tail']
    : ['overview', 'tail']
  const curTab = tabs.includes(tab) ? tab : 'overview'
  const tailPaths = useMemo(() => [...paths.access, ...paths.error], [paths.access, paths.error])

  /** Nút Chạy ở một lệnh: sang tab Xem log, chạy trên máy của báo cáo (main dựng lại lệnh). */
  const runFinding = useCallback(
    (f: LogFinding, index: number) => {
      if (!dto) return
      nonce.current += 1
      setRunReq({ hostId: dto.hostId, req: { nonce: nonce.current, runId: dto.runId, findingId: f.id, index, title: findingTitle(t, f) } })
      setTailOpen(true)
      setTab('tail')
    },
    [dto, t]
  )
  const win = access?.window ?? error?.window

  const header = (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <span className="um-hero-icon flex size-12 shrink-0 items-center justify-center rounded-xl">
        <DIcon name="log" size={26} />
      </span>
      <div className="min-w-56 flex-1">
        <h2 className="text-content text-lg leading-tight font-semibold">{t('la.title')}</h2>
        <p className="text-muted truncate text-xs">{t('la.subtitle')}</p>
      </div>
      <button
        ref={hostBtn}
        type="button"
        className="rp-pair flex h-12 max-w-72 min-w-52 cursor-pointer items-center gap-2.5 rounded-xl px-3.5 text-left"
        aria-expanded={picking}
        onClick={() => setPicking((v) => !v)}
      >
        <DIcon name="terminal" size={16} className="text-accent-fg" />
        <span className="min-w-0 flex-1">
          <span className="text-subtle block text-[10.5px]">{t('la.host')}</span>
          <span className="text-content block truncate text-[13px] font-semibold">{host?.label ?? t('la.pickHost')}</span>
        </span>
        <DIcon name="chevron" size={12} className="text-subtle rotate-90" />
      </button>
      <div className="um-seg flex h-12 items-center gap-0.5 p-1" role="radiogroup" aria-label={t('la.range')}>
        {LOG_RANGES.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={s.range === r} className="um-seg-btn h-full cursor-pointer px-3 text-xs font-medium" onClick={() => s.setRange(r)}>
            {t(RANGE_KEY[r])}
          </button>
        ))}
      </div>
      {running ? (
        <div className="flex items-center gap-2">
          <div className="rp-measure flex h-14 items-center gap-3 rounded-2xl pr-5 pl-3.5 text-white" aria-live="polite">
            <RadarIcon size={34} busy />
            <span className="leading-tight">
              <span className="block text-base font-semibold">{t('la.running')}</span>
              <span className="block text-[11px] opacity-85 tabular-nums">
                {t('la.runningSub', {
                  lines: fmtCompact(logProgressView(running.progress, now).lines),
                  sec: Math.max(0, Math.round((now - running.startedAt) / 1000))
                })}
              </span>
            </span>
          </div>
          <Button className="!h-12 !rounded-xl !px-4" onClick={() => s.cancel()}>
            <span className="inline-flex items-center gap-1.5">
              <DIcon name="stop" size={12} />
              {t('la.stop')}
            </span>
          </Button>
        </div>
      ) : (
        <button
          type="button"
          className="rp-measure flex h-14 cursor-pointer items-center gap-3 rounded-2xl pr-6 pl-3.5 text-lg font-semibold text-white disabled:cursor-not-allowed"
          data-attention={canRun && !rep ? '' : undefined}
          disabled={!canRun}
          title={busyElsewhere ? t('la.busyElsewhere') : undefined}
          onClick={() => void s.start()}
        >
          <RadarIcon size={36} />
          {rep ? t('la.rerun') : t('la.run')}
        </button>
      )}
    </div>
  )

  return (
    <ModalOrPanel embedded title={t('la.title')}>
      <div className="rp-page mx-auto w-full max-w-[1680px]">
        {header}
        {picking && (
          <HostPickerPopover
            anchorRef={hostBtn}
            title={t('la.pickHost')}
            subtitle={t('la.pickHostSub')}
            marks={new Map()}
            confirmLabel={t('la.pickConfirm')}
            onPick={(h) => {
              setPicking(false)
              s.setHost(h.id)
            }}
            onClose={() => setPicking(false)}
          />
        )}

        {host && (
          <div className="ui-card mb-4 grid grid-cols-[minmax(0,1fr)] items-start gap-3 p-3 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <SourcePicker
              label={t('la.accessLog')}
              hint={t('la.accessHint')}
              candidates={detected?.access ?? []}
              extra={paths.extra.access}
              selected={paths.access}
              onChange={(sel, extra) => s.setPaths(host.id, { ...paths, access: sel, extra: { ...paths.extra, access: extra } })}
            />
            <SourcePicker
              label={t('la.errorLog')}
              hint={t('la.errorHint')}
              candidates={detected?.error ?? []}
              extra={paths.extra.error}
              selected={paths.error}
              onChange={(sel, extra) => s.setPaths(host.id, { ...paths, error: sel, extra: { ...paths.extra, error: extra } })}
            />
            <Button className="!h-9 !text-xs @4xl:mt-6" disabled={s.detecting === host.id} onClick={() => void s.detect(host.id)}>
              <span className="inline-flex items-center gap-1.5">
                <DIcon name="search" size={13} className={s.detecting === host.id ? 'animate-pulse' : ''} />
                {s.detecting === host.id ? t('la.detecting') : t('la.detect')}
              </span>
            </Button>
            {detected && !detected.ok && <p className="text-warning text-[11px] @4xl:col-span-3">{t('la.detectFailed', { detail: detected.detail ?? '' })}</p>}
            {detected?.ok && detected.access.length === 0 && detected.error.length === 0 && <p className="text-subtle text-[11px] @4xl:col-span-3">{t('la.detectNone')}</p>}
            {mixedTomcat && <p className="text-warning text-[11px] @4xl:col-span-3">{t('la.src.mixedTomcat')}</p>}
          </div>
        )}

        {showReport && (
          <>
            {dto.access && <ProblemBanner label={t('la.accessLog')} part={dto.access} />}
            {dto.error && <ProblemBanner label={t('la.errorLog')} part={dto.error} />}
            {access && <MissingSources label={t('la.accessLog')} sources={access.sources} />}
            {error && <MissingSources label={t('la.errorLog')} sources={error.sources} />}
          </>
        )}

        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap gap-1.5" role="tablist">
            {tabs.map((k) => {
              const n = !showReport ? 0 : k === 'findings' ? findings.length : k === 'security' ? findings.filter((f) => f.area === 'security').length : 0
              return (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={curTab === k}
                  className="rp-tab inline-flex cursor-pointer items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium"
                  onClick={() => {
                    if (k === 'tail') setTailOpen(true)
                    setTab(k)
                  }}
                >
                  <DIcon name={TAB_META[k].icon} size={14} />
                  {t(TAB_META[k].key)}
                  {n > 0 && <span className="la-count rounded-full px-1.5 text-[10px] tabular-nums">{n}</span>}
                </button>
              )
            })}
          </div>
          <span className="flex-1" />
          {showReport && (
            <>
              <LaHistory
                items={(s.hostId && s.history[s.hostId]) || []}
                currentId={dto.runId}
                onOpen={(id) => s.hostId && void s.openReport(s.hostId, id)}
                onDelete={(id) => s.hostId && void s.deleteReport(s.hostId, id)}
              />
              <LaExport dto={dto} findings={findings} hostLabel={host?.label ?? dto.hostId} />
              <span className="text-subtle text-[11px] tabular-nums">
                {win ? t('la.window', { from: logKeyLabel(win.from), to: logKeyLabel(win.now), range: t(RANGE_KEY[dto.range]) }) : null}
                {' · '}
                {t('la.took', { sec: Math.max(1, Math.round((dto.finishedAt - dto.startedAt) / 1000)) })}
              </span>
              {access && <FilesNote files={access.files} lines={access.linesRead} />}
              {dto.range !== s.range && <span className="text-warning text-[11px]">{t('la.rangeChanged', { range: t(RANGE_KEY[dto.range]) })}</span>}
            </>
          )}
        </div>

        {curTab === 'overview' &&
          (!host ? (
            <div className="ui-card flex flex-col items-center gap-3 px-6 py-14 text-center">
              <span className="um-hero-icon flex size-14 items-center justify-center rounded-2xl">
                <DIcon name="log" size={30} />
              </span>
              <p className="text-content text-sm font-semibold">{t('la.emptyTitle')}</p>
              <p className="text-muted max-w-lg text-xs leading-relaxed">{t('la.emptyBody')}</p>
              <Button variant="primary" className="!text-xs" onClick={() => setPicking(true)}>
                {t('la.pickHost')}
              </Button>
            </div>
          ) : running ? (
            // Đang chạy thì báo cáo cũ (nếu có) nhường chỗ cho màn hình chờ — số cũ dễ bị đọc nhầm là số mới
            <LaRunning run={running} now={now} />
          ) : !dto ? (
            <div className="ui-card flex flex-col items-center gap-2 px-6 py-12 text-center">
              <p className="text-content text-sm font-semibold">{t('la.readyTitle')}</p>
              <p className="text-muted max-w-xl text-xs leading-relaxed">{t('la.readyBody')}</p>
            </div>
          ) : null)}

        {showReport && (
          <LaRunContext.Provider value={runFinding}>
            {curTab === 'overview' && (access || error) && <LaOverview dto={dto} findings={findings} onTab={setTab} />}
            {curTab === 'findings' && <LaFindingsView findings={findings} />}
            {curTab === 'security' && <LaSecurityView access={access} findings={findings} />}
            {curTab === 'access' && access && <LaAccessView access={access} findings={findings} paths={dto.accessPaths} />}
            {curTab === 'errors' && error && <LaErrorView error={error} paths={dto.errorPaths} />}
          </LaRunContext.Provider>
        )}

        {/* Dựng lần đầu khi mở tab, rồi chỉ ẨN khi sang tab khác: gỡ ra là tail -F đang chạy bị dừng */}
        {tailOpen && (
          <div className={curTab === 'tail' ? 'ui-card p-3.5' : 'hidden'}>
            <LogTailPanel
              key={host?.id ?? 'none'}
              pageHostId={host?.id}
              pathOptions={tailPaths}
              runRequest={runReq && host && runReq.hostId === host.id ? runReq.req : null}
              boxClassName="h-[clamp(320px,calc(100vh-26rem),760px)]"
            />
          </div>
        )}
        <p className="text-subtle mt-4 text-[10.5px] leading-relaxed">{t('la.footNote')}</p>
      </div>
    </ModalOrPanel>
  )
}

