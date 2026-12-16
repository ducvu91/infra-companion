import { useEffect, useState, type CSSProperties } from 'react'
import { replClusterSummary, replicaBucket, replLagWarnSec, type ReplPairDto, type ReplSettingsDto } from '@infra/shared'
import { useDataStore } from '../../stores/data'
import { useReplicationStore, type PairRuntime } from '../../stores/replication'
import { errorMessage, useToastsStore } from '../../stores/toasts'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { Button, ConfirmModal, ModalOrPanel } from '../ui'
import { DatabaseIcon } from '../diagram'
import { DIcon, type DIconName } from '../docker/DockerArt'
import { ReplicationPairEditor } from '../ReplicationPairEditor'
import { ReplicationSettingsModal } from '../ReplicationSettingsModal'
import { PickMenu, RadarIcon, type PickItem } from './ReplParts'
import { ReplStatusView } from './ReplStatusView'
import { ReplCompareView } from './ReplCompareView'
import { ReplHistoryView } from './ReplHistoryView'
import { BUCKET_COLOR, OVERALL_COLOR, OVERALL_KEY, readLs, writeLs } from './replFormat'

const TABS = ['status', 'compare', 'history'] as const
type Tab = (typeof TABS)[number]
const TAB_META: Record<Tab, { key: I18nKey; icon: DIconName }> = {
  status: { key: 'repl.view.status', icon: 'status' },
  compare: { key: 'repl.view.compare', icon: 'table' },
  history: { key: 'repl.view.history', icon: 'clock' }
}
const LS_TAB = 'infra.repl.tab'
const LS_PAIR = 'infra.repl.pair'

function pairSummary(pair: ReplPairDto, rt: PairRuntime | undefined, settings: ReplSettingsDto | null) {
  return replClusterSummary(
    pair.replicas.map((r) => rt?.replicas[r.id]?.snapshot ?? null),
    replLagWarnSec(settings, pair.id)
  )
}

/**
 * Replication master ↔ slave — trang trong tab: đầu trang (tình trạng cụm, làm mới, hành động),
 * thanh chọn cụm, và 3 tab Trạng thái · So lệch dữ liệu · Lịch sử.
 *
 * App CHỈ ĐỌC: không có nút nào chạy lệnh sửa lên server, kể cả trong menu Hành động — runbook chỉ
 * hiện lệnh kèm nút copy. Mọi con số là số ĐO THẬT; thứ không đo được (uptime, thông lượng mạng)
 * không có ô trên trang thay vì một con số bịa.
 */
export function ReplicationPage({ active = true }: { active?: boolean }) {
  const t = useT()
  const pairs = useReplicationStore((s) => s.pairs)
  const runtime = useReplicationStore((s) => s.runtime)
  const loaded = useReplicationStore((s) => s.loaded)
  const error = useReplicationStore((s) => s.error)
  const loadPairs = useReplicationStore((s) => s.loadPairs)
  const deletePair = useReplicationStore((s) => s.deletePair)
  const pollNow = useReplicationStore((s) => s.pollNow)
  const watch = useReplicationStore((s) => s.watch)
  const unwatch = useReplicationStore((s) => s.unwatch)
  const hosts = useDataStore((s) => s.hosts)
  const tunnels = useDataStore((s) => s.tunnels)

  const [selectedId, setSelectedId] = useState(() => localStorage.getItem(LS_PAIR) ?? '')
  const [tab, setTab] = useState<Tab>(() => readLs(LS_TAB, TABS, 'status'))
  const [editing, setEditing] = useState<{ id: string | null } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Ngưỡng cảnh báo — để màu cam / đường ngưỡng trên trang dùng đúng con số của cảnh báo nền
  const [alertSettings, setAlertSettings] = useState<ReplSettingsDto | null>(null)
  const [testing, setTesting] = useState(false)
  const [compareReplica, setCompareReplica] = useState('')
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!loaded) void loadPairs()
  }, [loaded, loadPairs])

  // Đọc lại mỗi lần đóng hộp ngưỡng (user vừa có thể đổi). Lỗi thì giữ null → về mặc định 60s.
  useEffect(() => {
    if (settingsOpen) return
    let alive = true
    window.infra.replication
      .getSettings()
      .then((s) => alive && setAlertSettings(s))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [settingsOpen])

  // "12 giây trước" phải tự nhảy; tab ẩn thì thôi
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(id)
  }, [active])

  // Cụm đã chọn bị xoá (hoặc lần đầu mở) → chọn cụm đầu danh sách
  useEffect(() => {
    if (pairs.length === 0) return
    if (!pairs.some((p) => p.id === selectedId)) setSelectedId(pairs[0]!.id)
  }, [pairs, selectedId])

  const pair = pairs.find((p) => p.id === selectedId) ?? null
  const rt = pair ? runtime[pair.id] : undefined
  const lagWarnSec = replLagWarnSec(alertSettings, pair?.id ?? null)
  const summary = pair ? pairSummary(pair, rt, alertSettings) : null
  const masterLabel = pair
    ? (pair.masterHostId && hosts.find((h) => h.id === pair.masterHostId)?.label) || (pair.masterTunnelId && tunnels.find((x) => x.id === pair.masterTunnelId)?.label) || pair.name
    : ''
  const compareId = pair?.replicas.some((r) => r.id === compareReplica) ? compareReplica : (pair?.replicas[0]?.id ?? '')

  const pick = (id: string): void => {
    setSelectedId(id)
    writeLs(LS_PAIR, id)
  }
  const pickTab = (k: Tab): void => {
    setTab(k)
    writeLs(LS_TAB, k)
  }
  const test = async (): Promise<void> => {
    if (!pair) return
    setTesting(true)
    try {
      const res = await window.infra.replication.testPair(pair.id)
      useToastsStore.getState().push(res.message, res.ok ? 'info' : 'error')
    } catch (err) {
      useToastsStore.getState().push(errorMessage(err))
    } finally {
      setTesting(false)
    }
  }

  const pairItems: PickItem[] = pairs.map((p) => {
    const s = pairSummary(p, runtime[p.id], alertSettings)
    return { id: p.id, label: p.name, sub: t('rp.pairSub', { n: p.replicas.length, state: t(OVERALL_KEY[s.overall]) }), dot: OVERALL_COLOR[s.overall] }
  })
  const replicaItems: PickItem[] = (pair?.replicas ?? []).map((r) => {
    const snap = rt?.replicas[r.id]?.snapshot ?? null
    return { id: r.id, label: r.label || snap?.sample.replicaLabel || hosts.find((h) => h.id === r.hostId)?.label || r.hostId, dot: BUCKET_COLOR[replicaBucket(snap, lagWarnSec)] }
  })

  const watching = rt?.watching ?? false
  const overallTone = summary ? OVERALL_COLOR[summary.overall] : 'var(--c-subtle)'

  const header = (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <span className="um-hero-icon flex size-12 shrink-0 items-center justify-center rounded-xl">
        <DatabaseIcon size={28} />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-content text-lg leading-tight font-semibold">{t('rp.title')}</h2>
        <p className="text-muted truncate text-xs">{t('rp.subtitle')}</p>
      </div>
      {pair && summary && (
        <div className="flex flex-col items-end gap-0.5">
          <span className="um-pill inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-medium" style={{ '--tone': overallTone } as CSSProperties}>
            <span className={`size-2 rounded-full ${summary.overall === 'broken' ? 'animate-pulse' : ''}`} style={{ background: overallTone }} />
            {t(OVERALL_KEY[summary.overall])}
          </span>
          {summary.lastTs ? <span className="text-subtle text-[11px] tabular-nums">{t('rp.updated', { time: new Date(summary.lastTs).toLocaleTimeString() })}</span> : null}
        </div>
      )}
      {pair && (
        // Nút chính DUY NHẤT của trang: chưa đo thì nhấp nháy viền để người mới biết bấm vào đâu
        <button
          type="button"
          className="rp-measure flex h-14 cursor-pointer items-center gap-3 rounded-2xl pr-6 pl-3.5 text-lg font-semibold text-white disabled:cursor-wait"
          data-attention={summary?.overall === 'unmeasured' && !rt?.busy ? '' : undefined}
          disabled={rt?.busy}
          onClick={() => void pollNow(pair.id)}
        >
          <RadarIcon size={36} busy={rt?.busy} />
          {rt?.busy ? t('rp.measuringBtn') : t('rp.measureNow')}
        </button>
      )}
      <PickMenu
        className="ui-btn ui-btn-default border-edge-strong text-content hover:bg-hover flex h-12 cursor-pointer items-center gap-2 rounded-xl border px-4 text-sm font-medium"
        button={
          <>
            <DIcon name="stack" size={17} />
            {t('rp.actions')}
            <DIcon name="chevron" size={12} className="rotate-90" />
          </>
        }
        align="right"
        width={230}
        items={[
          { id: 'add', label: t('rp.addPair'), icon: 'plus' },
          ...(pair
            ? [
                { id: 'edit', label: t('rp.editPair'), icon: 'list' as DIconName },
                { id: 'test', label: t('repl.testConn'), icon: 'play' as DIconName, disabled: testing }
              ]
            : []),
          { id: 'settings', label: t('rp.alertSettings'), icon: 'alert', divider: true },
          ...(pair ? [{ id: 'delete', label: t('rp.deletePair'), icon: 'stop' as DIconName, danger: true, divider: true }] : [])
        ]}
        onPick={(id) => {
          if (id === 'add') setEditing({ id: null })
          else if (id === 'edit' && pair) setEditing({ id: pair.id })
          else if (id === 'test') void test()
          else if (id === 'settings') setSettingsOpen(true)
          else if (id === 'delete' && pair) setConfirmDelete(pair.id)
        }}
      />
    </div>
  )

  return (
    <ModalOrPanel embedded title={t('repl.title')}>
      <div className="rp-page mx-auto w-full max-w-[1680px]">
        {header}

        {pair && (
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <PickMenu
              className="rp-pair flex h-9 max-w-80 min-w-60 cursor-pointer items-center gap-2.5 rounded-lg px-3 text-left"
              button={
                <>
                  <span className="size-2 shrink-0 rounded-full" style={{ background: overallTone }} />
                  <span className="min-w-0 flex-1">
                    <span className="text-content block truncate text-[13px] font-semibold">{pair.name}</span>
                  </span>
                  <span className="text-subtle shrink-0 text-[11px]">{t('rp.replicaCount', { n: pair.replicas.length })}</span>
                  <DIcon name="chevron" size={12} className="text-subtle rotate-90" />
                </>
              }
              items={pairItems}
              value={pair.id}
              width={300}
              onPick={pick}
            />
            <Button className="!py-1.5 !text-xs" onClick={() => setEditing({ id: null })}>
              <span className="inline-flex items-center gap-1.5">
                <DIcon name="plus" size={13} />
                {t('rp.addPair')}
              </span>
            </Button>
            <Button className="!py-1.5 !text-xs" onClick={() => setEditing({ id: pair.id })}>
              <span className="inline-flex items-center gap-1.5">
                <DIcon name="list" size={13} />
                {t('repl.edit')}
              </span>
            </Button>
            <Button className="!py-1.5 !text-xs" disabled={testing} onClick={() => void test()}>
              <span className="inline-flex items-center gap-1.5">
                <DIcon name="play" size={12} className={testing ? 'animate-pulse' : ''} />
                {testing ? '…' : t('repl.testConn')}
              </span>
            </Button>
            <label className="text-muted ml-1 flex shrink-0 cursor-pointer items-center gap-1.5 text-xs select-none" title={t('rp.watchTip')}>
              <input type="checkbox" className="accent-accent" checked={watching} onChange={(e) => (e.target.checked ? void watch(pair.id) : unwatch(pair.id))} />
              {t('repl.watch')}
            </label>
            <span className="flex-1" />
            <div className="flex flex-wrap gap-1.5" role="tablist">
              {TABS.map((k) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className="rp-tab inline-flex cursor-pointer items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-medium" onClick={() => pickTab(k)}>
                  <DIcon name={TAB_META[k].icon} size={14} />
                  {t(TAB_META[k].key)}
                </button>
              ))}
            </div>
          </div>
        )}

        {error && <p className="text-danger mb-3 text-xs">{error}</p>}

        {loaded && pairs.length === 0 && (
          <div className="ui-card flex flex-col items-center gap-3 px-6 py-14 text-center">
            <span className="um-hero-icon flex size-14 items-center justify-center rounded-2xl">
              <DatabaseIcon size={30} />
            </span>
            <p className="text-content text-sm font-semibold">{t('rp.emptyTitle')}</p>
            <p className="text-muted max-w-md text-xs leading-relaxed">{t('rp.emptyBody')}</p>
            <Button variant="primary" className="!text-xs" onClick={() => setEditing({ id: null })}>
              + {t('rp.addPair')}
            </Button>
          </div>
        )}

        {pair && tab === 'status' && <ReplStatusView key={pair.id} pair={pair} runtime={rt} lagWarnSec={lagWarnSec} masterLabel={masterLabel} now={now} onOpenCompare={() => pickTab('compare')} onOpenHistory={() => pickTab('history')} />}
        {pair && tab === 'compare' && <ReplCompareView key={pair.id} pairId={pair.id} replicaId={compareId} replicaItems={replicaItems} onReplica={setCompareReplica} />}
        {pair && tab === 'history' && <ReplHistoryView key={pair.id} pairId={pair.id} pairName={pair.name} />}

        <p className="text-subtle mt-4 text-[10.5px] leading-relaxed">{t('repl.footNote')}</p>
      </div>

      {editing && <ReplicationPairEditor pair={editing.id ? (pairs.find((p) => p.id === editing.id) ?? null) : null} onClose={() => setEditing(null)} />}
      {settingsOpen && <ReplicationSettingsModal onClose={() => setSettingsOpen(false)} />}
      {confirmDelete && (
        <ConfirmModal
          title={t('rp.deletePair')}
          message={t('rp.deleteConfirm', { name: pairs.find((p) => p.id === confirmDelete)?.name ?? '' })}
          onConfirm={() => {
            const id = confirmDelete
            setConfirmDelete(null)
            void deletePair(id)
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </ModalOrPanel>
  )
}
