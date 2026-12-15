import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  HTTP_RANGES,
  httpCheckGroups,
  httpCheckState,
  httpFleetTotals,
  type HttpCheckDto,
  type HttpCheckFilter,
  type HttpCheckInput,
  type HttpCheckRangeDto,
  type HttpRange
} from '@infra/shared'
import { useHttpChecksStore } from '../../stores/httpChecks'
import { useSettingsStore } from '../../stores/settings'
import { useToastsStore } from '../../stores/toasts'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { Button, ConfirmModal, ModalOrPanel } from '../ui'
import { DIcon, type DIconName } from '../docker/DockerArt'
import { UrlCheckDetail, StateBadge, DETAIL_TABS, type DetailTab } from './UrlCheckDetail'
import { UrlCheckForm } from './UrlCheckForm'
import { LOCALES, RANGE_LABEL, STATE_TONE, fmtMs, fmtPct, toInput, uptimeTone } from './umFormat'

const LS_RANGE = 'infra.urlMonitor.range'
const LS_SEL = 'infra.urlMonitor.selected'
const LS_TAB = 'infra.urlMonitor.tab'
const LS_COLLAPSED = 'infra.urlMonitor.collapsed'
const RANGES = Object.keys(HTTP_RANGES) as HttpRange[]
/** Cao ước lượng của menu ⋯ (5 mục + vạch ngăn) — đủ để biết có mở xuống được không. */
const MENU_H = 170
const FILTERS: readonly HttpCheckFilter[] = ['all', 'up', 'warn', 'down', 'paused']
const FILTER_LABEL: Record<HttpCheckFilter, I18nKey> = { all: 'um.fAll', up: 'um.sUp', warn: 'um.sWarn', down: 'um.sDown', paused: 'um.sPaused' }

function readLs<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const v = localStorage.getItem(key) as T | null
  return v && allowed.includes(v) ? v : fallback
}
function writeLs(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* chỉ mất phần ghi nhớ */
  }
}

/**
 * Theo dõi URL — trang trong tab: dải 6 ô số của cả danh sách trong khoảng đã chọn (24h / 7 ngày /
 * 30 ngày), cột danh sách gom theo nhóm (tìm + lọc theo trạng thái), cột chi tiết của URL đang chọn
 * với 5 tab (Tổng quan · Lịch sử · Kiểm tra · Cảnh báo · Cấu hình).
 *
 * Đo ở main (chạy cả khi vault khoá), kết quả ở `checks.db` 30 ngày. Khác uptime watcher (chỉ TCP):
 * ở đây nhìn mã HTTP, từ khoá trong trang, cert TLS, ngưỡng chậm, và `resolveIp` để hỏi thẳng từng
 * backend sau load balancer.
 */
export function UrlMonitorPage({ active = true }: { active?: boolean }) {
  const t = useT()
  const locale = LOCALES[useSettingsStore((s) => s.language)]
  const checks = useHttpChecksStore((s) => s.checks)
  const summaries = useHttpChecksStore((s) => s.summaries)
  const loaded = useHttpChecksStore((s) => s.loaded)
  const load = useHttpChecksStore((s) => s.load)
  const save = useHttpChecksStore((s) => s.save)
  const remove = useHttpChecksStore((s) => s.remove)
  const runNow = useHttpChecksStore((s) => s.runNow)
  const push = useToastsStore((s) => s.push)

  const [range, setRange] = useState<HttpRange>(() => readLs(LS_RANGE, RANGES, '24h'))
  const [tick, setTick] = useState(0)
  const [ranges, setRanges] = useState<Record<string, HttpCheckRangeDto>>({})
  const [rangeError, setRangeError] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<HttpCheckFilter>('all')
  const [filterOpen, setFilterOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(LS_COLLAPSED) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const [selId, setSelId] = useState<string | null>(() => localStorage.getItem(LS_SEL))
  const [tab, setTab] = useState<DetailTab>(() => readLs(LS_TAB, DETAIL_TABS, 'overview'))
  const [adding, setAdding] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<HttpCheckDto | null>(null)
  const [menu, setMenu] = useState<{ id: string; x: number; top: number; bottom: number } | null>(null)
  const filterBtn = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (!loaded) void load()
  }, [loaded, load])

  // Mốc đầu khoảng: tính lại mỗi phút và khi bấm làm mới — không tính theo từng lần render
  // (Date.now() đổi liên tục thì chi tiết nạp lại không ngừng).
  const sinceTs = useMemo(() => Date.now() - HTTP_RANGES[range], [range, tick])
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => setTick((n) => n + 1), 60_000)
    return () => clearInterval(id)
  }, [active])

  useEffect(() => {
    if (!active || !loaded) return
    let alive = true
    window.infra.httpChecks
      .range(sinceTs)
      .then((list) => {
        if (!alive) return
        setRanges(Object.fromEntries(list.map((r) => [r.checkId, r])))
        setRangeError(null)
      })
      .catch((e: unknown) => {
        if (alive) setRangeError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setRefreshing(false)
      })
    return () => {
      alive = false
    }
  }, [active, loaded, sinceTs, checks.length])

  useEffect(() => {
    if (!menu) return
    const close = (): void => setMenu(null)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  useEffect(() => {
    if (!filterOpen) return
    const close = (): void => setFilterOpen(false)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [filterOpen])

  const totals = useMemo(() => httpFleetTotals(checks, summaries, ranges), [checks, summaries, ranges])
  const groups = useMemo(() => httpCheckGroups(checks, summaries, query, filter), [checks, summaries, query, filter])
  const groupNames = useMemo(() => [...new Set(checks.map((c) => c.group.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [checks])
  const visible = groups.flatMap((g) => g.checks)
  const selected = checks.find((c) => c.id === selId) ?? null

  // Chưa chọn gì (lần đầu mở, URL đã chọn bị xoá) → chọn URL đầu danh sách
  useEffect(() => {
    if (!loaded || adding || selected || visible.length === 0) return
    setSelId(visible[0]!.id)
  }, [loaded, adding, selected, visible])

  const pickRange = (r: HttpRange): void => {
    setRange(r)
    writeLs(LS_RANGE, r)
  }
  const pick = (id: string): void => {
    setSelId(id)
    setAdding(false)
    writeLs(LS_SEL, id)
  }
  const pickTab = (k: DetailTab): void => {
    setTab(k)
    writeLs(LS_TAB, k)
  }
  const toggleGroup = (name: string): void => {
    const next = new Set(collapsed)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    setCollapsed(next)
    writeLs(LS_COLLAPSED, JSON.stringify([...next]))
  }
  const refresh = (): void => {
    setRefreshing(true)
    setTick((n) => n + 1)
  }
  const run = async (check: HttpCheckDto): Promise<void> => {
    setBusyId(check.id)
    try {
      const res = await runNow(check.id)
      if (!res) push(t('um.runFail'))
    } catch (e) {
      push(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId(null)
    }
  }
  const togglePause = async (check: HttpCheckDto): Promise<void> => {
    try {
      await save({ ...toInput(check), enabled: !check.enabled })
    } catch (e) {
      push(e instanceof Error ? e.message : String(e))
    }
  }
  const saveCheck = async (input: HttpCheckInput): Promise<void> => {
    const saved = await save(input)
    if (!input.id) {
      pick(saved.id)
      pickTab('overview')
    }
  }
  const openMenu = (id: string, el: HTMLElement): void => {
    const r = el.getBoundingClientRect()
    setMenu(menu?.id === id ? null : { id, x: r.right, top: r.top, bottom: r.bottom })
  }
  const menuCheck = menu ? checks.find((c) => c.id === menu.id) : undefined

  const header = (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <span className="um-hero-icon flex size-11 shrink-0 items-center justify-center rounded-xl">
        <DIcon name="globe" size={24} />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-content text-lg leading-tight font-semibold">{t('http.title')}</h2>
        <p className="text-muted truncate text-xs" title={t('http.hint')}>
          {t('um.subtitle')}
        </p>
      </div>
      <div className="um-seg inline-flex p-0.5" role="radiogroup" aria-label={t('um.range')}>
        {RANGES.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={range === r} className="um-seg-btn cursor-pointer px-3 py-1 text-xs" onClick={() => pickRange(r)}>
            {t(RANGE_LABEL[r])}
          </button>
        ))}
      </div>
      <button type="button" className="um-icon-btn flex size-8 cursor-pointer items-center justify-center" title={t('um.refresh')} onClick={refresh}>
        <DIcon name="refresh" size={15} className={refreshing ? 'animate-spin' : ''} />
      </button>
      <Button
        type="button"
        variant="primary"
        className="!py-1.5 !text-xs"
        onClick={() => {
          setAdding(true)
          setMenu(null)
        }}
      >
        {t('http.new')}
      </Button>
    </div>
  )

  const pct = (n: number): string => (totals.total > 0 ? `${Math.round((n / totals.total) * 100)}%` : '')
  const tiles = (
    <div className="mb-4 grid grid-cols-2 gap-3 @3xl:grid-cols-3 @6xl:grid-cols-6">
      <StatTile icon="globe" tone="var(--tone-blue)" label={t('um.statTotal')} value={String(totals.total)} sub={totals.paused > 0 ? t('um.statPaused', { n: totals.paused }) : t('um.statUrls')} on={filter === 'all'} onClick={() => setFilter('all')} />
      <StatTile icon="heart" tone="var(--c-success)" label={t('um.sUp')} value={String(totals.up)} sub={pct(totals.up)} on={filter === 'up'} onClick={() => setFilter(filter === 'up' ? 'all' : 'up')} />
      <StatTile icon="alert" tone="var(--c-warning)" label={t('um.sWarn')} value={String(totals.warn)} sub={pct(totals.warn)} on={filter === 'warn'} onClick={() => setFilter(filter === 'warn' ? 'all' : 'warn')} />
      <StatTile icon="stop" tone="var(--c-danger)" label={t('um.sDown')} value={String(totals.down)} sub={pct(totals.down)} on={filter === 'down'} alert={totals.down > 0} onClick={() => setFilter(filter === 'down' ? 'all' : 'down')} />
      <StatTile icon="clock" tone="var(--tone-violet)" label={t('um.statLatency')} value={fmtMs(totals.avgLatencyMs)} sub={t(RANGE_LABEL[range])} />
      <StatTile icon="status" tone={STATE_TONE[uptimeTone(totals.uptimePct)]} label={t('um.statUptime')} value={fmtPct(totals.uptimePct)} sub={t(RANGE_LABEL[range])} />
    </div>
  )

  const list = (
    <div className="ui-card um-list flex min-w-0 flex-col p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className="text-content text-sm font-semibold">{t('um.listTitle', { n: checks.length })}</span>
        <span className="flex-1" />
        <div className="relative">
          <button
            ref={filterBtn}
            type="button"
            aria-pressed={filter !== 'all'}
            className="um-icon-btn flex h-7 cursor-pointer items-center gap-1.5 px-2 text-xs"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setFilterOpen((v) => !v)}
          >
            <DIcon name="list" size={13} />
            {filter === 'all' ? t('um.filter') : t(FILTER_LABEL[filter])}
          </button>
          {filterOpen && (
            <div className="ui-menu border-edge bg-elevated absolute top-full right-0 z-30 mt-1 w-44 rounded border p-1 shadow-xl" onPointerDown={(e) => e.stopPropagation()}>
              {FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`hover:bg-hover flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs ${filter === f ? 'text-content font-medium' : 'text-muted'}`}
                  onClick={() => {
                    setFilter(f)
                    setFilterOpen(false)
                  }}
                >
                  <span className="size-2 rounded-full" style={{ background: f === 'all' ? 'var(--c-edge-strong)' : STATE_TONE[f] }} />
                  {t(FILTER_LABEL[f])}
                  {filter === f && <span className="ml-auto">✓</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <label className="ui-field border-edge-strong bg-input focus-within:border-accent mb-2 flex items-center gap-2 rounded border px-2.5 py-1.5">
        <span className="text-subtle">
          <DIcon name="search" size={14} />
        </span>
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('um.search')} className="text-content placeholder-subtle min-w-0 flex-1 bg-transparent text-xs outline-none" />
        {query && (
          <button type="button" className="text-subtle hover:text-content cursor-pointer text-xs" onClick={() => setQuery('')}>
            ✕
          </button>
        )}
      </label>
      {checks.length === 0 ? (
        <p className="text-subtle px-2 py-8 text-center text-xs leading-relaxed">{t('http.empty')}</p>
      ) : groups.length === 0 ? (
        <p className="text-subtle px-2 py-6 text-center text-xs">{t('um.noMatch')}</p>
      ) : (
        <div className="grid gap-1.5">
          {groups.map((g) => {
            const open = !collapsed.has(g.name) || query.trim() !== ''
            const down = g.checks.filter((c) => httpCheckState(c, summaries[c.id]).state === 'down').length
            return (
              <div key={g.name || '·'}>
                <button type="button" className="um-group-head flex w-full cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-left" aria-expanded={open} onClick={() => toggleGroup(g.name)}>
                  <span className={`text-subtle transition-transform ${open ? 'rotate-90' : ''}`}>
                    <DIcon name="chevron" size={12} />
                  </span>
                  <span className="text-muted truncate text-[11px] font-semibold tracking-wide uppercase">{g.name || t('um.ungrouped')}</span>
                  <span className="um-count tabular-nums">{g.checks.length}</span>
                  {down > 0 && <span className="text-danger text-[11px]">● {down}</span>}
                </button>
                {open && (
                  <div className="mt-1 grid gap-1">
                    {g.checks.map((c) => (
                      <CheckRow key={c.id} check={c} selected={!adding && c.id === selId} range={ranges[c.id]} onSelect={() => pick(c.id)} onMenu={(el) => openMenu(c.id, el)} menuOpen={menu?.id === c.id} />
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )

  const rowMenu = (check: HttpCheckDto): ReactNode => (
    <button
      type="button"
      className="um-icon-btn flex size-7 cursor-pointer items-center justify-center"
      title={t('um.more')}
      aria-haspopup="menu"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => openMenu(check.id, e.currentTarget)}
    >
      <DIcon name="more" size={14} />
    </button>
  )

  return (
    <ModalOrPanel embedded title={t('http.title')}>
      <div className="um-page">
        {header}
        {rangeError && <p className="text-danger mb-3 text-xs">{t('um.rangeFail', { error: rangeError })}</p>}
        {tiles}
        <div className="grid items-start gap-4 @5xl:grid-cols-[minmax(300px,380px)_minmax(0,1fr)]">
          {list}
          {adding ? (
            <div className="ui-card min-w-0 p-4">
              <div className="mb-3 flex items-center gap-2">
                <span className="um-globe flex size-9 items-center justify-center rounded-lg">
                  <DIcon name="plus" size={18} />
                </span>
                <span className="text-content text-base font-semibold">{t('um.newTitle')}</span>
              </div>
              <UrlCheckForm initial={null} groups={groupNames} onSave={saveCheck} onCancel={() => setAdding(false)} />
            </div>
          ) : selected ? (
            <UrlCheckDetail
              check={selected}
              summary={summaries[selected.id]}
              range={range}
              sinceTs={sinceTs}
              locale={locale}
              tab={tab}
              onTab={pickTab}
              groups={groupNames}
              busy={busyId === selected.id}
              onRun={() => void run(selected)}
              onSave={async (input) => {
                await save(input)
              }}
              onDelete={() => setConfirmDelete(selected)}
              menu={rowMenu(selected)}
            />
          ) : (
            <div className="ui-card text-subtle flex min-h-48 items-center justify-center p-6 text-center text-xs">{checks.length ? t('um.pick') : t('http.empty')}</div>
          )}
        </div>
      </div>

      {menu &&
        menuCheck &&
        createPortal(
          <div
            role="menu"
            className="ui-menu border-edge bg-elevated fixed z-[80] w-52 rounded border p-1 shadow-xl"
            // Gần đáy cửa sổ thì mở lên trên nút, không kẹp đè lên chính dòng đó
            style={{ ...(menu.bottom + MENU_H + 8 > window.innerHeight ? { bottom: window.innerHeight - menu.top + 4 } : { top: menu.bottom + 4 }), left: Math.max(8, menu.x - 208) }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <MenuItem
              icon="play"
              label={t('http.runNow')}
              onClick={() => {
                setMenu(null)
                void run(menuCheck)
              }}
            />
            <MenuItem
              icon="list"
              label={t('http.edit')}
              onClick={() => {
                setMenu(null)
                pick(menuCheck.id)
                pickTab('config')
              }}
            />
            <MenuItem
              icon={menuCheck.enabled ? 'pause' : 'play'}
              label={menuCheck.enabled ? t('um.pause') : t('um.resume')}
              onClick={() => {
                setMenu(null)
                void togglePause(menuCheck)
              }}
            />
            <MenuItem
              icon="copy"
              label={t('um.copyUrl')}
              onClick={() => {
                setMenu(null)
                void navigator.clipboard.writeText(menuCheck.url).then(() => push(t('um.copied'), 'info'))
              }}
            />
            <div className="bg-edge mx-1 my-1 h-px" />
            <MenuItem
              icon="stop"
              label={t('um.delete')}
              danger
              onClick={() => {
                setMenu(null)
                setConfirmDelete(menuCheck)
              }}
            />
          </div>,
          document.body
        )}

      {confirmDelete && (
        <ConfirmModal
          title={t('http.deleteTitle')}
          message={t('http.deleteMsg', { label: confirmDelete.label || confirmDelete.url })}
          onConfirm={() => {
            const id = confirmDelete.id
            setConfirmDelete(null)
            if (selId === id) setSelId(null)
            void remove(id).catch((e: unknown) => push(e instanceof Error ? e.message : String(e)))
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </ModalOrPanel>
  )
}

function MenuItem({ icon, label, danger, onClick }: { readonly icon: DIconName; readonly label: string; readonly danger?: boolean; readonly onClick: () => void }) {
  return (
    <button type="button" role="menuitem" className={`hover:bg-hover flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs ${danger ? 'text-danger' : 'text-content'}`} onClick={onClick}>
      <DIcon name={icon} size={13} />
      {label}
    </button>
  )
}

function StatTile({
  icon,
  tone,
  label,
  value,
  sub,
  on,
  alert,
  onClick
}: {
  readonly icon: DIconName
  readonly tone: string
  readonly label: string
  readonly value: string
  readonly sub?: string
  readonly on?: boolean
  readonly alert?: boolean
  readonly onClick?: () => void
}) {
  const t = useT()
  const body = (
    <>
      <span className="um-stat-icon flex size-10 shrink-0 items-center justify-center rounded-full">
        <DIcon name={icon} size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="text-muted block truncate text-[11px]">{label}</span>
        <span className={`block truncate text-2xl leading-tight font-semibold tabular-nums ${alert ? 'text-danger' : 'text-content'}`}>{value}</span>
        {sub && <span className="text-subtle block truncate text-[11px]">{sub}</span>}
      </span>
    </>
  )
  const cls = 'um-stat ui-card flex min-w-0 items-center gap-3 px-3 py-2.5 text-left'
  const style = { '--tone': tone } as CSSProperties
  if (!onClick)
    return (
      <div className={cls} style={style}>
        {body}
      </div>
    )
  return (
    <button type="button" className={`${cls} cursor-pointer`} style={style} aria-pressed={on} title={t('um.statFilterTip')} data-alert={alert || undefined} onClick={onClick}>
      {body}
    </button>
  )
}

function CheckRow({
  check,
  selected,
  range,
  menuOpen,
  onSelect,
  onMenu
}: {
  readonly check: HttpCheckDto
  readonly selected: boolean
  readonly range: HttpCheckRangeDto | undefined
  readonly menuOpen: boolean
  readonly onSelect: () => void
  readonly onMenu: (el: HTMLElement) => void
}) {
  const t = useT()
  const summary = useHttpChecksStore((s) => s.summaries[check.id])
  const st = httpCheckState(check, summary)
  const last = summary?.last ?? null
  const up = range?.uptimePct ?? null
  return (
    <div
      role="button"
      tabIndex={0}
      aria-selected={selected}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      className="um-row flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2"
      data-state={st.state}
      style={{ '--tone': STATE_TONE[st.state] } as CSSProperties}
    >
      <span className="um-row-icon relative flex size-8 shrink-0 items-center justify-center rounded-lg">
        <DIcon name="globe" size={16} />
        <span className={`um-row-dot absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ${st.state === 'down' ? 'animate-pulse' : ''}`} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-content truncate text-xs font-medium">{check.label || check.url}</div>
        <div className="text-subtle truncate font-mono text-[10.5px]" title={check.url}>
          {check.url.replace(/^https?:\/\//, '')}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5">
        {st.state === 'pending' ? (
          <StateBadge state="pending" warn={null} />
        ) : check.enabled ? (
          <span className="um-pill px-1.5 py-px text-[10.5px] font-medium tabular-nums" style={{ '--tone': STATE_TONE[uptimeTone(up)] } as CSSProperties} title={t('um.statUptime')}>
            {fmtPct(up)}
          </span>
        ) : (
          <StateBadge state="paused" warn={null} />
        )}
        <span className={`text-[10.5px] tabular-nums ${st.warn === 'slow' ? 'text-warning' : last && !last.ok ? 'text-danger' : 'text-muted'}`}>
          {last ? (last.ok ? fmtMs(last.latencyMs) : (last.status ?? 'ERR')) : t('http.never')}
        </span>
      </div>
      <button
        type="button"
        className={`um-icon-btn flex size-6 shrink-0 cursor-pointer items-center justify-center ${menuOpen ? 'um-on' : ''}`}
        title={t('um.more')}
        aria-haspopup="menu"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          onMenu(e.currentTarget)
        }}
      >
        <DIcon name="more" size={13} />
      </button>
    </div>
  )
}
