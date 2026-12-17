import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import {
  INV_WARN,
  WS_OPEN_QUIET_MAX,
  WS_SORTS,
  hostIdsFromTabs,
  inventoryChips,
  inventoryHealth,
  inventoryRole,
  sortWorkspaces,
  workspaceMonitorState,
  workspaceStats,
  hostTagsMatch,
  type HostDto,
  type InvHealth,
  type InvRole,
  type InvStatus,
  type WsMonitorState,
  type WsSort,
  type WsStats
} from '@infra/shared'
import { useDataStore } from '../stores/data'
import { useInventoryStore } from '../stores/inventory'
import { useMonitorStore } from '../stores/monitor'
import { useTabsStore, type WorkspaceTab } from '../stores/tabs'
import { useToastsStore } from '../stores/toasts'
import { useWorkspacesStore, type Workspace } from '../stores/workspaces'
import { Button, ConfirmModal, Field, Modal, ModalOrPanel, Select, TextArea, TextInput } from './ui'
import { RoleIcon, ServerArt } from './inventory/ServerArt'
import { useT } from '../i18n'
import type { I18nKey } from '../i18n/dict'

type T = ReturnType<typeof useT>

const LS_VIEW = 'ws.view'
const LS_SORT = 'ws.sort'
const LS_INTRO = 'ws.intro'
const LS_SEL = 'ws.sel'
/** Thẻ hiện chừng này ô server, còn lại gộp thành "+N". */
const CARD_HOSTS = 5
/** Panel chi tiết hiện chừng này server trước "Xem tất cả". */
const DETAIL_HOSTS = 6
/** Trạng thái tính lại theo nhịp này (mốc "vừa thu" / "số đo cũ" phụ thuộc giờ hiện tại). */
const TICK_MS = 30_000

const STATUS_TONE: Record<InvStatus, string> = {
  online: 'var(--c-success)',
  warning: 'var(--c-warning)',
  offline: 'var(--c-danger)',
  stale: 'var(--c-muted)',
  none: 'var(--c-subtle)'
}
const STATUS_KEY: Record<'online' | 'warning' | 'offline' | 'unknown', I18nKey> = {
  online: 'ws.st.online',
  warning: 'ws.st.warning',
  offline: 'ws.st.offline',
  unknown: 'ws.st.unknown'
}
const SORT_KEY: Record<WsSort, I18nKey> = { newest: 'ws.sort.newest', name: 'ws.sort.name', servers: 'ws.sort.servers' }

/** Một server của nhóm, tính sẵn trạng thái — cùng cách tính với trang Inventory. */
interface Member {
  host: HostDto
  health: InvHealth
  role: InvRole
  addr: string
  cores: number | null
  memTotalMb: number | null
  diskTotalMb: number | null
}

interface Row {
  ws: Workspace
  members: Member[]
  /** Server đã bị xoá khỏi danh sách host (hoặc không còn là SSH). */
  gone: number
  stats: WsStats
  mon: WsMonitorState
  monCount: number
}

function layoutSummary(tabs: WorkspaceTab[], t: T): string {
  const panes = tabs.reduce((n, tab) => n + (tab.kind === 'terminal' ? tab.panes.length : 0), 0)
  const sftp = tabs.filter((tab) => tab.kind === 'sftp').length
  const parts = [t('ws.summaryTabs', { n: tabs.length }), t('ws.summaryPanes', { n: panes })]
  if (sftp > 0) parts.push(t('ws.summarySftp', { n: sftp }))
  return parts.join(' · ')
}

/**
 * Workspaces — mỗi workspace là một NHÓM MÁY CHỦ đặt tên: danh sách server, mô tả, bố cục tab
 * tuỳ chọn. Thẻ của nhóm cho thấy tình trạng (Online / Cảnh báo / Offline), CPU · RAM · đĩa trung
 * bình và nút Mở; panel bên phải là chi tiết nhóm đang chọn với danh sách server.
 *
 * Số đo lấy từ Monitoring nếu máy đang được giám sát, không thì từ lần thu Inventory gần nhất —
 * trang này không tự chạy lệnh nào lên server. "Giám sát cả nhóm" cộng các máy của nhóm vào
 * Monitoring (không thay tập đang theo dõi).
 */
export function WorkspacesPage({ active = true }: { active?: boolean }) {
  const t = useT()
  const workspaces = useWorkspacesStore((s) => s.workspaces)
  const wsApi = useWorkspacesStore.getState
  const allHosts = useDataStore((s) => s.hosts)
  const groups = useDataStore((s) => s.groups)
  const sshHosts = useMemo(() => allHosts.filter((h) => h.protocol === 'ssh'), [allHosts])
  const rows = useInventoryStore((s) => s.rows)
  const invLoaded = useInventoryStore((s) => s.loaded)
  const lastResults = useInventoryStore((s) => s.lastResults)
  const monActive = useMonitorStore((s) => s.active)
  const monData = useMonitorStore((s) => s.data)
  const openTabsCount = useTabsStore((s) => s.tabs.length)
  const openSsh = useTabsStore((s) => s.openSsh)
  const push = useToastsStore((s) => s.push)

  const [view, setView] = useState<'grid' | 'list'>(() => (localStorage.getItem(LS_VIEW) === 'list' ? 'list' : 'grid'))
  const [sort, setSort] = useState<WsSort>(() => {
    const v = localStorage.getItem(LS_SORT) as WsSort | null
    return v && WS_SORTS.includes(v) ? v : 'newest'
  })
  const [intro, setIntro] = useState(() => localStorage.getItem(LS_INTRO) !== '0')
  const [selId, setSelId] = useState<string | null>(() => localStorage.getItem(LS_SEL))
  const [name, setName] = useState('')
  const [editor, setEditor] = useState<{ id: string | null; name: string } | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<Workspace | null>(null)
  const [confirmOpen, setConfirmOpen] = useState<{ ws: Workspace; n: number } | null>(null)
  const [showAllHosts, setShowAllHosts] = useState(false)
  /** Người dùng đã bấm chọn một nhóm trong phiên này — khung hẹp chỉ chen chi tiết vào khi đó. */
  const [picked, setPicked] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!active) return
    if (!invLoaded) void useInventoryStore.getState().load()
    setNow(Date.now())
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS)
    return () => window.clearInterval(id)
  }, [active, invLoaded])

  useEffect(() => {
    if (!menuFor) return
    const close = (): void => setMenuFor(null)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menuFor])

  const members = useMemo(() => {
    const failed = new Set(lastResults.filter((r) => !r.ok).map((r) => r.hostId))
    const rowBy = new Map(rows.map((r) => [r.hostId, r]))
    const out = new Map<string, Member>()
    for (const host of sshHosts) {
      const row = rowBy.get(host.id) ?? null
      const facts = row?.facts ?? null
      const s = monActive ? (monData[host.id]?.sample ?? null) : null
      const health = inventoryHealth({
        facts,
        collectedAt: row?.collectedAt ?? null,
        failed: failed.has(host.id),
        live: s ? { ok: s.ok, ts: s.ts, cpuPct: s.cpuPct, load1: s.load1, cpuCount: s.cpuCount, memUsedPct: s.memUsedPct, diskUsedPct: s.diskUsedPct } : null,
        now
      })
      out.set(host.id, {
        host,
        health,
        role: facts ? inventoryRole(inventoryChips(facts)) : 'generic',
        addr: facts?.ipv4[0] ?? host.hostname,
        cores: s?.cpuCount ?? facts?.cpuCount ?? null,
        memTotalMb: facts?.memTotalMb ?? null,
        diskTotalMb: facts?.diskTotalMb ?? null
      })
    }
    return out
  }, [sshHosts, rows, lastResults, monActive, monData, now])

  const monitored = useMemo(() => new Set(monActive ? Object.keys(monData) : []), [monActive, monData])

  const list = useMemo<Row[]>(
    () =>
      sortWorkspaces(workspaces, sort).map((ws) => {
        const ms = ws.hostIds.map((id) => members.get(id)).filter((m): m is Member => !!m)
        const ids = ms.map((m) => m.host.id)
        return {
          ws,
          members: ms,
          gone: ws.hostIds.length - ms.length,
          stats: workspaceStats(
            ms.map((m) => ({
              status: m.health.status,
              cpu: m.health.cpu,
              cpuKind: m.health.cpuKind,
              mem: m.health.mem,
              disk: m.health.disk,
              cores: m.cores,
              memTotalMb: m.memTotalMb,
              diskTotalMb: m.diskTotalMb
            }))
          ),
          mon: workspaceMonitorState(ids, monitored),
          monCount: ids.filter((id) => monitored.has(id)).length
        }
      }),
    [workspaces, sort, members, monitored]
  )

  const sel = list.find((r) => r.ws.id === selId) ?? list[0] ?? null
  const select = (id: string): void => {
    setSelId(id)
    localStorage.setItem(LS_SEL, id)
    setShowAllHosts(false)
    setPicked(true)
  }

  // ───────── hành động ─────────
  const create = (): void => setEditor({ id: null, name: name.trim() })
  const openWs = (r: Row): void => {
    if (r.ws.tabs.length > 0) return wsApi().open(r.ws.id)
    if (r.members.length === 0) return push(t('ws.noSsh'))
    if (r.members.length > WS_OPEN_QUIET_MAX) return setConfirmOpen({ ws: r.ws, n: r.members.length })
    wsApi().open(r.ws.id)
  }
  const toggleMonitor = (r: Row): void => void wsApi().setMonitoring(r.ws.id, r.mon !== 'all')
  const saveLayout = (r: Row): void => {
    if (wsApi().saveLayout(r.ws.id)) push(t('ws.layoutSaved', { name: r.ws.name }), 'info')
    else push(t('ws.nothingToSave'))
  }

  const menu = (r: Row): ReactNode => {
    const item = (label: string, run: () => void, opts?: { danger?: boolean; disabled?: boolean; title?: string }) => (
      <button
        type="button"
        disabled={opts?.disabled}
        title={opts?.title}
        onClick={() => {
          setMenuFor(null)
          run()
        }}
        className={`hover:bg-hover block w-full cursor-pointer rounded px-2 py-1 text-left text-xs disabled:cursor-default disabled:opacity-45 ${opts?.danger ? 'text-danger' : 'text-content'}`}
      >
        {label}
      </button>
    )
    return (
      <div
        className="ui-menu border-edge bg-elevated absolute top-full right-0 z-30 mt-1 w-60 rounded border p-1 shadow-xl"
        onPointerDown={(ev) => ev.stopPropagation()}
        onClick={(ev) => ev.stopPropagation()}
      >
        {item(`◉ ${t(r.mon === 'all' ? 'ws.mon.stop' : 'ws.mon.start')}`, () => toggleMonitor(r), {
          disabled: r.members.length === 0,
          title: t(r.mon === 'all' ? 'ws.mon.stopTip' : 'ws.mon.tip')
        })}
        {item(`▦ ${t('ws.saveLayout')}`, () => saveLayout(r), { disabled: openTabsCount === 0 })}
        {r.ws.tabs.length > 0 && item(`⌫ ${t('ws.clearLayout')}`, () => wsApi().clearLayout(r.ws.id))}
        <div className="border-edge my-1 border-t" />
        {item(`✕ ${t('ws.deleteTitle')}`, () => setConfirmDelete(r.ws), { danger: true })}
      </div>
    )
  }

  const actions = (r: Row, compact = false): ReactNode => (
    <div className={`flex shrink-0 items-center gap-1.5 ${compact ? '' : '@4xl:flex-col @4xl:items-stretch'}`} onClick={(e) => e.stopPropagation()}>
      <Button
        variant="primary"
        className={compact ? '!px-2.5 !py-1 !text-xs' : '!px-4 !py-2'}
        title={r.ws.tabs.length > 0 ? t('ws.openTip') : t('ws.openPerServerTip')}
        data-act="open"
        onClick={() => openWs(r)}
      >
        <span className="inline-flex items-center justify-center gap-1.5">
          <Glyph name="play" size={compact ? 12 : 15} />
          {t('ws.open')}
        </span>
      </Button>
      <div className="flex items-center gap-1.5">
        <Button className={`${compact ? '!px-2 !py-1' : 'flex-1 !px-2 !py-1.5'} !text-xs`} title={t('ws.edit')} aria-label={t('ws.edit')} data-act="edit" onClick={() => setEditor({ id: r.ws.id, name: r.ws.name })}>
          <span className="inline-flex justify-center">
            <Glyph name="edit" size={15} />
          </span>
        </Button>
        <span className="relative">
          <Button
            className={`${compact ? '!px-2 !py-1' : '!px-2.5 !py-1.5'} !text-xs`}
            title={t('ws.more')}
            aria-label={t('ws.more')}
            aria-expanded={menuFor === r.ws.id}
            data-act="more"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setMenuFor(menuFor === r.ws.id ? null : r.ws.id)}
          >
            ⋯
          </Button>
          {menuFor === r.ws.id && menu(r)}
        </span>
      </div>
    </div>
  )

  // ───────── các khối ─────────
  const introBox = intro && (
    <section className="ws-intro ui-card relative mb-4 flex flex-wrap items-center gap-4 p-4 @4xl:flex-nowrap">
      <div className="shrink-0">
        <ServerArt role="app" lit size={110} />
      </div>
      <div className="min-w-56 flex-1">
        <h3 className="text-content mb-1 text-sm font-semibold">{t('ws.introTitle')}</h3>
        <p className="text-muted text-xs leading-relaxed">{t('ws.introBody')}</p>
      </div>
      <ul className="border-edge grid shrink-0 grid-cols-2 gap-x-4 gap-y-3 @4xl:grid-cols-4 @4xl:border-l @4xl:pl-4">
        {(['group', 'layout', 'monitor', 'switch'] as const).map((k) => (
          <li key={k} className="flex w-24 flex-col items-center gap-1.5 text-center">
            <span className="text-accent-fg">
              <Glyph name={k} size={22} />
            </span>
            <span className="text-muted text-[11px] leading-tight">{t(`ws.feat.${k}` as I18nKey)}</span>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className="text-subtle hover:text-content absolute top-2 right-2 cursor-pointer px-1 text-xs"
        title={t('ws.introHide')}
        aria-label={t('ws.introHide')}
        onClick={() => {
          setIntro(false)
          localStorage.setItem(LS_INTRO, '0')
        }}
      >
        ✕
      </button>
    </section>
  )

  const createBox = (
    <section className="mb-5">
      <h3 className="text-content mb-2 text-sm font-semibold">{t('ws.createTitle')}</h3>
      <div className="flex flex-wrap gap-2">
        <label className="ui-field border-edge bg-input focus-within:border-accent flex min-w-56 flex-1 items-center gap-2 rounded border px-2.5">
          <span className="text-subtle">
            <Glyph name="group" size={16} />
          </span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') create()
            }}
            placeholder={t('ws.namePlaceholder')}
            className="text-content placeholder-subtle min-w-0 flex-1 bg-transparent py-1.5 text-sm outline-none"
          />
        </label>
        <Button variant="primary" className="shrink-0" onClick={create}>
          + {t('ws.createBtn')}
        </Button>
      </div>
    </section>
  )

  const listHead = (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <h3 className="text-content min-w-0 flex-1 text-sm font-semibold">{t('ws.listTitle', { n: workspaces.length })}</h3>
      <div className="ui-seg border-edge-strong flex shrink-0 overflow-hidden rounded border text-xs" role="group">
        {(['grid', 'list'] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            title={t(v === 'grid' ? 'ws.viewGrid' : 'ws.viewList')}
            aria-label={t(v === 'grid' ? 'ws.viewGrid' : 'ws.viewList')}
            className={`cursor-pointer px-2.5 py-1 ${view === v ? 'bg-accent-soft/60 text-accent-fg' : 'text-muted hover:bg-hover'}`}
            onClick={() => {
              setView(v)
              localStorage.setItem(LS_VIEW, v)
            }}
          >
            <Glyph name={v} size={15} />
          </button>
        ))}
      </div>
      <Select
        className="!w-52 !py-1 !text-xs"
        value={sort}
        onChange={(e) => {
          const v = e.target.value as WsSort
          setSort(v)
          localStorage.setItem(LS_SORT, v)
        }}
      >
        {WS_SORTS.map((s) => (
          <option key={s} value={s}>
            {t(SORT_KEY[s])}
          </option>
        ))}
      </Select>
    </div>
  )

  const detailFor = (compact: boolean): ReactNode => sel ? (
    <section className={`ws-detail ui-card overflow-hidden ${sel.mon === 'none' ? 'inv-role-web' : 'inv-role-app'}`}>
      <div className="ws-detail-art flex justify-center px-4 pt-3">
        <ServerArt role={sel.mon === 'none' ? 'web' : 'app'} lit={sel.stats.online + sel.stats.warning > 0} dim={sel.members.length === 0} size={compact ? 130 : 210} />
      </div>
      <div className="p-4 pt-1">
        <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-content min-w-0 flex-1 truncate text-lg font-semibold">{sel.ws.name}</h3>
          <MonBadge r={sel} t={t} />
        </div>
        <dl className="divide-edge/60 divide-y text-xs">
          <DRow icon="edit" k={t('ws.description')}>
            <span className={sel.ws.description ? 'text-content' : 'text-subtle'}>{sel.ws.description || t('ws.noDesc')}</span>
          </DRow>
          <DRow icon="group" k={t('ws.serverCount')}>
            <span className="text-content">{t('ws.servers', { n: sel.members.length })}</span>
          </DRow>
          <DRow icon="status" k={t('ws.statusLabel')}>
            <StatusLine r={sel} t={t} small />
          </DRow>
          <DRow icon="layout" k={t('ws.layout')}>
            <span className={sel.ws.tabs.length ? 'text-content' : 'text-subtle'}>{sel.ws.tabs.length ? layoutSummary(sel.ws.tabs, t) : t('ws.layoutNone')}</span>
          </DRow>
        </dl>
        {sel.gone > 0 && <p className="text-warning mt-2 text-[11px]">{t('ws.hostGone', { n: sel.gone })}</p>}

        <h4 className="text-content mt-4 mb-2 flex items-center gap-1.5 text-xs font-semibold" title={t('ws.res.tip')}>
          {t('ws.res.title')} <span className="text-subtle cursor-help font-normal">ⓘ</span>
          <span className="text-subtle ml-auto text-[10px] font-normal">
            {t('ws.res.measured', { n: Math.max(sel.stats.measured.cpu, sel.stats.measured.mem, sel.stats.measured.disk), total: sel.members.length })}
          </span>
        </h4>
        <div className="grid grid-cols-3 gap-2">
          <ResTile label={resLabel(sel.stats)} pct={sel.stats.cpu} bad={sel.stats.cpuKind === 'load' ? INV_WARN.load : INV_WARN.cpu} tip={resTip(sel.stats, t)} icon="cpu" />
          <ResTile label="RAM" pct={sel.stats.mem} bad={INV_WARN.mem} icon="mem" />
          <ResTile label={t('ws.disk')} pct={sel.stats.disk} bad={INV_WARN.disk} icon="disk" />
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          <Button className="!px-2.5 !py-1 !text-xs" disabled={sel.members.length === 0} title={t(sel.mon === 'all' ? 'ws.mon.stopTip' : 'ws.mon.tip')} onClick={() => toggleMonitor(sel)}>
            ◉ {t(sel.mon === 'all' ? 'ws.mon.stop' : 'ws.mon.start')}
          </Button>
          <Button className="inline-flex items-center gap-1.5 !px-2.5 !py-1 !text-xs" onClick={() => setEditor({ id: sel.ws.id, name: sel.ws.name })}>
            <Glyph name="edit" size={13} /> {t('ws.edit')}
          </Button>
        </div>

        <div className="mt-4 mb-1.5 flex items-center gap-2">
          <h4 className="text-content flex-1 text-xs font-semibold">{t('ws.serverList', { n: sel.members.length })}</h4>
          {sel.members.length > DETAIL_HOSTS && (
            <button type="button" className="text-accent-fg cursor-pointer text-[11px] hover:underline" onClick={() => setShowAllHosts((v) => !v)}>
              {showAllHosts ? t('ws.showLess') : `${t('ws.showAll')} →`}
            </button>
          )}
        </div>
        {sel.members.length === 0 ? (
          <p className="text-subtle py-3 text-center text-[11px]">{t('ws.noServers')}</p>
        ) : (
          <ul className="border-edge divide-edge/60 divide-y rounded border">
            {(showAllHosts ? sel.members : sel.members.slice(0, DETAIL_HOSTS)).map((m) => (
              <li key={m.host.id} className="flex min-w-0 items-center gap-2 px-2.5 py-1.5 text-xs">
                <RoleIcon role={m.role} />
                <span className="text-content min-w-0 flex-1 truncate font-medium" title={m.host.label}>
                  {m.host.label}
                </span>
                <span className="text-subtle hidden max-w-32 truncate font-mono text-[11px] @6xl:inline" title={m.addr}>
                  {m.addr}
                </span>
                <StatusDot s={m.health.status} t={t} />
                <button
                  type="button"
                  className="text-subtle hover:text-content shrink-0 cursor-pointer px-0.5"
                  title={t('ws.openTerminal', { host: m.host.label })}
                  aria-label={t('ws.openTerminal', { host: m.host.label })}
                  onClick={() => void openSsh(m.host.id)}
                >
                  ↗
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  ) : (
    <section className="ui-card text-subtle p-6 text-center text-xs">{t('ws.pick')}</section>
  )
  /** Khung hẹp (cột phải rơi xuống cuối trang): chi tiết chen ngay sau thứ vừa bấm, chỉ khi đã bấm. */
  const inlineDetail = picked && sel ? <div className="@6xl:hidden">{detailFor(true)}</div> : null

  const cards = (
    <div className="space-y-3">
      {list.map((r) => (
        <Fragment key={r.ws.id}>
        <article
          className={`ws-card ui-card relative flex cursor-pointer flex-wrap items-center gap-4 p-4 @4xl:flex-nowrap ${r.mon === 'none' ? 'inv-role-web' : 'inv-role-app'}`}
          data-sel={sel?.ws.id === r.ws.id || undefined}
          onClick={() => select(r.ws.id)}
        >
          <div className="shrink-0">
            <ServerArt role={r.mon === 'none' ? 'web' : 'app'} lit={r.stats.online + r.stats.warning > 0} dim={r.members.length === 0} size={132} />
          </div>
          <div className="min-w-56 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h4 className="text-content truncate text-base font-semibold">{r.ws.name}</h4>
              <MonBadge r={r} t={t} />
            </div>
            <p className="text-subtle mt-0.5 line-clamp-2 text-xs" title={r.ws.description || undefined}>
              {r.ws.description || t('ws.noDesc')}
            </p>
            <div className="mt-2">
              <StatusLine r={r} t={t} />
            </div>
            <HostStrip r={r} />
          </div>
          <div className="border-edge grid w-full shrink-0 grid-cols-3 gap-3 @4xl:w-64 @4xl:border-l @4xl:pl-4">
            <Res label={resLabel(r.stats)} pct={r.stats.cpu} bad={r.stats.cpuKind === 'load' ? INV_WARN.load : INV_WARN.cpu} tip={resTip(r.stats, t)} icon="cpu" />
            <Res label="RAM" pct={r.stats.mem} bad={INV_WARN.mem} icon="mem" />
            <Res label={t('ws.disk')} pct={r.stats.disk} bad={INV_WARN.disk} icon="disk" />
          </div>
          {actions(r)}
        </article>
        {sel?.ws.id === r.ws.id && inlineDetail}
        </Fragment>
      ))}
    </div>
  )

  const table = (
    <>
    {inlineDetail && <div className="mb-3">{inlineDetail}</div>}
    <div className="border-edge overflow-x-auto rounded border">
      <table className="w-full min-w-[720px] text-xs">
        <thead className="bg-panel text-subtle text-left text-[10px] tracking-wider uppercase">
          <tr>
            <th className="px-3 py-2 font-medium">{t('ws.colName')}</th>
            <th className="px-2 py-2 text-right font-medium whitespace-nowrap">{t('ws.serverCount')}</th>
            <th className="px-2 py-2 font-medium">{t('ws.statusLabel')}</th>
            <th className="px-2 py-2 text-right font-medium">CPU</th>
            <th className="px-2 py-2 text-right font-medium">RAM</th>
            <th className="px-2 py-2 text-right font-medium">{t('ws.disk')}</th>
            <th className="px-2 py-2" />
          </tr>
        </thead>
        <tbody className="divide-edge/50 divide-y">
          {list.map((r) => (
            <tr key={r.ws.id} className="proc-row hover:bg-hover cursor-pointer" data-sel={sel?.ws.id === r.ws.id || undefined} onClick={() => select(r.ws.id)}>
              <td className="max-w-72 px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-content truncate font-medium">{r.ws.name}</span>
                  <MonBadge r={r} t={t} />
                </div>
                {r.ws.description && <div className="text-subtle truncate text-[11px]">{r.ws.description}</div>}
              </td>
              <td className="text-muted px-2 py-2 text-right tabular-nums">{r.members.length}</td>
              <td className="px-2 py-2">
                <StatusLine r={r} t={t} small />
              </td>
              <td className="px-2 py-2 text-right tabular-nums" title={resTip(r.stats, t)}>
                <Pct pct={r.stats.cpu} bad={r.stats.cpuKind === 'load' ? INV_WARN.load : INV_WARN.cpu} />
              </td>
              <td className="px-2 py-2 text-right tabular-nums">
                <Pct pct={r.stats.mem} bad={INV_WARN.mem} />
              </td>
              <td className="px-2 py-2 text-right tabular-nums">
                <Pct pct={r.stats.disk} bad={INV_WARN.disk} />
              </td>
              <td className="px-2 py-2">{actions(r, true)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  )


  return (
    <ModalOrPanel embedded title={t('ws.title')}>
      <div className="w-full">
        <div className="mb-4 flex items-start gap-3">
          <span className="bg-accent-soft text-accent-fg flex size-11 shrink-0 items-center justify-center rounded-xl" aria-hidden>
            <Glyph name="group" size={24} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-content text-lg font-semibold">{t('ws.title')}</h2>
            <p className="text-subtle text-xs">{t('ws.subtitle')}</p>
          </div>
        </div>

        <div className={`grid gap-4 ${list.length > 0 ? '@6xl:grid-cols-[minmax(0,1fr)_23rem]' : ''}`}>
          <div className="min-w-0">
            {introBox}
            {createBox}
            {/* Khung hẹp: cột phải rơi xuống cuối trang — chi tiết hiện ngay trên danh sách */}
            {listHead}
            {list.length === 0 ? <p className="ui-card text-subtle p-6 text-center text-xs leading-relaxed">{t('ws.empty')}</p> : view === 'grid' ? cards : table}
          </div>
          {list.length > 0 && <div className="hidden min-w-0 @6xl:sticky @6xl:top-0 @6xl:block @6xl:self-start">{detailFor(false)}</div>}
        </div>

        <p className="ui-card text-muted mt-5 flex items-start gap-2 px-3 py-2 text-[11px] leading-relaxed">
          <span className="text-accent-fg">ⓘ</span>
          <span>{t('ws.hint')}</span>
        </p>
      </div>

      {editor && (
        <WorkspaceEditor
          t={t}
          ws={editor.id ? (workspaces.find((w) => w.id === editor.id) ?? null) : null}
          initialName={editor.name}
          hosts={sshHosts}
          groups={groups}
          onCancel={() => setEditor(null)}
          onSave={(v) => {
            if (editor.id) wsApi().update(editor.id, v)
            else {
              const ws = wsApi().create(v)
              select(ws.id)
              setName('')
              push(t('ws.created', { name: ws.name }), 'info')
            }
            setEditor(null)
          }}
        />
      )}
      {confirmDelete && (
        <ConfirmModal
          title={t('ws.deleteTitle')}
          message={t('ws.deleteConfirm', { name: confirmDelete.name })}
          onConfirm={() => {
            wsApi().remove(confirmDelete.id)
            setConfirmDelete(null)
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
      {confirmOpen && (
        <ConfirmModal
          title={t('ws.openManyTitle', { n: confirmOpen.n })}
          message={t('ws.openManyMsg', { name: confirmOpen.ws.name, n: confirmOpen.n })}
          confirmLabel={t('ws.openManyBtn', { n: confirmOpen.n })}
          tone="primary"
          onConfirm={() => {
            wsApi().open(confirmOpen.ws.id)
            setConfirmOpen(null)
          }}
          onCancel={() => setConfirmOpen(null)}
        />
      )}
    </ModalOrPanel>
  )
}

function resLabel(s: WsStats): string {
  return s.cpuKind === 'load' ? 'Load' : 'CPU'
}
function resTip(s: WsStats, t: T): string | undefined {
  return s.cpuKind === 'load' ? t('ws.res.loadTip') : s.cpuKind === 'mixed' ? t('ws.res.mixedTip') : undefined
}
const levelOf = (pct: number | null, bad: number): 'bad' | 'warn' | undefined =>
  pct === null ? undefined : pct >= bad ? 'bad' : pct >= 75 ? 'warn' : undefined

function Pct({ pct, bad }: { pct: number | null; bad: number }) {
  const lv = levelOf(pct, bad)
  return <span className={lv === 'bad' ? 'text-danger' : lv === 'warn' ? 'text-warning' : 'text-content'}>{pct === null ? '–' : `${Math.round(pct)}%`}</span>
}

function MonBadge({ r, t }: { r: Row; t: T }) {
  const tone = r.mon === 'all' ? 'var(--c-success)' : r.mon === 'some' ? 'var(--c-warning)' : 'var(--c-muted)'
  const text = r.mon === 'all' ? t('ws.mon.all') : r.mon === 'some' ? t('ws.mon.some', { n: r.monCount, total: r.members.length }) : t('ws.mon.none')
  return (
    <span className="ui-status inline-flex shrink-0 items-center gap-1 px-2 py-px text-[10px] whitespace-nowrap" style={{ '--tone': tone } as CSSProperties}>
      {r.mon === 'none' ? <span aria-hidden>Ⅱ</span> : <span className="size-1.5 rounded-full" style={{ background: tone }} />}
      {text}
    </span>
  )
}

/** "☰ 12 server · ● 10 Online · ▲ 1 Cảnh báo · ✕ 1 Offline" (+ "? n Chưa rõ" khi có). */
function StatusLine({ r, t, small }: { r: Row; t: T; small?: boolean }) {
  const s = r.stats
  const item = (k: 'online' | 'warning' | 'offline' | 'unknown', n: number, mark: ReactNode, tone: string, tip?: string) => (
    <span key={k} className="inline-flex items-center gap-1 whitespace-nowrap" title={tip}>
      <span style={{ color: tone }} aria-hidden>
        {mark}
      </span>
      <span className={n > 0 ? 'text-content' : 'text-subtle'}>
        {n} {t(STATUS_KEY[k])}
      </span>
    </span>
  )
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${small ? 'text-[11px]' : 'text-xs'}`}>
      {!small && (
        <span className="text-content inline-flex items-center gap-1.5 whitespace-nowrap">
          <Glyph name="list" size={14} /> {t('ws.servers', { n: r.members.length })}
        </span>
      )}
      {item('online', s.online, '●', STATUS_TONE.online)}
      {item('warning', s.warning, '▲', STATUS_TONE.warning)}
      {item('offline', s.offline, '✕', STATUS_TONE.offline)}
      {s.unknown > 0 && item('unknown', s.unknown, '?', 'var(--c-muted)', t('ws.st.unknownTip'))}
    </div>
  )
}

/** Hàng ô server nhỏ trên thẻ: màu theo vai trò, chấm trạng thái ở góc; quá CARD_HOSTS thì "+N". */
function HostStrip({ r }: { r: Row }) {
  if (r.members.length === 0) return null
  const head = r.members.slice(0, CARD_HOSTS)
  const rest = r.members.length - head.length
  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {head.map((m) => (
        <span key={m.host.id} className={`ws-host inv-role-${m.role} relative flex size-9 items-center justify-center rounded-lg`} title={`${m.host.label} · ${m.addr}`}>
          <RoleIcon role={m.role} />
          <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2 ring-[var(--c-panel)]" style={{ background: STATUS_TONE[m.health.status] }} />
        </span>
      ))}
      {rest > 0 && <span className="ws-host text-muted flex h-9 min-w-9 items-center justify-center rounded-lg px-1.5 text-xs font-semibold tabular-nums">+{rest}</span>}
    </div>
  )
}

function StatusDot({ s, t }: { s: InvStatus; t: T }) {
  const k = s === 'stale' || s === 'none' ? 'unknown' : s
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] whitespace-nowrap" style={{ color: STATUS_TONE[s] }}>
      <span className="size-1.5 rounded-full" style={{ background: STATUS_TONE[s] }} />
      {t(STATUS_KEY[k])}
    </span>
  )
}

type ResIcon = 'cpu' | 'mem' | 'disk'
function Res({ label, pct, bad, tip, icon }: { label: string; pct: number | null; bad: number; tip?: string; icon: ResIcon }) {
  const lv = levelOf(pct, bad)
  return (
    <div className="flex min-w-0 items-center gap-2" title={tip}>
      <span className="text-accent-fg shrink-0">
        <Glyph name={icon} size={20} />
      </span>
      <div className="min-w-0">
        <div className="text-subtle truncate text-[10px]">{label}</div>
        <div className="text-sm leading-tight font-semibold tabular-nums">
          <Pct pct={pct} bad={bad} />
        </div>
        <span className="inv-bar mt-1 block h-1 w-10 overflow-hidden rounded-full" data-level={lv}>
          <span className="block h-full rounded-full" style={{ width: `${Math.min(pct ?? 0, 100)}%` }} />
        </span>
      </div>
    </div>
  )
}

function ResTile({ label, pct, bad, tip, icon }: { label: string; pct: number | null; bad: number; tip?: string; icon: ResIcon }) {
  const lv = levelOf(pct, bad)
  return (
    <div className="border-edge bg-input/40 min-w-0 rounded-lg border px-2.5 py-2" title={tip}>
      <div className="flex items-center gap-1.5">
        <span className="text-accent-fg shrink-0">
          <Glyph name={icon} size={16} />
        </span>
        <span className="text-subtle truncate text-[10px]">{label}</span>
      </div>
      <div className="mt-1 text-sm leading-tight font-semibold tabular-nums">
        <Pct pct={pct} bad={bad} />
      </div>
      <span className="inv-bar mt-1.5 block h-1.5 overflow-hidden rounded-full" data-level={lv}>
        <span className="block h-full rounded-full" style={{ width: `${Math.min(pct ?? 0, 100)}%` }} />
      </span>
    </div>
  )
}

function DRow({ icon, k, children }: { icon: GlyphName; k: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] items-start gap-2 py-2">
      <dt className="text-muted flex items-center gap-1.5">
        <span className="text-subtle shrink-0">
          <Glyph name={icon} size={14} />
        </span>
        <span className="truncate">{k}</span>
      </dt>
      <dd className="min-w-0 text-right leading-relaxed [&>div]:justify-end">{children}</dd>
    </div>
  )
}

type GlyphName = 'group' | 'layout' | 'monitor' | 'switch' | 'grid' | 'list' | 'cpu' | 'mem' | 'disk' | 'edit' | 'status' | 'play'
function Glyph({ name, size = 18 }: { name: GlyphName; size?: number }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden>
      <g {...p}>
        {name === 'group' && <path d="m12 3 9 4.5-9 4.5-9-4.5ZM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5" />}
        {name === 'layout' && (
          <>
            <rect x={3} y={4} width={18} height={16} rx={2} />
            <path d="M3 9h18M10 9v11" />
          </>
        )}
        {name === 'monitor' && <path d="M4 7h10M4 12h16M4 17h7M17 4v6M8 9v6M14 14v6" />}
        {name === 'switch' && <path d="M13 2 4 14h7l-1 8 9-12h-7Z" />}
        {name === 'grid' && (
          <>
            <rect x={4} y={4} width={7} height={7} rx={1} />
            <rect x={13} y={4} width={7} height={7} rx={1} />
            <rect x={4} y={13} width={7} height={7} rx={1} />
            <rect x={13} y={13} width={7} height={7} rx={1} />
          </>
        )}
        {name === 'list' && <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />}
        {name === 'cpu' && (
          <>
            <rect x={6} y={6} width={12} height={12} rx={1.5} />
            <rect x={9.5} y={9.5} width={5} height={5} />
            <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
          </>
        )}
        {name === 'mem' && (
          <>
            <rect x={3} y={7} width={18} height={9} rx={1} />
            <path d="M7 10v3M11 10v3M15 10v3M5 16v2M19 16v2M9 16v2M13 16v2" />
          </>
        )}
        {name === 'disk' && (
          <>
            <path d="m12 3 8 4v10l-8 4-8-4V7Z" />
            <path d="m4 7 8 4 8-4M12 11v10" />
          </>
        )}
        {name === 'edit' && <path d="M4 20h4L19 9l-4-4L4 16ZM13.5 6.5l4 4" />}
        {name === 'play' && <path d="M8 5.5v13l10.5-6.5Z" fill="currentColor" />}
        {name === 'status' && (
          <>
            <circle cx={12} cy={12} r={8.5} />
            <path d="m8.5 12 2.5 2.5 4.5-5" />
          </>
        )}
      </g>
    </svg>
  )
}

/**
 * Hộp tạo / sửa workspace: tên, mô tả, chọn server (lọc theo tên, gom theo nhóm host). Tạo mới thì
 * chọn sẵn các server đang mở trong tab, và có ô lưu luôn các tab đó làm bố cục của nhóm.
 */
function WorkspaceEditor({
  t,
  ws,
  initialName,
  hosts,
  groups,
  onCancel,
  onSave
}: {
  t: T
  ws: Workspace | null
  initialName: string
  hosts: HostDto[]
  groups: { id: string; name: string }[]
  onCancel: () => void
  onSave: (v: { name: string; description: string; hostIds: string[]; withLayout: boolean }) => void
}) {
  const tabsInUse = useMemo(() => {
    const snap = useTabsStore.getState().snapshotWorkspace()
    const ids = new Set(hosts.map((h) => h.id))
    return { count: snap.length, hostIds: hostIdsFromTabs(snap).filter((id) => ids.has(id)) }
  }, [hosts])
  const [name, setName] = useState(ws?.name ?? initialName)
  const [desc, setDesc] = useState(ws?.description ?? '')
  const [picked, setPicked] = useState<Set<string>>(() => new Set(ws ? ws.hostIds : tabsInUse.hostIds))
  const [q, setQ] = useState('')
  const [withLayout, setWithLayout] = useState(!ws && tabsInUse.count > 0)

  const needle = q.trim().toLowerCase()
  const shown = hosts.filter((h) => !needle || h.label.toLowerCase().includes(needle) || h.hostname.toLowerCase().includes(needle) || hostTagsMatch(h, needle))
  const sections = [
    ...groups.map((g) => ({ id: g.id, name: g.name, hosts: shown.filter((h) => h.groupId === g.id) })),
    { id: '', name: t('ws.ungrouped'), hosts: shown.filter((h) => !h.groupId || !groups.some((g) => g.id === h.groupId)) }
  ].filter((s) => s.hosts.length > 0)
  const toggle = (id: string): void =>
    setPicked((cur) => {
      const next = new Set(cur)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  // Giữ thứ tự cũ cho server đã có, server mới nối theo thứ tự danh sách host
  const ordered = (): string[] => {
    const known = new Set(hosts.map((h) => h.id))
    const keep = (ws?.hostIds ?? []).filter((id) => picked.has(id) && known.has(id))
    return [...keep, ...hosts.map((h) => h.id).filter((id) => picked.has(id) && !keep.includes(id))]
  }
  const submit = (): void => onSave({ name, description: desc, hostIds: ordered(), withLayout })

  return (
    <Modal
      title={ws ? t('ws.edit') : t('ws.newTitle')}
      onClose={onCancel}
      closeOnBackdrop={false}
      width="w-[min(600px,92vw)]"
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={onCancel}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!name.trim()} onClick={submit}>
            {ws ? t('ws.save') : `+ ${t('ws.createBtn')}`}
          </Button>
        </div>
      }
    >
      <div className="w-full">
        <Field label={t('ws.name')}>
          <TextInput
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && name.trim()) submit()
            }}
            placeholder={t('ws.namePlaceholder')}
          />
        </Field>
        <Field label={t('ws.description')}>
          <TextArea rows={2} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={t('ws.descPlaceholder')} />
        </Field>

        <div className="text-muted mb-1 text-[11px] font-medium tracking-wide uppercase">{t('ws.pickServers', { n: picked.size })}</div>
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('ws.searchServers')}
            className="ui-field border-edge bg-input text-content placeholder-subtle focus:border-accent min-w-40 flex-1 rounded border px-2 py-1 text-xs outline-none"
          />
          {tabsInUse.hostIds.length > 0 && (
            <Button className="!px-2 !py-1 !text-[11px]" onClick={() => setPicked((cur) => new Set([...cur, ...tabsInUse.hostIds]))}>
              {t('ws.fromTabs', { n: tabsInUse.hostIds.length })}
            </Button>
          )}
          <Button className="!px-2 !py-1 !text-[11px]" disabled={shown.length === 0} onClick={() => setPicked((cur) => new Set([...cur, ...shown.map((h) => h.id)]))}>
            {t('ws.selectShown')}
          </Button>
          <Button className="!px-2 !py-1 !text-[11px]" disabled={picked.size === 0} onClick={() => setPicked(new Set())}>
            {t('ws.selectNone')}
          </Button>
        </div>
        <div className="border-edge max-h-72 overflow-y-auto rounded border">
          {sections.length === 0 && <p className="text-subtle px-3 py-4 text-center text-xs">{t('ws.noMatch')}</p>}
          {sections.map((s) => (
            <div key={s.id || '_none'}>
              <div className="bg-panel text-subtle sticky top-0 px-2.5 py-1 text-[10px] font-semibold tracking-wider uppercase">{s.name}</div>
              {s.hosts.map((h) => (
                <label key={h.id} className="hover:bg-hover flex cursor-pointer items-center gap-2 px-2.5 py-1 text-xs">
                  <input type="checkbox" className="accent-accent" checked={picked.has(h.id)} onChange={() => toggle(h.id)} />
                  <span className="text-content min-w-0 flex-1 truncate">{h.label}</span>
                  <span className="text-subtle max-w-48 truncate font-mono text-[11px]">{h.hostname}</span>
                </label>
              ))}
            </div>
          ))}
        </div>
        <p className="text-subtle mt-1.5 text-[10px]">{t('ws.onlySsh')}</p>
        {!ws && tabsInUse.count > 0 && (
          <label className="text-muted mt-3 flex cursor-pointer items-center gap-2 text-xs select-none">
            <input type="checkbox" className="accent-accent" checked={withLayout} onChange={(e) => setWithLayout(e.target.checked)} />
            {t('ws.withLayout', { n: tabsInUse.count })}
          </label>
        )}
      </div>
    </Modal>
  )
}
