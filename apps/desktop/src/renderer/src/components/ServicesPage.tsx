import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  SERVICE_CATEGORIES,
  countServiceCategories,
  countServiceTones,
  formatUptime,
  serviceCategory,
  serviceHealthPct,
  serviceTone,
  type ServiceActionDto,
  type ServiceCategory,
  type ServiceHostInfoDto,
  type ServiceInfoDto,
  type ServiceTone,
  type ServiceTrendPointDto
} from '@infra/shared'
import { useDataStore } from '../stores/data'
import { useMonitorStore } from '../stores/monitor'
import { useTabsStore } from '../stores/tabs'
import { Button, ConfirmModal, ModalOrPanel, Select } from './ui'
import { useT } from '../i18n'
import type { I18nKey } from '../i18n/dict'
import { HealthDonut, READ_ORDER, Sparkline, TrendChart, UsageBar, ZONE_KEY, toneVar } from './services/ServiceCharts'
import { Zone, bootButStopped, shortUnit } from './services/ServiceRoom'
import { ServiceRoomScene, type RoomUsage } from './services/ServiceRoomScene'

const CAT_KEY: Record<ServiceCategory, I18nKey> = {
  web: 'svc.cat.web',
  database: 'svc.cat.database',
  container: 'svc.cat.container',
  monitoring: 'svc.cat.monitoring',
  security: 'svc.cat.security',
  network: 'svc.cat.network',
  system: 'svc.cat.system',
  other: 'svc.cat.other'
}
const CAT_ICON: Record<ServiceCategory, string> = {
  web: '🌐',
  database: '🗄️',
  container: '📦',
  monitoring: '📈',
  security: '🛡️',
  network: '🔌',
  system: '⚙️',
  other: '▫️'
}
const BOOT_KEY: Record<string, I18nKey> = {
  enabled: 'svc.boot.enabled',
  disabled: 'svc.boot.disabled',
  static: 'svc.boot.static',
  masked: 'svc.boot.masked'
}

/** Quét lại mỗi phút khi đang mở (chỉ khi trang đang hiện). */
const AUTO_MS = 60_000
/** Số đo CPU của Monitoring cũ hơn mức này thì coi như không có. */
const LIVE_MAX_AGE_MS = 60_000
const LS_HOST = 'svc.host'
const LS_AUTO = 'svc.auto'
const LS_VIEW = 'svc.view'
/**
 * Trang hẹp hơn mức này thì chữ trên ảnh phòng nhỏ quá đọc không nổi: chỉ cho xem dạng Danh sách.
 * Đo bề rộng CẢ TRANG chứ không đo cột trái: ở chế độ Phòng, trang dưới mốc `@6xl` xếp cột phải
 * xuống dưới nên phòng chiếm hết bề ngang; đo cột trái thì kết quả phụ thuộc chính chế độ đang
 * chọn và có thể kẹt ở Danh sách.
 */
const ROOM_MIN_W = 760

interface ScanState {
  services: ServiceInfoDto[]
  host: ServiceHostInfoDto | null
  at: number
}

type Confirm =
  | { kind: 'unit'; unit: string; action: ServiceActionDto }
  | { kind: 'restartFailed'; units: string[] }
  | { kind: 'reload' }

function Card({ title, tip, children, tone }: { title: string; tip?: string; children: ReactNode; tone?: string }) {
  return (
    <section className="ui-card p-3" style={tone ? ({ '--tone': tone } as CSSProperties) : undefined}>
      <h3 className="text-content mb-2 text-xs font-semibold" title={tip}>
        {title}
        {tip && <span className="text-subtle ml-1 cursor-help font-normal">ⓘ</span>}
      </h3>
      {children}
    </section>
  )
}

function QuickButton({ icon, label, tip, disabled, onClick }: { icon: string; label: string; tip?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      title={tip}
      disabled={disabled}
      onClick={onClick}
      className="ui-row border-edge bg-input hover:bg-hover text-content flex w-full cursor-pointer items-center gap-2 rounded border px-2.5 py-1.5 text-left text-xs disabled:cursor-default disabled:opacity-45"
    >
      <span className="w-4 shrink-0 text-center">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  )
}

/**
 * F34 — Services (systemd) của một host, dựng như một "phòng": các khu theo trạng thái (lỗi / đang
 * chạy / đã xong-chờ / dừng), vòng sức khoẻ, tài nguyên, cột phải có xu hướng 24 giờ, thao tác nhanh
 * và nhóm service. Mọi lệnh ghi (start/stop/restart/enable/disable/daemon-reload) đều qua hộp xác
 * nhận; danh sách thao tác cố định nằm ở `serviceActionCommand` (shared, có test).
 */
export function ServicesPage({ active = true }: { active?: boolean }) {
  const t = useT()
  const allHosts = useDataStore((s) => s.hosts)
  const hosts = useMemo(() => allHosts.filter((h) => h.protocol === 'ssh'), [allHosts])
  const [hostId, setHostId] = useState(() => localStorage.getItem(LS_HOST) ?? '')
  const [scan, setScan] = useState<ScanState | null>(null)
  const [trend, setTrend] = useState<ServiceTrendPointDto[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [running, setRunning] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const [filter, setFilter] = useState('')
  const [tone, setTone] = useState<ServiceTone | null>(null)
  const [cat, setCat] = useState<ServiceCategory | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [logs, setLogs] = useState<{ unit: string; text: string | null } | null>(null)
  const [auto, setAuto] = useState(() => localStorage.getItem(LS_AUTO) !== '0')
  const [now, setNow] = useState(() => Date.now())
  const [view, setView] = useState<'room' | 'list'>(() => (localStorage.getItem(LS_VIEW) === 'list' ? 'list' : 'room'))
  const gen = useRef(0)
  // Bề rộng cả trang: quyết định có vẽ được phòng hay không
  const boxRef = useRef<HTMLDivElement>(null)
  const [boxW, setBoxW] = useState(0)
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setBoxW(Math.round(e!.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const host = hosts.find((h) => h.id === hostId) ?? null
  const live = useMonitorStore((s) => (hostId ? s.data[hostId]?.sample : null))

  const load = async (hid: string, silent = false): Promise<void> => {
    if (!hid) return
    const my = ++gen.current
    setBusy(true)
    if (!silent) setError(null)
    const res = await window.infra.hostTools.listServices(hid)
    if (my !== gen.current) return
    setBusy(false)
    setNow(Date.now())
    if (res.trend) setTrend(res.trend)
    if (!res.ok) {
      setError(res.error ?? 'unknown')
      return
    }
    setError(null)
    setScan({ services: res.services, host: res.host ?? null, at: Date.now() })
  }

  // Host đã lưu không còn (bị xoá, đổi giao thức) → về trạng thái chưa chọn
  useEffect(() => {
    if (hostId && hosts.length && !host) setHostId('')
  }, [hostId, hosts.length, host])

  useEffect(() => {
    gen.current++
    setScan(null)
    setTrend([])
    setError(null)
    setNotice(null)
    setTone(null)
    setCat(null)
    setSelected(null)
    setLogs(null)
    if (hostId) {
      localStorage.setItem(LS_HOST, hostId)
      void load(hostId)
    } else setBusy(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId])

  // Tự quét mỗi phút: chỉ khi trang đang hiện (tab active, cửa sổ không bị ẩn) và không có việc đang chạy
  useEffect(() => {
    if (!auto || !hostId || !active) return
    const id = setInterval(() => {
      if (document.hidden || running) return
      void load(hostId, true)
    }, AUTO_MS)
    return () => clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, hostId, active, running])

  const services = useMemo(() => scan?.services ?? [], [scan])
  const counts = useMemo(() => countServiceTones(services), [services])
  const cats = useMemo(() => countServiceCategories(services), [services])
  const health = serviceHealthPct(counts)
  const failedUnits = services.filter((s) => serviceTone(s) === 'failed').map((s) => s.unit)
  const q = filter.trim().toLowerCase()
  const filtering = q !== '' || tone !== null || cat !== null
  const shown = services.filter(
    (s) =>
      (tone === null || serviceTone(s) === tone) &&
      (cat === null || serviceCategory(s.unit) === cat) &&
      (!q || s.unit.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
  )
  const byTone = (k: ServiceTone): ServiceInfoDto[] => shown.filter((s) => serviceTone(s) === k)
  const sel = services.find((s) => s.unit === selected) ?? null

  const execAction = async (unit: string, action: ServiceActionDto): Promise<boolean> => {
    const res = await window.infra.hostTools.serviceAction(hostId, unit, action)
    if (!res.ok) {
      setNotice({ ok: false, text: `systemctl ${action}${unit ? ` ${unit}` : ''}: ${res.error || res.stderr.trim() || res.stdout.trim() || 'lỗi'}` })
      return false
    }
    return true
  }

  const runConfirmed = async (c: Confirm): Promise<void> => {
    setRunning(true)
    setNotice(null)
    try {
      if (c.kind === 'unit') {
        if (await execAction(c.unit, c.action)) setNotice({ ok: true, text: t('svc.done', { cmd: `systemctl ${c.action} ${c.unit}` }) })
      } else if (c.kind === 'reload') {
        if (await execAction('', 'daemon-reload')) setNotice({ ok: true, text: t('svc.done', { cmd: 'systemctl daemon-reload' }) })
      } else {
        // Lần lượt từng cái: restart song song nhiều service trên một máy dễ đè nhau (cùng phụ thuộc)
        const fails: string[] = []
        for (const unit of c.units) {
          const res = await window.infra.hostTools.serviceAction(hostId, unit, 'restart')
          if (!res.ok) fails.push(`${shortUnit(unit)}: ${(res.error || res.stderr.trim() || 'lỗi').split('\n')[0]}`)
        }
        const ok = c.units.length - fails.length
        setNotice({ ok: fails.length === 0, text: [t('svc.restartFailedDone', { ok, n: c.units.length }), ...fails].join('\n') })
      }
    } finally {
      setRunning(false)
    }
    void load(hostId, true)
  }

  const openLogs = async (unit: string): Promise<void> => {
    setLogs({ unit, text: null })
    const res = await window.infra.hostTools.serviceLogs(hostId, unit)
    setLogs((cur) => (cur?.unit === unit ? { unit, text: res.stdout || res.stderr || res.error || '(trống)' } : cur))
  }

  // ── Tài nguyên: CPU thật nếu Monitoring đang chạy cho host này, không thì load từ lần quét ──
  const info = scan?.host ?? null
  const liveCpu = live && live.ok && live.cpuPct !== null && now - live.ts < LIVE_MAX_AGE_MS ? live.cpuPct : null
  const loadPct = info && info.load1 !== null && info.cpuCount ? (info.load1 / info.cpuCount) * 100 : null
  const sparkVals = trend.map((p) => p.loadPct).filter((v): v is number => v !== null)

  const status: 'checking' | 'online' | 'offline' | null = !hostId ? null : error ? 'offline' : scan ? 'online' : busy ? 'checking' : null
  const statusTone = status === 'online' ? 'var(--c-success)' : status === 'offline' ? 'var(--c-danger)' : 'var(--c-subtle)'

  const bootToggle: { action: 'enable' | 'disable'; label: string } | null =
    sel?.enabled === 'enabled'
      ? { action: 'disable', label: t('svc.qDisable', { unit: shortUnit(sel.unit) }) }
      : sel?.enabled === 'disabled'
        ? { action: 'enable', label: t('svc.qEnable', { unit: shortUnit(sel.unit) }) }
        : null

  const header = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="bg-accent-soft text-accent-fg flex size-8 shrink-0 items-center justify-center rounded-lg text-base" aria-hidden>
          🖥️
        </span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-content truncate text-sm font-semibold">{host?.label ?? t('svc.roomTitle')}</span>
            {status && (
              <span className="ui-status inline-flex items-center gap-1 px-2 py-px text-[10px]" style={{ '--tone': statusTone } as CSSProperties}>
                <span className="size-1.5 rounded-full" style={{ background: statusTone }} />
                {t(status === 'online' ? 'svc.online' : status === 'offline' ? 'svc.offline' : 'svc.checking')}
              </span>
            )}
          </div>
          {host && (
            <div className="text-subtle flex flex-wrap gap-x-2 text-[11px]">
              <span className="font-mono">{host.hostname}</span>
              {info?.os && <span>· {info.os}</span>}
              {info?.uptimeSec != null && <span>· {t('svc.up', { d: formatUptime(info.uptimeSec) })}</span>}
              {info?.systemState && (
                <span
                  className={info.systemState === 'running' ? 'text-success' : info.systemState === 'degraded' ? 'text-warning' : ''}
                  title={info.systemState === 'degraded' ? t('svc.degradedTip') : undefined}
                >
                  · {t('svc.systemd', { s: info.systemState })}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Select className="!w-48 !py-1 !text-xs" value={hostId} onChange={(e) => setHostId(e.target.value)}>
          <option value="">{t('procs.chooseHost')}</option>
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>
              {h.label}
            </option>
          ))}
        </Select>
        <Button className="!px-2 !py-1 !text-xs" disabled={!hostId || busy} title={scan ? t('svc.scannedAt', { t: new Date(scan.at).toLocaleTimeString() }) : undefined} onClick={() => void load(hostId)}>
          {busy ? '…' : '↻'}
        </Button>
        <label className="text-muted flex cursor-pointer items-center gap-1 text-[11px]" title={t('svc.autoTip')}>
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => {
              setAuto(e.target.checked)
              localStorage.setItem(LS_AUTO, e.target.checked ? '1' : '0')
            }}
          />
          {t('svc.auto')}
        </label>
        <Button className="!px-2 !py-1 !text-xs" disabled={!hostId} onClick={() => void useTabsStore.getState().openSsh(hostId)}>
          ⌨ {t('svc.terminal')}
        </Button>
        <Button
          className="!px-2 !py-1 !text-xs"
          title={t('svc.sysInfoTip')}
          onClick={() => useTabsStore.getState().openToolTab('inventory')}
        >
          ⓘ {t('svc.sysInfo')}
        </Button>
      </div>
    </div>
  )

  const canRoom = boxW >= ROOM_MIN_W
  const roomMode = view === 'room' && canRoom
  const switchView = (v: 'room' | 'list'): void => {
    setView(v)
    localStorage.setItem(LS_VIEW, v)
  }
  const usage: RoomUsage[] = [
    liveCpu !== null
      ? { label: t('svc.res.cpu'), pct: liveCpu, tip: t('svc.res.cpuTip') }
      : { label: t('svc.res.load'), pct: loadPct, tip: t('svc.res.loadTip', { n: info?.cpuCount ?? '?' }) },
    { label: t('svc.res.ram'), pct: info?.memUsedPct ?? null },
    { label: t('svc.res.disk'), pct: info?.diskUsedPct ?? null }
  ]

  const filterBar = scan && (
    <div className={`flex flex-wrap items-center gap-2 ${roomMode ? 'mb-1' : 'mb-5'}`}>
      <input
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder={t('svc.filterPh')}
        className="ui-field border-edge bg-input text-content placeholder-subtle focus:border-accent min-w-40 flex-1 rounded border px-2 py-1 text-xs outline-none"
      />
      {tone && (
        <span className="ui-status px-2 py-px text-[10px]" style={{ '--tone': toneVar(tone) } as CSSProperties}>
          {t(ZONE_KEY[tone])}
        </span>
      )}
      {cat && <span className="ui-status px-2 py-px text-[10px]">{t(CAT_KEY[cat])}</span>}
      {filtering && (
        <button
          type="button"
          className="text-subtle hover:text-content cursor-pointer text-[11px]"
          onClick={() => {
            setFilter('')
            setTone(null)
            setCat(null)
          }}
        >
          ✕ {t('svc.clearFilter')}
        </button>
      )}
      <div className="ui-seg border-edge flex overflow-hidden rounded border text-[11px]" role="group">
        <button
          type="button"
          aria-pressed={roomMode}
          disabled={!canRoom}
          title={canRoom ? undefined : t('svc.viewNarrow')}
          onClick={() => switchView('room')}
          className={`cursor-pointer px-2 py-0.5 disabled:cursor-default disabled:opacity-45 ${roomMode ? 'bg-accent-soft/60 text-accent-fg' : 'text-muted hover:bg-hover'}`}
        >
          🏢 {t('svc.viewRoom')}
        </button>
        <button
          type="button"
          aria-pressed={!roomMode}
          onClick={() => switchView('list')}
          className={`cursor-pointer px-2 py-0.5 ${!roomMode ? 'bg-accent-soft/60 text-accent-fg' : 'text-muted hover:bg-hover'}`}
        >
          ☰ {t('svc.viewList')}
        </button>
      </div>
    </div>
  )

  const scene = scan && (
    <ServiceRoomScene
      hostLabel={host?.label ?? ''}
      services={shown}
      counts={counts}
      health={health}
      usage={usage}
      selected={selected}
      filtered={filtering}
      onSelect={setSelected}
      onMore={(k) => {
        // "+N" / bấm một trạng thái: sang Danh sách đã lọc đúng khu đó (không đổi lựa chọn đã lưu)
        setTone(k)
        setView('list')
      }}
      onTerminal={() => void useTabsStore.getState().openSsh(hostId)}
    />
  )

  const room = (
    <div className="svc-room px-3 pt-5 pb-4">
      <div className="svc-room-title text-content absolute -top-3 left-1/2 -translate-x-1/2 rounded-md px-3 py-0.5 text-xs font-semibold whitespace-nowrap">
        {t('svc.roomTitle')}
      </div>
      {!hostId ? (
        <p className="text-subtle py-16 text-center text-sm">{t('svc.pickHost')}</p>
      ) : !scan ? (
        <p className={`py-16 text-center text-sm ${error ? 'text-danger break-all' : 'text-subtle'}`}>{error ?? '…'}</p>
      ) : (
        // Mốc @… bên trong đo theo bề rộng của chính phòng (modal hẹp hơn tab nhiều)
        <div className="@container">
        <div className="grid gap-3 @4xl:grid-cols-[13rem_minmax(0,1fr)]">
          {/* Cột trái trong phòng: sức khoẻ + tài nguyên. Phòng hẹp thì thành một hàng hai ô phía trên. */}
          <div className="grid grid-cols-1 gap-3 @lg:grid-cols-2 @4xl:flex @4xl:flex-col">
            <section className="ui-card p-3">
              <div className="flex items-center gap-3 @4xl:flex-col @4xl:items-stretch">
                <div className="flex justify-center">
                  <HealthDonut counts={counts} pct={health} />
                </div>
                <ul className="min-w-0 flex-1 space-y-0.5">
                  {READ_ORDER.map((k) => (
                    <li key={k}>
                      <button
                        type="button"
                        aria-pressed={tone === k}
                        disabled={counts[k] === 0}
                        onClick={() => setTone(tone === k ? null : k)}
                        className={`flex w-full cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] disabled:cursor-default disabled:opacity-50 ${
                          tone === k ? 'bg-accent-soft' : 'hover:bg-hover'
                        }`}
                      >
                        <span className="size-2 rounded-full" style={{ background: toneVar(k) }} />
                        <span className="text-muted">{t(ZONE_KEY[k])}</span>
                        <span className="text-content ml-auto font-semibold tabular-nums">{counts[k]}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
            <section className="ui-card space-y-2 p-3">
              <h3 className="text-content text-xs font-semibold">{t('svc.res')}</h3>
              {liveCpu !== null ? (
                <UsageBar label={t('svc.res.cpu')} pct={liveCpu} tip={t('svc.res.cpuTip')} />
              ) : (
                <UsageBar label={t('svc.res.load')} pct={loadPct} tip={t('svc.res.loadTip', { n: info?.cpuCount ?? '?' })} />
              )}
              <UsageBar label={t('svc.res.ram')} pct={info?.memUsedPct ?? null} />
              <UsageBar label={t('svc.res.disk')} pct={info?.diskUsedPct ?? null} />
              <Sparkline values={sparkVals} label={t('svc.res.spark')} />
            </section>
          </div>

          {/* Các khu: hai cột chồng độc lập để khu ít service không bị kéo cao theo khu bên cạnh */}
          <div className="min-w-0">
            {/* Đang lọc một trạng thái: chỉ còn một khu, cho nó chiếm cả bề ngang */}
            {tone !== null ? (
              <Zone tone={tone} services={byTone(tone)} selected={selected} onSelect={setSelected} filtered={filtering} />
            ) : (
              <div className="grid items-start gap-3 @2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <div className="flex min-w-0 flex-col gap-3">
                  <Zone tone="failed" services={byTone('failed')} selected={selected} onSelect={setSelected} filtered={filtering} />
                  <Zone tone="active" services={byTone('active')} selected={selected} onSelect={setSelected} filtered={filtering} />
                </div>
                <div className="flex min-w-0 flex-col gap-3">
                  <Zone tone="running" services={byTone('running')} selected={selected} onSelect={setSelected} filtered={filtering} />
                  <Zone tone="stopped" services={byTone('stopped')} selected={selected} onSelect={setSelected} filtered={filtering} />
                </div>
              </div>
            )}
          </div>
        </div>
        </div>
      )}
    </div>
  )

  const detail = sel && (
    <Card title={shortUnit(sel.unit)} tone={toneVar(serviceTone(sel))}>
      <button
        type="button"
        className="text-subtle hover:text-content absolute top-2 right-2 cursor-pointer text-xs"
        title={t('common.close')}
        onClick={() => setSelected(null)}
      >
        ✕
      </button>
      {sel.description && <p className="text-muted mb-2 text-[11px] leading-snug">{sel.description}</p>}
      <dl className="mb-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[11px]">
        <dt className="text-subtle">{t('svc.state')}</dt>
        <dd className="text-content flex items-center gap-1.5">
          <span className="size-1.5 rounded-full" style={{ background: toneVar(serviceTone(sel)) }} />
          <span className="font-mono">
            {sel.active}/{sel.sub}
          </span>
        </dd>
        <dt className="text-subtle">{t('svc.boot')}</dt>
        <dd className="text-content">{sel.enabled ? (BOOT_KEY[sel.enabled] ? t(BOOT_KEY[sel.enabled]!) : sel.enabled) : t('svc.boot.unknown')}</dd>
        <dt className="text-subtle">{t('svc.category')}</dt>
        <dd className="text-content">
          {CAT_ICON[serviceCategory(sel.unit)]} {t(CAT_KEY[serviceCategory(sel.unit)])}
        </dd>
      </dl>
      {bootButStopped(sel) && <p className="text-warning mb-2 text-[11px]">⚠ {t('svc.bootStopped')}</p>}
      <div className="flex flex-wrap gap-1.5">
        {serviceTone(sel) === 'running' ? (
          <Button className="!px-2 !py-1 !text-[11px]" disabled={running} onClick={() => setConfirm({ kind: 'unit', unit: sel.unit, action: 'stop' })}>
            ⏹ {t('svc.stop')}
          </Button>
        ) : (
          <Button className="!px-2 !py-1 !text-[11px]" disabled={running} onClick={() => setConfirm({ kind: 'unit', unit: sel.unit, action: 'start' })}>
            ▶ {t('svc.start')}
          </Button>
        )}
        <Button className="!px-2 !py-1 !text-[11px]" disabled={running} onClick={() => setConfirm({ kind: 'unit', unit: sel.unit, action: 'restart' })}>
          ↻ {t('svc.restart')}
        </Button>
        <Button className="!px-2 !py-1 !text-[11px]" onClick={() => void openLogs(sel.unit)}>
          📜 {t('svc.logs')}
        </Button>
      </div>
    </Card>
  )

  const side = (
    <div className="flex min-w-0 flex-col gap-3">
      {detail && <div className="relative">{detail}</div>}
      <Card title={t('svc.trend')} tip={t('svc.trendNote')}>
        {trend.length === 0 ? <p className="text-subtle text-[11px] leading-relaxed">{t('svc.trendEmpty')}</p> : <TrendChart points={trend} now={now} />}
      </Card>
      <Card title={t('svc.quick')}>
        <div className="space-y-1.5">
          <QuickButton
            icon="↻"
            label={t('svc.qRestartFailed', { n: failedUnits.length })}
            disabled={!scan || failedUnits.length === 0 || running}
            onClick={() => setConfirm({ kind: 'restartFailed', units: failedUnits })}
          />
          <QuickButton icon="⟳" label={t('svc.qReload')} tip={t('svc.qReloadTip')} disabled={!scan || running} onClick={() => setConfirm({ kind: 'reload' })} />
          <QuickButton
            icon="⏻"
            label={bootToggle?.label ?? t('svc.qBoot')}
            tip={!sel ? t('svc.qBootPick') : !bootToggle ? t('svc.qBootNo', { s: sel.enabled ?? '?' }) : t('svc.qBootTip')}
            disabled={!bootToggle || running}
            onClick={() => bootToggle && sel && setConfirm({ kind: 'unit', unit: sel.unit, action: bootToggle.action })}
          />
          {!sel && scan && <p className="text-subtle px-0.5 text-[10px]">{t('svc.qBootPick')}</p>}
        </div>
      </Card>
      <Card title={t('svc.cats')} tip={t('svc.catsTip')}>
        {!scan ? (
          <p className="text-subtle text-[11px]">–</p>
        ) : (
          <ul className="space-y-0.5">
            {SERVICE_CATEGORIES.filter((k) => cats[k] > 0).map((k) => (
              <li key={k}>
                <button
                  type="button"
                  aria-pressed={cat === k}
                  onClick={() => setCat(cat === k ? null : k)}
                  className={`flex w-full cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[11px] ${cat === k ? 'bg-accent-soft' : 'hover:bg-hover'}`}
                >
                  <span className="w-4 text-center">{CAT_ICON[k]}</span>
                  <span className="text-muted min-w-0 flex-1 truncate text-left">{t(CAT_KEY[k])}</span>
                  <span className="bg-input h-1 w-14 overflow-hidden rounded-full">
                    <span className="bg-accent block h-full" style={{ width: `${(cats[k] / services.length) * 100}%` }} />
                  </span>
                  <span className="text-content w-6 text-right tabular-nums">{cats[k]}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )

  return (
    <ModalOrPanel embedded title={t('svc.title')}>
      <div className="svc-view w-full">
        <div ref={boxRef} className="@container">
          <div className="mb-3">{header}</div>
          {error && scan && <p className="text-danger mb-2 text-xs break-all">{t('svc.staleData')} {error}</p>}
          {notice && (
            <div className={`mb-2 flex items-start gap-2 rounded border px-2.5 py-1.5 text-xs ${notice.ok ? 'border-success/40 text-success' : 'border-danger/50 text-danger'}`}>
              <span className="min-w-0 flex-1 break-all whitespace-pre-line">{notice.text}</span>
              <button type="button" className="text-subtle hover:text-content cursor-pointer" onClick={() => setNotice(null)}>
                ✕
              </button>
            </div>
          )}
          {/* Chế độ Phòng cần bề ngang: cột phải chỉ đứng cạnh khi trang rộng hơn hẳn (@6xl), không thì xuống dưới */}
          <div className={`grid gap-4 ${roomMode ? '@6xl:grid-cols-[minmax(0,1fr)_19rem]' : '@5xl:grid-cols-[minmax(0,1fr)_19rem]'}`}>
            <div className="min-w-0 pt-3">
              {filterBar}
              {roomMode && scene ? scene : room}
              {logs && (
                <div className="border-edge mt-3 rounded border">
                  <div className="border-edge bg-panel flex items-center justify-between border-b px-2 py-1">
                    <span className="text-subtle font-mono text-[10px]">journalctl -u {logs.unit} -n 120</span>
                    <button className="text-subtle hover:text-content cursor-pointer text-xs" onClick={() => setLogs(null)}>
                      ✕
                    </button>
                  </div>
                  <pre className="text-muted max-h-64 overflow-auto p-2 font-mono text-[10px] leading-relaxed whitespace-pre-wrap">{logs.text ?? '…'}</pre>
                </div>
              )}
              <p className="text-subtle mt-3 text-[10px] leading-relaxed">{t('svc.note')}</p>
            </div>
            {side}
          </div>
        </div>
      </div>

      {confirm && (
        <ConfirmModal
          title={confirm.kind === 'unit' ? `systemctl ${confirm.action}` : confirm.kind === 'reload' ? 'systemctl daemon-reload' : t('svc.qRestartFailed', { n: confirm.units.length })}
          message={
            confirm.kind === 'unit' ? (
              t('svc.actionConfirm', { action: confirm.action, unit: confirm.unit })
            ) : confirm.kind === 'reload' ? (
              t('svc.confirmReload', { host: host?.label ?? '' })
            ) : (
              <>
                <p className="mb-1.5">{t('svc.confirmRestartFailed', { n: confirm.units.length })}</p>
                <ul className="text-muted max-h-40 overflow-y-auto font-mono text-xs">
                  {confirm.units.map((u) => (
                    <li key={u}>• {u}</li>
                  ))}
                </ul>
              </>
            )
          }
          confirmLabel={t('svc.run')}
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
