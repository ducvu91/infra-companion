import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  buildProcessTree,
  formatMb,
  formatUptime,
  hostCpuPct,
  kernelThreadRoot,
  parseEtime,
  processStateCounts,
  sortProcesses,
  usageByUser,
  type ProcDetailDto,
  type ProcHostInfoDto,
  type ProcessInfoDto
} from '@infra/shared'
import { useDataStore } from '../stores/data'
import { useMonitorStore } from '../stores/monitor'
import { useSettingsStore } from '../stores/settings'
import { Button, ConfirmModal, ModalOrPanel, Select } from './ui'
import { ServerArt } from './inventory/ServerArt'
import { HostTrend, MiniSpark, UserDonut, type DonutPart, type TrendPoint } from './processes/ProcCharts'
import { useT } from '../i18n'
import type { I18nKey } from '../i18n/dict'

const LOCALES = { vi: 'vi-VN', en: 'en-US', ja: 'ja-JP' } as const
const REFRESH_MS = 5_000
/** Lượt quét đầu chưa có CPU% thật (cần hai lần đọc /proc/stat) — quét lại ngay sau chừng này. */
const FIRST_FOLLOWUP_MS = 2_000
/** Danh sách: hiện chừng này tiến trình nặng nhất trước, phần còn lại sau một nút bấm. */
const LIST_SHOWN = 100
const INDENT_PX = 14
const INDENT_MAX_DEPTH = 12
/** Vòng theo user: vẽ riêng ngần này user, còn lại gộp thành "khác". */
const USERS_SHOWN = 4
/** Xu hướng máy giữ tối đa 1 giờ (chỉ trong lúc trang mở — không có quét nền). */
const TREND_MS = 60 * 60_000
/** Số đo CPU của Monitoring cũ hơn mức này coi như không có. */
const LIVE_MAX_AGE_MS = 60_000
const PALETTE = ['var(--pu-1)', 'var(--pu-2)', 'var(--pu-3)', 'var(--pu-4)', 'var(--pu-5)']
const LS_HOST = 'procs.host'
const LS_VIEW = 'procs.view'
const LS_AUTO = 'procs.auto'

type View = 'list' | 'user' | 'tree'
type StateKind = 'running' | 'sleeping' | 'blocked' | 'stopped' | 'zombie'
type DetailTab = 'overview' | 'threads' | 'files'
type Confirm = { kind: 'kill'; pid: number; name: string; signal: 'TERM' | 'KILL' } | { kind: 'restart'; unit: string }

const stateKind = (state: string): StateKind => {
  const s = state.charAt(0)
  return s === 'R' ? 'running' : s === 'D' ? 'blocked' : s === 'T' || s === 't' ? 'stopped' : s === 'Z' ? 'zombie' : 'sleeping'
}
const KIND_KEY: Record<StateKind, I18nKey> = {
  running: 'procs.st.running',
  sleeping: 'procs.st.sleeping',
  blocked: 'procs.st.blocked',
  stopped: 'procs.st.stopped',
  zombie: 'procs.st.zombie'
}
const KIND_TONE: Record<StateKind, string> = {
  running: 'var(--c-success)',
  sleeping: 'var(--c-subtle)',
  blocked: 'var(--c-warning)',
  stopped: 'var(--c-muted)',
  zombie: 'var(--c-danger)'
}

/** KB → "980 MB" / "1.4 GB". */
const fmtKb = (kb: number | null): string => (kb === null ? '–' : formatMb(kb / 1024) || '0 MB')
/** RSS gọn cho cột bảng. */
function fmtRss(kb: number): string {
  if (kb >= 1_048_576) return `${(kb / 1_048_576).toFixed(1)}G`
  if (kb >= 1024) return `${Math.round(kb / 1024)}M`
  return `${kb}K`
}
const memPctOf = (h: ProcHostInfoDto | null): number | null =>
  h?.memTotalKb && h.memAvailKb !== null ? Math.round((1 - h.memAvailKb / h.memTotalKb) * 1000) / 10 : null
const diskPctOf = (h: ProcHostInfoDto | null): number | null => (h?.diskTotalKb && h.diskUsedKb !== null ? Math.round((h.diskUsedKb / h.diskTotalKb) * 1000) / 10 : null)

/**
 * Tiến trình kiểu top cho một host SSH: đầu trang là máy (OS, uptime, CPU / RAM / đĩa /), rồi vòng
 * CPU và RAM theo user, đếm trạng thái, bảng tiến trình (CPU · RAM · theo user · cây cha–con) và panel
 * chi tiết của tiến trình đang chọn (dòng lệnh đầy đủ, luồng, file đang mở, service systemd chứa nó).
 *
 * Mọi lệnh chạy qua kênh exec riêng (không đụng terminal đang mở, xuyên login script). Kill và khởi
 * động lại service luôn hỏi trước. CPU% của máy là thật (chênh lệch /proc/stat giữa hai lượt quét);
 * %CPU từng tiến trình là của ps — trung bình từ lúc tiến trình chạy, không tức thời như top.
 */
export function ProcessesPage({ active = true }: { active?: boolean }) {
  const t = useT()
  const lang = useSettingsStore((s) => s.language)
  const locale = LOCALES[lang]
  const allHosts = useDataStore((s) => s.hosts)
  const hosts = useMemo(() => allHosts.filter((h) => h.protocol === 'ssh'), [allHosts])
  const [hostId, setHostId] = useState(() => localStorage.getItem(LS_HOST) ?? '')
  const host = hosts.find((h) => h.id === hostId) ?? null
  const [view, setView] = useState<View>(() => {
    const v = localStorage.getItem(LS_VIEW)
    return v === 'user' || v === 'tree' ? v : 'list'
  })
  const [sortBy, setSortBy] = useState<'cpu' | 'mem'>('cpu')
  const [filter, setFilter] = useState('')
  const [stateF, setStateF] = useState<StateKind | null>(null)
  const [auto, setAuto] = useState(() => localStorage.getItem(LS_AUTO) !== '0')
  const [rows, setRows] = useState<ProcessInfoDto[] | null>(null)
  const [total, setTotal] = useState(0)
  const [info, setInfo] = useState<ProcHostInfoDto | null>(null)
  const [online, setOnline] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [cpuNow, setCpuNow] = useState<{ v: number; kind: 'cpu' | 'load' } | null>(null)
  const [hist, setHist] = useState<TrendPoint[]>([])
  const [showAll, setShowAll] = useState(false)
  const [toggled, setToggled] = useState<Set<number>>(new Set())
  const [sel, setSel] = useState<number | null>(null)
  const [detail, setDetail] = useState<{ pid: number; data: ProcDetailDto | null; error: string | null; loading: boolean } | null>(null)
  const [dTab, setDTab] = useState<DetailTab>('overview')
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const prevStat = useRef<[number, number] | null>(null)
  // Đổi host/sort giữa chừng → response cũ về muộn không được đè kết quả mới
  const gen = useRef(0)
  const started = useRef(false)
  const userColor = useRef(new Map<string, string>())

  const load = async (hid = hostId, sort = sortBy): Promise<void> => {
    if (!hid) return
    const my = ++gen.current
    setBusy(true)
    const res = await window.infra.hostTools.listProcesses(hid, sort)
    if (my !== gen.current) return
    setBusy(false)
    if (!res.ok) {
      setError(res.error ?? 'unknown')
      setOnline(false)
      return
    }
    setError(null)
    setOnline(true)
    setRows(res.processes)
    setTotal(res.total)
    const h = res.host ?? null
    setInfo(h)
    const now = Date.now()
    const first = prevStat.current === null
    let cpu = hostCpuPct(prevStat.current, h?.cpuStat ?? null)
    prevStat.current = h?.cpuStat ?? null
    let kind: 'cpu' | 'load' = 'cpu'
    if (cpu === null) {
      const s = useMonitorStore.getState().data[hid]?.sample
      if (s?.ok && s.cpuPct != null && now - s.ts <= LIVE_MAX_AGE_MS) cpu = s.cpuPct
    }
    if (cpu === null && h?.load1 != null && h.cpuCount) {
      cpu = (h.load1 / h.cpuCount) * 100
      kind = 'load'
    }
    setCpuNow(cpu === null ? null : { v: cpu, kind })
    setHist((prev) => [...prev.filter((p) => now - p.ts <= TREND_MS), { ts: now, cpu: kind === 'cpu' ? cpu : null, mem: memPctOf(h) }])
    // Lượt đầu chỉ có một lần đọc /proc/stat: quét thêm một lượt ngay để có CPU% thật
    if (first && h?.cpuStat) window.setTimeout(() => gen.current === my && void load(hid, sort), FIRST_FOLLOWUP_MS)
  }

  const pickHost = (id: string): void => {
    gen.current++
    setHostId(id)
    localStorage.setItem(LS_HOST, id)
    setRows(null)
    setTotal(0)
    setInfo(null)
    setOnline(null)
    setError(null)
    setCpuNow(null)
    setHist([])
    setShowAll(false)
    setToggled(new Set())
    setSel(null)
    setDetail(null)
    setNotice(null)
    setBusy(false)
    prevStat.current = null
    if (id) void load(id)
  }

  // Lần đầu trang hiện: quét host đã chọn lần trước (nếu host đó còn)
  useEffect(() => {
    if (!active || started.current) return
    started.current = true
    if (hostId && hosts.some((h) => h.id === hostId)) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  // Tự làm mới: chỉ khi trang đang hiện (tab ẩn / cửa sổ thu nhỏ thì không quét)
  useEffect(() => {
    if (!auto || !hostId || !active) return
    const timer = setInterval(() => {
      if (!document.hidden) void load()
    }, REFRESH_MS)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, hostId, active, sortBy])

  const loadDetail = async (pid: number): Promise<void> => {
    setDetail((cur) => ({ pid, data: cur?.pid === pid ? cur.data : null, error: null, loading: true }))
    const res = await window.infra.hostTools.processDetail(hostId, pid)
    setDetail((cur) =>
      cur?.pid !== pid ? cur : { pid, data: res.ok ? (res.detail ?? null) : cur.data, error: res.ok ? null : (res.error ?? 'unknown'), loading: false }
    )
  }
  const select = (pid: number): void => {
    if (sel === pid) return
    setSel(pid)
    setDTab('overview')
    void loadDetail(pid)
  }

  const runConfirmed = async (c: Confirm): Promise<void> => {
    if (c.kind === 'kill') {
      const res = await window.infra.hostTools.killProcess(hostId, c.pid, c.signal)
      setNotice(res.ok ? { ok: true, text: t('procs.killed', { signal: c.signal, pid: c.pid }) } : { ok: false, text: res.error ?? (res.stderr.trim() || t('procs.actionFailed')) })
    } else {
      const res = await window.infra.hostTools.serviceAction(hostId, c.unit, 'restart')
      setNotice(res.ok ? { ok: true, text: t('procs.restarted', { unit: c.unit }) } : { ok: false, text: res.error ?? (res.stderr.trim() || t('procs.actionFailed')) })
    }
    void load()
  }

  const needle = filter.trim().toLowerCase()
  const matches = (p: ProcessInfoDto): boolean =>
    (!needle || p.command.toLowerCase().includes(needle) || p.user.toLowerCase().includes(needle) || String(p.pid) === needle) &&
    (!stateF || stateKind(p.state) === stateF)
  // Sắp lại ở đây để đổi CPU/RAM là thấy ngay, không phải chờ lượt tải mới
  const filtered = sortProcesses((rows ?? []).filter(matches), sortBy)
  const listRows = showAll ? filtered : filtered.slice(0, LIST_SHOWN)
  const byPid = useMemo(() => new Map((rows ?? []).map((p) => [p.pid, p])), [rows])
  const counts = useMemo(() => processStateCounts(rows ?? []), [rows])
  const usersCpu = useMemo(() => usageByUser(rows ?? [], 'cpu'), [rows])
  const usersMem = useMemo(() => [...usageByUser(rows ?? [], 'mem')].sort((a, b) => b.rssKb - a.rssKb || a.user.localeCompare(b.user)), [rows])

  const kernelPid = kernelThreadRoot(rows ?? [])
  const collapsed = new Set(toggled)
  if (kernelPid !== null) {
    if (toggled.has(kernelPid)) collapsed.delete(kernelPid)
    else collapsed.add(kernelPid)
  }
  const tree = view === 'tree' ? buildProcessTree(rows ?? [], { sortBy, collapsed, match: needle || stateF ? matches : undefined }) : []
  const toggle = (pid: number): void =>
    setToggled((cur) => {
      const next = new Set(cur)
      if (next.has(pid)) next.delete(pid)
      else next.add(pid)
      return next
    })

  // Màu theo user, giữ nguyên suốt phiên: user nào gặp trước lấy màu trước, đổi thứ hạng không đổi màu
  const colorOf = (user: string): string => {
    let c = userColor.current.get(user)
    if (!c) userColor.current.set(user, (c = PALETTE[userColor.current.size % PALETTE.length]!))
    return c
  }
  const donut = (list: typeof usersCpu, value: (u: (typeof usersCpu)[number]) => number, text: (v: number) => string): DonutPart[] => {
    const shown = list.filter((u) => value(u) > 0).slice(0, USERS_SHOWN)
    const rest = list.filter((u) => !shown.includes(u)).reduce((n, u) => n + value(u), 0)
    return [
      ...shown.map((u) => ({ key: u.user, label: u.user, value: value(u), text: text(value(u)), color: colorOf(u.user) })),
      ...(rest > 0 ? [{ key: '\u0000rest', label: t('procs.other'), value: rest, text: text(rest), color: 'var(--pu-other)' }] : [])
    ]
  }
  const cpuParts = donut(usersCpu, (u) => u.cpuPct, (v) => `${v.toFixed(1)}%`)
  const memParts = donut(usersMem, (u) => u.rssKb, (v) => fmtKb(v))
  const memPct = memPctOf(info)
  const diskPct = diskPctOf(info)

  const selRow = sel !== null ? (byPid.get(sel) ?? null) : null
  const d = detail && detail.pid === sel ? detail.data : null
  const cpuMax = Math.max(10, ...(rows ?? []).map((p) => p.cpuPct))
  const memMax = Math.max(10, ...(rows ?? []).map((p) => p.memPct))

  const sortHead = (k: 'cpu' | 'mem', label: string) => (
    <button
      type="button"
      className={`cursor-pointer ${sortBy === k ? 'text-content' : 'hover:text-content'}`}
      onClick={() => {
        setSortBy(k)
        if (hostId) void load(hostId, k)
      }}
    >
      {label}
      {sortBy === k && ' ▼'}
    </button>
  )
  const killButtons = (p: ProcessInfoDto) => (
    <span onClick={(e) => e.stopPropagation()}>
      <button className="text-subtle hover:text-danger rounded px-1 opacity-0 group-hover:opacity-100" title={t('procs.kill')} onClick={() => setConfirm({ kind: 'kill', pid: p.pid, name: p.command, signal: 'TERM' })}>
        ✕
      </button>
      <button
        className="text-subtle hover:text-danger rounded px-1 text-[10px] font-semibold opacity-0 group-hover:opacity-100"
        title={t('procs.kill9')}
        onClick={() => setConfirm({ kind: 'kill', pid: p.pid, name: p.command, signal: 'KILL' })}
      >
        -9
      </button>
    </span>
  )

  // ───────── đầu trang ─────────
  const cards = (
    <div className="mb-4 grid gap-3 @3xl:grid-cols-2 @6xl:grid-cols-[minmax(0,1.35fr)_repeat(3,minmax(0,1fr))]">
      <div className="ui-card flex min-w-0 items-center gap-3 px-3 py-2.5">
        <ServerArt role="generic" lit={online === true} dim={online === false} size={70} />
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-content truncate text-base font-semibold">{host?.label ?? t('procs.noHost')}</span>
            {host && (
              <span
                className="ui-status inline-flex shrink-0 items-center gap-1 px-2 py-px text-[10px]"
                style={{ '--tone': online === false ? 'var(--c-danger)' : online ? 'var(--c-success)' : 'var(--c-muted)' } as CSSProperties}
              >
                <span className="size-1.5 rounded-full" style={{ background: online === false ? 'var(--c-danger)' : online ? 'var(--c-success)' : 'var(--c-muted)' }} />
                {t(online === false ? 'procs.offline' : online ? 'procs.online' : 'procs.checking')}
              </span>
            )}
          </div>
          <div className="text-subtle flex flex-wrap gap-x-3 text-[11px]">
            {info?.os && <span>{info.os}</span>}
            {info?.uptimeSec != null && <span>{t('procs.uptime', { d: formatUptime(info.uptimeSec) })}</span>}
            {info?.cpuCount != null && <span>{t('procs.cores', { n: info.cpuCount })}</span>}
          </div>
        </div>
      </div>
      <MetricCard icon="cpu" label={cpuNow?.kind === 'load' ? 'Load' : 'CPU'} tip={cpuNow?.kind === 'load' ? t('procs.loadTip') : t('procs.cpuTip')}>
        <div className="flex items-end gap-3">
          <span className="text-content text-xl leading-none font-semibold tabular-nums">{cpuNow ? `${Math.round(cpuNow.v)}%` : '–'}</span>
          <MiniSpark values={hist.map((p) => p.cpu).filter((v): v is number => v !== null)} />
        </div>
      </MetricCard>
      <MetricCard icon="mem" label="RAM" sub={info?.memTotalKb ? `${fmtKb(info.memTotalKb - (info.memAvailKb ?? 0))} / ${fmtKb(info.memTotalKb)}` : undefined}>
        <Usage pct={memPct} />
      </MetricCard>
      <MetricCard icon="disk" label={t('procs.disk')} sub={info?.diskTotalKb ? `${fmtKb(info.diskUsedKb)} / ${fmtKb(info.diskTotalKb)}` : undefined}>
        <Usage pct={diskPct} />
      </MetricCard>
    </div>
  )

  const tabs = (
    <div className="ui-seg border-edge-strong flex shrink-0 overflow-hidden rounded border text-xs" role="group">
      {(
        [
          ['cpu', 'CPU', view === 'list' && sortBy === 'cpu'],
          ['mem', 'RAM', view === 'list' && sortBy === 'mem'],
          ['user', t('procs.tabUser'), view === 'user'],
          ['tree', t('procs.modeTree'), view === 'tree']
        ] as const
      ).map(([k, label, on]) => (
        <button
          key={k}
          type="button"
          aria-pressed={on}
          title={k === 'tree' ? t('procs.treeHint') : undefined}
          className={`cursor-pointer px-3 py-1 ${on ? 'bg-accent-soft/60 text-accent-fg' : 'text-muted hover:bg-hover'}`}
          onClick={() => {
            const v: View = k === 'user' || k === 'tree' ? k : 'list'
            setView(v)
            localStorage.setItem(LS_VIEW, v)
            if (k === 'cpu' || k === 'mem') {
              setSortBy(k)
              if (hostId && k !== sortBy) void load(hostId, k)
            }
          }}
        >
          {label}
        </button>
      ))}
    </div>
  )

  const toolbar = (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      {tabs}
      <input
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder={t('procs.filterPh')}
        className="ui-field border-edge bg-input text-content placeholder-subtle focus:border-accent min-w-40 flex-1 rounded border px-2 py-1 text-xs outline-none"
      />
      {stateF && (
        <button
          type="button"
          className="ui-status cursor-pointer px-2 py-px text-[10px]"
          style={{ '--tone': KIND_TONE[stateF] } as CSSProperties}
          title={t('procs.clearState')}
          onClick={() => setStateF(null)}
        >
          {t(KIND_KEY[stateF])} ✕
        </button>
      )}
      <label className="text-muted flex shrink-0 cursor-pointer items-center gap-1.5 text-xs select-none">
        <input
          type="checkbox"
          checked={auto}
          onChange={(e) => {
            setAuto(e.target.checked)
            localStorage.setItem(LS_AUTO, e.target.checked ? '1' : '0')
          }}
          className="accent-accent"
        />
        {t('procs.auto')}
      </label>
      <Button className="!px-2 !py-1 !text-xs" disabled={!hostId || busy} onClick={() => void load()} title={t('procs.refresh')}>
        {busy ? '…' : '↻'}
      </Button>
    </div>
  )

  const legend = (parts: DonutPart[]) => (
    <ul className="min-w-0 flex-1 space-y-1 text-[11px]">
      {parts.map((p) => {
        const isUser = !p.key.startsWith('\u0000')
        return (
          <li key={p.key}>
            <button
              type="button"
              disabled={!isUser}
              onClick={() => setFilter(filter.trim() === p.key ? '' : p.key)}
              className={`flex w-full min-w-0 items-center gap-2 rounded px-1 text-left ${isUser ? 'hover:bg-hover cursor-pointer' : 'cursor-default'} ${filter.trim() === p.key ? 'bg-hover' : ''}`}
            >
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: p.color }} />
              <span className="text-content min-w-0 flex-1 truncate">{p.label}</span>
              <span className="text-muted shrink-0 font-mono tabular-nums">{p.text}</span>
            </button>
          </li>
        )
      })}
      {parts.length === 0 && <li className="text-subtle">–</li>}
    </ul>
  )

  const summary = (
    <div className="mb-3 grid gap-3 @4xl:grid-cols-3">
      <section className="ui-card p-3">
        <h3 className="text-content mb-2 text-xs font-semibold" title={t('procs.cpuByUserTip')}>
          {t('procs.byUserCpu')} <span className="text-subtle cursor-help font-normal">ⓘ</span>
        </h3>
        <div className="flex items-center gap-3">
          <UserDonut parts={cpuParts} center={cpuNow ? `${Math.round(cpuNow.v)}%` : '–'} sub={cpuNow?.kind === 'load' ? 'Load' : t('procs.cpuTotal')} />
          {legend(cpuParts)}
        </div>
      </section>
      <section className="ui-card p-3">
        <h3 className="text-content mb-2 text-xs font-semibold" title={t('procs.memByUserTip')}>
          {t('procs.byUserMem')} <span className="text-subtle cursor-help font-normal">ⓘ</span>
        </h3>
        <div className="flex items-center gap-3">
          <UserDonut parts={memParts} center={memPct !== null ? `${Math.round(memPct)}%` : '–'} sub={t('procs.memTotal')} />
          {legend(memParts)}
        </div>
      </section>
      <section className="ui-card p-3">
        <h3 className="text-content mb-2 text-xs font-semibold">{t('procs.summary')}</h3>
        <div className="grid grid-cols-4 gap-1 text-center">
          <StateTile label={t('procs.total')} n={counts.total} tone="var(--c-accent)" icon="▤" on={stateF === null} onClick={() => setStateF(null)} />
          {(['running', 'sleeping', 'stopped'] as const).map((k) => (
            <StateTile key={k} label={t(KIND_KEY[k])} n={counts[k]} tone={KIND_TONE[k]} icon={k === 'running' ? '▶' : k === 'sleeping' ? '☾' : '■'} on={stateF === k} onClick={() => setStateF(stateF === k ? null : k)} />
          ))}
        </div>
        {(counts.blocked > 0 || counts.zombie > 0) && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {(['blocked', 'zombie'] as const)
              .filter((k) => counts[k] > 0)
              .map((k) => (
                <button
                  key={k}
                  type="button"
                  className="ui-status cursor-pointer px-2 py-px text-[10px]"
                  style={{ '--tone': KIND_TONE[k] } as CSSProperties}
                  title={t(k === 'blocked' ? 'procs.blockedTip' : 'procs.zombieTip')}
                  aria-pressed={stateF === k}
                  onClick={() => setStateF(stateF === k ? null : k)}
                >
                  {t(KIND_KEY[k])}: {counts[k]}
                </button>
              ))}
          </div>
        )}
      </section>
    </div>
  )

  // ───────── bảng ─────────
  const emptyRow = (cols: number, n: number) =>
    rows === null ? (
      <tr>
        <td colSpan={cols} className="text-subtle px-2 py-6 text-center">
          {busy ? '…' : error ? t('procs.offline') : t('procs.pickFirst')}
        </td>
      </tr>
    ) : n === 0 ? (
      <tr>
        <td colSpan={cols} className="text-subtle px-2 py-6 text-center">
          {t('procs.empty')}
        </td>
      </tr>
    ) : null

  const procName = (p: ProcessInfoDto) => (
    <span className="flex min-w-0 items-center gap-1.5" title={`${p.command} · ${t(KIND_KEY[stateKind(p.state)])} (${p.state})`}>
      <span className="size-1.5 shrink-0 rounded-full" style={{ background: KIND_TONE[stateKind(p.state)] }} />
      <span className="text-content truncate font-mono">{p.command}</span>
    </span>
  )

  const listTable = (
    <table className="w-full table-fixed text-[11px]">
      <colgroup>
        <col className="w-[34px]" />
        <col className="w-[64px]" />
        <col className="w-[84px]" />
        <col />
        <col className="w-[118px]" />
        <col className="w-[118px]" />
        <col className="w-[58px]" />
        <col className="w-[88px]" />
        <col className="w-[52px]" />
      </colgroup>
      <thead className="bg-panel text-subtle sticky top-0 z-10 text-left text-[10px] tracking-wider uppercase">
        <tr>
          <th className="px-2 py-1.5 font-medium">#</th>
          <th className="px-2 py-1.5 font-medium">PID</th>
          <th className="px-2 py-1.5 font-medium">{t('procs.colUser')}</th>
          <th className="px-2 py-1.5 font-medium">{t('procs.colProcess')}</th>
          <th className="px-2 py-1.5 text-right font-medium">{sortHead('cpu', 'CPU%')}</th>
          <th className="px-2 py-1.5 text-right font-medium">{sortHead('mem', 'MEM%')}</th>
          <th className="px-2 py-1.5 text-right font-medium">RSS</th>
          <th className="px-2 py-1.5 font-medium whitespace-nowrap">{t('procs.colTime')}</th>
          <th className="px-2 py-1.5" />
        </tr>
      </thead>
      <tbody className="divide-edge/50 divide-y">
        {listRows.map((p, i) => (
          <tr key={p.pid} className="proc-row group hover:bg-hover cursor-pointer" data-sel={p.pid === sel || undefined} onClick={() => select(p.pid)}>
            <td className="text-subtle px-2 py-1 tabular-nums">{i + 1}</td>
            <td className="text-muted px-2 py-1 font-mono" title={`PPID ${p.ppid}`}>
              {p.pid}
            </td>
            <td className="text-muted truncate px-2 py-1">{p.user}</td>
            <td className="px-2 py-1">{procName(p)}</td>
            <td className="px-2 py-1 font-mono">
              <Meter value={p.cpuPct} max={cpuMax} warn={p.cpuPct >= 50} />
            </td>
            <td className="px-2 py-1 font-mono">
              <Meter value={p.memPct} max={memMax} warn={p.memPct >= 30} />
            </td>
            <td className="text-muted px-2 py-1 text-right font-mono">{fmtRss(p.rssKb)}</td>
            <td className="text-subtle truncate px-2 py-1 font-mono">{p.elapsed}</td>
            <td className="px-2 py-1 text-right whitespace-nowrap">{killButtons(p)}</td>
          </tr>
        ))}
        {emptyRow(9, filtered.length)}
      </tbody>
    </table>
  )

  const userTable = (
    <table className="w-full table-fixed text-[11px]">
      <colgroup>
        <col />
        <col className="w-[130px]" />
        <col className="w-[130px]" />
        <col className="w-[130px]" />
        <col className="w-[90px]" />
      </colgroup>
      <thead className="bg-panel text-subtle sticky top-0 z-10 text-left text-[10px] tracking-wider uppercase">
        <tr>
          <th className="px-2 py-1.5 font-medium">{t('procs.colUser')}</th>
          <th className="px-2 py-1.5 text-right font-medium whitespace-nowrap">{t('procs.colCount')}</th>
          <th className="px-2 py-1.5 text-right font-medium">{sortHead('cpu', 'CPU%')}</th>
          <th className="px-2 py-1.5 text-right font-medium">{sortHead('mem', 'MEM%')}</th>
          <th className="px-2 py-1.5 text-right font-medium">RSS</th>
        </tr>
      </thead>
      <tbody className="divide-edge/50 divide-y">
        {(sortBy === 'cpu' ? usersCpu : usersMem)
          .filter((u) => !needle || u.user.toLowerCase().includes(needle))
          .map((u) => (
            <tr
              key={u.user}
              className="hover:bg-hover cursor-pointer"
              title={t('procs.userRowTip')}
              onClick={() => {
                setFilter(u.user)
                setView('list')
              }}
            >
              <td className="px-2 py-1">
                <span className="flex items-center gap-2">
                  <span className="size-2 shrink-0 rounded-full" style={{ background: userColor.current.get(u.user) ?? 'var(--pu-other)' }} />
                  <span className="text-content truncate">{u.user}</span>
                </span>
              </td>
              <td className="text-muted px-2 py-1 text-right tabular-nums">{u.count}</td>
              <td className="px-2 py-1 font-mono">
                <Meter value={u.cpuPct} max={Math.max(10, ...usersCpu.map((x) => x.cpuPct))} warn={false} />
              </td>
              <td className="px-2 py-1 font-mono">
                <Meter value={u.memPct} max={Math.max(10, ...usersCpu.map((x) => x.memPct))} warn={false} />
              </td>
              <td className="text-muted px-2 py-1 text-right font-mono">{fmtRss(u.rssKb)}</td>
            </tr>
          ))}
        {emptyRow(5, usersCpu.length)}
      </tbody>
    </table>
  )

  const treeTable = (
    <table className="w-full table-fixed text-[11px]">
      <colgroup>
        <col />
        <col className="w-[64px]" />
        <col className="w-[84px]" />
        <col className="w-[118px]" />
        <col className="w-[118px]" />
        <col className="w-[104px]" />
        <col className="w-[52px]" />
      </colgroup>
      <thead className="bg-panel text-subtle sticky top-0 z-10 text-left text-[10px] tracking-wider uppercase">
        <tr>
          <th className="px-2 py-1.5 font-medium">{t('procs.colProcess')}</th>
          <th className="px-2 py-1.5 font-medium">PID</th>
          <th className="px-2 py-1.5 font-medium">{t('procs.colUser')}</th>
          <th className="px-2 py-1.5 text-right font-medium">{sortHead('cpu', 'CPU%')}</th>
          <th className="px-2 py-1.5 text-right font-medium">{sortHead('mem', 'MEM%')}</th>
          <th className="px-2 py-1.5 text-right font-medium" title={t('procs.branchHint')}>
            {t('procs.colBranch')}
          </th>
          <th className="px-2 py-1.5" />
        </tr>
      </thead>
      <tbody className="divide-edge/50 divide-y">
        {tree.map((row) => {
          const p = row.proc
          const branch = sortBy === 'cpu' ? row.cpuTotal : row.memTotal
          const hit = (needle !== '' || stateF !== null) && matches(p)
          return (
            <tr key={p.pid} className="proc-row group hover:bg-hover cursor-pointer" data-sel={p.pid === sel || undefined} onClick={() => select(p.pid)}>
              <td className="px-2 py-1">
                <div className="flex items-center" style={{ paddingLeft: Math.min(row.depth, INDENT_MAX_DEPTH) * INDENT_PX }}>
                  {row.descendants > 0 ? (
                    <button
                      type="button"
                      className="text-muted hover:text-content w-4 shrink-0 cursor-pointer text-left text-xs leading-none disabled:cursor-default disabled:opacity-40"
                      // Đang lọc thì nhánh luôn mở (hàm dựng cây bỏ qua trạng thái thu gọn) — nút không có tác dụng
                      disabled={needle !== '' || stateF !== null}
                      title={t(row.collapsed ? 'procs.expand' : 'procs.collapse')}
                      onClick={(e) => {
                        e.stopPropagation()
                        toggle(p.pid)
                      }}
                    >
                      {row.collapsed ? '▸' : '▾'}
                    </button>
                  ) : (
                    <span className="text-edge-strong w-4 shrink-0 text-[10px]">·</span>
                  )}
                  <span className={`min-w-0 ${hit ? '' : needle || stateF ? 'opacity-50' : ''}`}>{procName(p)}</span>
                  {row.collapsed && <span className="text-subtle ml-1.5 shrink-0 text-[10px] tabular-nums">+{row.descendants}</span>}
                </div>
              </td>
              <td className="text-muted px-2 py-1 font-mono">{p.pid}</td>
              <td className="text-muted truncate px-2 py-1">{p.user}</td>
              <td className="px-2 py-1 font-mono">
                <Meter value={p.cpuPct} max={cpuMax} warn={p.cpuPct >= 50} />
              </td>
              <td className="px-2 py-1 font-mono">
                <Meter value={p.memPct} max={memMax} warn={p.memPct >= 30} />
              </td>
              <td className="px-2 py-1 text-right font-mono whitespace-nowrap">
                {row.descendants > 0 ? (
                  <span title={t('procs.branchTitle', { n: row.descendants })}>
                    <span className={branch >= 50 ? 'text-warning' : 'text-content'}>{branch.toFixed(1)}</span>
                    <span className="text-subtle"> · {row.descendants + 1}</span>
                  </span>
                ) : (
                  <span className="text-subtle">—</span>
                )}
              </td>
              <td className="px-2 py-1 text-right whitespace-nowrap">{killButtons(p)}</td>
            </tr>
          )
        })}
        {emptyRow(7, tree.length)}
      </tbody>
    </table>
  )

  // ───────── panel chi tiết ─────────
  const detailPanel = (
    <section className="ui-card flex min-w-0 flex-col p-3">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-content flex-1 text-xs font-semibold">{t('procs.d.title')}</h3>
        {sel !== null && (
          <>
            <button type="button" className="text-subtle hover:text-content cursor-pointer text-xs" title={t('procs.refresh')} disabled={detail?.loading} onClick={() => void loadDetail(sel)}>
              {detail?.loading ? '…' : '↻'}
            </button>
            <button type="button" className="text-subtle hover:text-content cursor-pointer px-1" aria-label={t('common.close')} title={t('common.close')} onClick={() => setSel(null)}>
              ✕
            </button>
          </>
        )}
      </div>
      {sel === null ? (
        <p className="text-subtle py-6 text-center text-[11px] leading-relaxed">{t('procs.d.pick')}</p>
      ) : (
        <ProcDetail
          pid={sel}
          row={selRow}
          d={d}
          err={detail?.pid === sel ? detail.error : null}
          loading={!!detail?.loading && !d}
          parentName={(pp) => byPid.get(pp)?.command ?? null}
          tab={dTab}
          setTab={setDTab}
          t={t}
          locale={locale}
          onKill={(signal) => setConfirm({ kind: 'kill', pid: sel, name: selRow?.command ?? String(sel), signal })}
          onRestart={(unit) => setConfirm({ kind: 'restart', unit })}
        />
      )}
    </section>
  )

  const trendCard = (
    <section className="ui-card p-3">
      <h3 className="text-content mb-2 text-xs font-semibold" title={t('procs.trendTip')}>
        {t('procs.trend')} <span className="text-subtle cursor-help font-normal">ⓘ</span>
      </h3>
      <HostTrend points={hist} labels={{ cpu: 'CPU', mem: 'RAM', empty: t('procs.trendEmpty') }} />
    </section>
  )

  return (
    <ModalOrPanel embedded title={t('procs.title')}>
      <div className="w-full">
        <div className="mb-4 flex flex-wrap items-start gap-3">
          <span className="bg-accent-soft text-accent-fg flex size-10 shrink-0 items-center justify-center rounded-xl text-lg" aria-hidden>
            📃
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-content text-base font-semibold">{t('procs.title')}</h2>
            <p className="text-subtle text-xs">
              {t('procs.subtitle')}{' '}
              <span className="cursor-help" title={t('procs.note')}>
                ⓘ
              </span>
            </p>
          </div>
          <Select className="!w-56 !py-1 !text-xs" value={host ? hostId : ''} onChange={(e) => pickHost(e.target.value)}>
            <option value="">{t('procs.chooseHost')}</option>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </Select>
        </div>
        {cards}
        <div className="grid gap-4 @6xl:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0">
            {toolbar}
            {error && <p className="text-danger mb-2 text-xs break-all">{error}</p>}
            {notice && (
              <div className={`mb-2 flex items-start gap-2 rounded border px-2.5 py-1.5 text-xs ${notice.ok ? 'border-success/40 text-success' : 'border-danger/50 text-danger'}`}>
                <span className="min-w-0 flex-1 break-all whitespace-pre-line">{notice.text}</span>
                <button type="button" className="text-subtle hover:text-content cursor-pointer" onClick={() => setNotice(null)}>
                  ✕
                </button>
              </div>
            )}
            {rows !== null && total > rows.length && <p className="text-warning mb-2 text-xs">{t('procs.capped', { total, n: rows.length })}</p>}
            {summary}
            {/* Khung hẹp: cột phải rơi xuống dưới bảng — chi tiết hiện ngay trên bảng để bấm một dòng là thấy */}
            {sel !== null && <div className="mb-3 @6xl:hidden">{detailPanel}</div>}
            <div className="border-edge overflow-y-auto rounded border" style={{ maxHeight: 'max(360px, calc(100vh - 230px))' }}>
              {view === 'list' ? listTable : view === 'user' ? userTable : treeTable}
            </div>
            {rows !== null && view !== 'user' && (
              <div className="text-subtle mt-1 flex items-center gap-2 text-[10px]">
                <span className="tabular-nums">
                  {t('procs.shown', { n: view === 'list' ? listRows.length : tree.length, total: rows.length })}
                </span>
                {view === 'list' && !showAll && filtered.length > LIST_SHOWN && (
                  <button type="button" className="text-accent-fg cursor-pointer hover:underline" onClick={() => setShowAll(true)}>
                    {t('procs.showAll', { n: filtered.length })}
                  </button>
                )}
                {view === 'tree' && <span className="min-w-0 flex-1 truncate">{t('procs.treeNote')}</span>}
              </div>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-3 @6xl:sticky @6xl:top-0 @6xl:self-start">
            <div className="hidden @6xl:block">{detailPanel}</div>
            {trendCard}
          </div>
        </div>
      </div>

      {confirm && (
        <ConfirmModal
          title={confirm.kind === 'restart' ? `systemctl restart ${confirm.unit}` : confirm.signal === 'KILL' ? t('procs.kill9') : t('procs.kill')}
          message={
            confirm.kind === 'restart'
              ? t('procs.restartConfirm', { unit: confirm.unit, host: host?.label ?? '' })
              : t('procs.killConfirm', { signal: confirm.signal, pid: confirm.pid, cmd: confirm.name })
          }
          // Không để nhãn mặc định ("Xoá") — ở đây là gửi tín hiệu / khởi động lại
          confirmLabel={confirm.kind === 'restart' ? t('procs.d.restart') : t('procs.sendSignal', { signal: confirm.signal })}
          onConfirm={() => {
            const c = confirm
            setConfirm(null)
            void runConfirmed(c)
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </ModalOrPanel>
  )
}

/** Số + thanh ngang ngay trong ô: lướt mắt theo cột là thấy tiến trình nào trội. */
function Meter({ value, max, warn }: { value: number; max: number; warn: boolean }) {
  return (
    <div className="flex items-center justify-end gap-1.5">
      <span className={`tabular-nums ${warn ? 'text-warning' : 'text-content'}`}>{value.toFixed(1)}</span>
      <span className="bg-input inline-block h-1.5 w-14 shrink-0 overflow-hidden rounded-full">
        <span className={`block h-full rounded-full ${warn ? 'bg-warning' : 'bg-accent'}`} style={{ width: `${Math.min(100, (value / max) * 100)}%` }} />
      </span>
    </div>
  )
}

function Usage({ pct }: { pct: number | null }) {
  const fill = pct === null ? 'transparent' : pct >= 90 ? 'var(--c-danger)' : pct >= 75 ? 'var(--c-warning)' : 'var(--c-accent)'
  return (
    <div className="flex items-center gap-3">
      <span className="bg-input h-2 min-w-0 flex-1 overflow-hidden rounded-full">
        <span className="block h-full rounded-full" style={{ width: `${Math.min(100, pct ?? 0)}%`, background: fill }} />
      </span>
      <span className="text-content text-xl leading-none font-semibold tabular-nums">{pct === null ? '–' : `${Math.round(pct)}%`}</span>
    </div>
  )
}

type CardIcon = 'cpu' | 'mem' | 'disk'
function MetricCard({ icon, label, sub, tip, children }: { icon: CardIcon; label: string; sub?: string; tip?: string; children: ReactNode }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  return (
    <div className="ui-card flex min-w-0 items-center gap-3 px-3 py-2.5" title={tip}>
      <span className="bg-accent-soft/60 text-accent-fg flex size-9 shrink-0 items-center justify-center rounded-lg">
        <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden>
          {icon === 'cpu' && (
            <g {...p}>
              <rect x={6} y={6} width={12} height={12} rx={1.5} />
              <rect x={9.5} y={9.5} width={5} height={5} />
              <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
            </g>
          )}
          {icon === 'mem' && (
            <g {...p}>
              <rect x={3} y={7} width={18} height={9} rx={1} />
              <path d="M7 10v3M11 10v3M15 10v3M5 16v2M19 16v2M9 16v2M13 16v2" />
            </g>
          )}
          {icon === 'disk' && (
            <g {...p}>
              <rect x={3} y={6} width={18} height={12} rx={2} />
              <path d="M7 14h.01M11 14h6" />
            </g>
          )}
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-muted text-[11px]">{label}</span>
          {sub && <span className="text-subtle truncate text-[10px] tabular-nums">{sub}</span>}
        </div>
        <div className="mt-1">{children}</div>
      </div>
    </div>
  )
}

function StateTile({ label, n, tone, icon, on, onClick }: { label: string; n: number; tone: string; icon: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`hover:bg-hover flex cursor-pointer flex-col items-center gap-1 rounded py-1.5 ${on ? 'bg-hover' : ''}`}>
      <span className="flex size-8 items-center justify-center rounded-full text-sm" style={{ color: tone, background: `color-mix(in srgb, ${tone} 16%, transparent)` }}>
        {icon}
      </span>
      <span className="text-subtle text-[10px]">{label}</span>
      <span className="text-content text-base leading-none font-semibold tabular-nums">{n}</span>
    </button>
  )
}

function Row({ k, v, mono }: { k: string; v: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2 py-0.5 text-[11px]">
      <span className="text-subtle">{k}</span>
      <span className={`text-content text-right break-all ${mono ? 'font-mono' : ''}`}>{v}</span>
    </div>
  )
}

function ProcDetail({
  pid,
  row,
  d,
  err,
  loading,
  parentName,
  tab,
  setTab,
  t,
  locale,
  onKill,
  onRestart
}: {
  pid: number
  row: ProcessInfoDto | null
  d: ProcDetailDto | null
  err: string | null
  loading: boolean
  parentName: (ppid: number) => string | null
  tab: DetailTab
  setTab: (t: DetailTab) => void
  t: ReturnType<typeof useT>
  locale: string
  onKill: (signal: 'TERM' | 'KILL') => void
  onRestart: (unit: string) => void
}) {
  const gone = row === null
  const name = row?.command ?? d?.args.split(/\s+/)[0]?.split('/').pop() ?? String(pid)
  const state = row?.state ?? d?.state ?? ''
  const kind = stateKind(state)
  const secs = parseEtime(row?.elapsed ?? d?.elapsed ?? '')
  const startedAt = secs !== null ? new Date(Date.now() - secs * 1000) : null
  const files = d ? [...d.fds].sort((a, b) => Number(a.kind !== 'file') - Number(b.kind !== 'file') || a.fd - b.fd) : []
  const fdKinds = d ? (['file', 'socket', 'pipe', 'device', 'other'] as const).map((k) => [k, d.fds.filter((f) => f.kind === k).length] as const).filter(([, n]) => n > 0) : []
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg font-mono text-sm font-bold" style={{ color: KIND_TONE[kind], background: `color-mix(in srgb, ${KIND_TONE[kind]} 16%, transparent)` }}>
          {name.charAt(0).toUpperCase()}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-content truncate text-sm font-semibold" title={name}>
            {name}
          </div>
          <div className="text-subtle font-mono text-[11px]">PID {pid}</div>
        </div>
        {gone ? (
          <span className="ui-status shrink-0 px-2 py-px text-[10px]" style={{ '--tone': 'var(--c-muted)' } as CSSProperties}>
            {t('procs.d.gone')}
          </span>
        ) : (
          <span className="ui-status shrink-0 px-2 py-px text-[10px]" style={{ '--tone': KIND_TONE[kind] } as CSSProperties} title={state}>
            {t(KIND_KEY[kind])}
          </span>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button className="!px-2 !py-1 !text-[11px]" disabled={gone} onClick={() => onKill('TERM')} title={t('procs.kill')}>
          ■ {t('procs.d.terminate')}
        </Button>
        <Button className="hover:!text-danger !px-2 !py-1 !text-[11px]" disabled={gone} onClick={() => onKill('KILL')} title={t('procs.kill9')}>
          ⚡ Kill (-9)
        </Button>
        <Button
          className="!px-2 !py-1 !text-[11px]"
          disabled={!d?.unit}
          onClick={() => d?.unit && onRestart(d.unit)}
          title={d?.unit ? t('procs.d.restartTip', { unit: d.unit }) : t('procs.d.noUnit')}
        >
          ↻ {t('procs.d.restart')}
        </Button>
      </div>
      {err && <p className="text-danger text-[11px] break-all">{err}</p>}
      <div className="border-edge flex gap-1 border-b text-[11px]" role="tablist">
        {(
          [
            ['overview', t('procs.d.overview')],
            ['threads', `${t('procs.d.threads')}${d?.threads != null ? ` (${d.threads})` : ''}`],
            ['files', `${t('procs.d.files')}${d?.fdCount != null ? ` (${d.fdCount})` : ''}`]
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`-mb-px cursor-pointer border-b-2 px-2 py-1 ${tab === k ? 'border-accent text-content' : 'text-muted hover:text-content border-transparent'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {loading ? (
        <p className="text-subtle py-4 text-center text-[11px]">…</p>
      ) : tab === 'overview' ? (
        <div>
          <Row k={t('procs.colUser')} v={row?.user ?? d?.user ?? '–'} />
          {d && (
            // Dòng lệnh dài (java -classpath …) đọc theo khối canh trái, không canh phải gãy giữa chữ
            <div className="py-0.5 text-[11px]">
              <span className="text-subtle">{t('procs.d.command')}</span>
              <pre className="bg-input text-content mt-1 max-h-28 overflow-y-auto rounded px-2 py-1.5 font-mono text-[10.5px] leading-snug break-all whitespace-pre-wrap select-text">{d.args}</pre>
            </div>
          )}
          <Row k={t('procs.d.parent')} v={row || d ? `${row?.ppid ?? d?.ppid}${parentName(row?.ppid ?? d?.ppid ?? 0) ? ` · ${parentName(row?.ppid ?? d?.ppid ?? 0)}` : ''}` : '–'} />
          <Row k={t('procs.d.state')} v={`${t(KIND_KEY[kind])} (${state || '–'})`} />
          <Row k={t('procs.d.started')} v={startedAt ? startedAt.toLocaleString(locale, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '–'} />
          <Row k={t('procs.d.runningFor')} v={secs !== null ? formatUptime(secs) : '–'} />
          {d && <Row k={t('procs.d.threads')} v={d.threads ?? '–'} />}
          {d?.nice && <Row k="Nice" v={d.nice} />}
          <Row k="RSS" v={fmtKb(row?.rssKb ?? d?.rssKb ?? null)} />
          {d && <Row k="VSZ" v={fmtKb(d.vszKb)} />}
          <Row k="CPU" v={`${(row?.cpuPct ?? d?.cpuPct ?? 0).toFixed(1)}%`} />
          <Row k="RAM" v={`${(row?.memPct ?? d?.memPct ?? 0).toFixed(1)}%`} />
          {d && <Row k={t('procs.d.unit')} v={d.unit ?? t('procs.d.noUnitShort')} mono={!!d.unit} />}
        </div>
      ) : tab === 'threads' ? (
        <div>
          <p className="text-subtle mb-1.5 text-[10px] leading-relaxed">{t('procs.d.threadsNote')}</p>
          <div className="max-h-72 overflow-y-auto">
            {(d?.threadList ?? []).slice(0, 80).map((th) => (
              <div key={th.tid} className="grid grid-cols-[6.5rem_3rem_minmax(0,1fr)] items-baseline gap-2 py-0.5 font-mono text-[11px]">
                <span className="text-muted" title={`nid=0x${th.tid.toString(16)}`}>
                  {th.tid} <span className="text-subtle text-[10px]">0x{th.tid.toString(16)}</span>
                </span>
                <span className={`text-right tabular-nums ${th.cpuPct >= 50 ? 'text-warning' : 'text-content'}`}>{th.cpuPct.toFixed(1)}</span>
                <span className="text-content truncate" title={`${th.name} (${th.state})`}>
                  {th.name}
                </span>
              </div>
            ))}
            {d && d.threadList.length === 0 && <p className="text-subtle text-[11px]">–</p>}
          </div>
        </div>
      ) : (
        <div>
          {d?.fdDenied ? (
            <p className="text-warning text-[11px] leading-relaxed">{t('procs.d.filesDenied', { user: d.user })}</p>
          ) : (
            <>
              <div className="mb-1.5 flex flex-wrap gap-1.5 text-[10px]">
                {fdKinds.map(([k, n]) => (
                  <span key={k} className="ui-status px-2 py-px">
                    {t(`procs.fd.${k}` as I18nKey)}: {n}
                  </span>
                ))}
                {d && d.fdCount !== null && d.fdCount > d.fds.length && <span className="text-subtle">{t('procs.d.filesCapped', { n: d.fds.length, total: d.fdCount })}</span>}
              </div>
              <div className="max-h-72 overflow-y-auto">
                {files.map((f) => (
                  <div key={f.fd} className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-2 py-0.5 font-mono text-[11px]">
                    <span className="text-subtle text-right">{f.fd}</span>
                    <span className={`truncate text-left [direction:rtl] ${f.kind === 'file' ? 'text-content' : 'text-muted'}`} title={f.target}>
                      {/* rtl đưa dấu … lên đầu (tên file ở cuối mới là phần cần đọc); LRM giữ thứ tự ký tự của đường dẫn */}
                      {`‎${f.target}‎`}
                    </span>
                  </div>
                ))}
                {d && files.length === 0 && <p className="text-subtle text-[11px]">–</p>}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
