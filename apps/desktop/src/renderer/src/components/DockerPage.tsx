import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  DOCKER_BUILTIN_NETWORKS,
  DOCKER_BULK_MAX,
  DOCKER_PRUNE_BY_KIND,
  composeLinks,
  composeProjects,
  dockerComposeCommand,
  dockerDiskTotals,
  dockerImageUsers,
  dockerNetworkUsers,
  dockerPortAddr,
  dockerPresence,
  dockerPruneCommand,
  dockerShellCommand,
  dockerSummary,
  dockerTone,
  dockerUsage,
  dockerVolumeUsers,
  formatDockerBytes,
  formatMb,
  formatUptime,
  normalizeDockerFleetMemo,
  parseDockerPorts,
  rememberDockerPresence,
  stripDockerHealth,
  type ComposeCommandKind,
  type ComposeProject,
  type DockerActionDto,
  type DockerContainerDto,
  type DockerDiskKind,
  type DockerDiskResultDto,
  type DockerErrorCode,
  type DockerFleetMemo,
  type DockerImageDto,
  type DockerInfoDto,
  type DockerNetworkDto,
  type DockerPruneKind,
  type DockerState,
  type DockerSummary,
  type DockerTone,
  type DockerVolumeDto
} from '@infra/shared'
import { useDataStore } from '../stores/data'
import { useTabsStore } from '../stores/tabs'
import { useToastsStore } from '../stores/toasts'
import { useWorkspacesStore } from '../stores/workspaces'
import { Button, ConfirmModal, ModalOrPanel, Select } from './ui'
import { HostTrend, MiniSpark, UserDonut, type DonutPart, type TrendPoint } from './processes/ProcCharts'
import { DIcon, DockerHub, type DIconName } from './docker/DockerArt'
import { DockerTopology, STATE_COLOR, STATE_KEY, TONE_COLOR, TONE_SHORT, type TopoItem } from './docker/DockerTopology'
import { DockerLogDock } from './docker/DockerLogDock'
import { DockerRunDialog } from './docker/DockerRunDialog'
import { FleetHostPicker } from './docker/FleetHostPicker'
import { useT } from '../i18n'
import type { I18nKey } from '../i18n/dict'

type T = ReturnType<typeof useT>

/** Host nào chạy docker qua sudo — nhớ theo host vì đó là chuyện của từng máy, không phải của app. */
const SUDO_KEY = 'infra.docker.sudoHosts'
const LS_HOST = 'docker.host'
const LS_TAB = 'docker.tab'
const LS_CVIEW = 'docker.cview'
const LS_AUTO = 'docker.auto'
/** Fleet: host đã chọn để quét, và host nào lần trước có / không có Docker. Chỉ lưu trên máy này. */
const LS_FLEET_SEL = 'docker.fleet.sel'
const LS_FLEET_MEMO = 'docker.fleet.memo'
/** Mỗi lượt quét là một kết nối SSH + ~2 giây `docker stats` — 15 giây là đủ "sống" mà không dồn máy. */
const REFRESH_MS = 15_000
/** Xu hướng giữ tối đa 1 giờ (chỉ trong lúc trang mở — không có quét nền). */
const TREND_MS = 60 * 60_000
/** Quét fleet: mỗi host một kết nối SSH + ~2 giây `docker stats` — 4 luồng là đủ nhanh mà không dồn gate. */
const FLEET_CONCURRENCY = 4
/** Bảng image: hiện chừng này dòng nặng nhất trước, phần còn lại sau một nút bấm. */
const IMAGES_SHOWN = 40
/** Vòng "theo project": vẽ riêng ngần này project, còn lại gộp thành "khác". Màu theo project, không theo hạng. */
const PALETTE = ['var(--pu-1)', 'var(--pu-2)', 'var(--pu-3)', 'var(--pu-4)', 'var(--pu-5)']
const STANDALONE = '\u0000standalone'
const OTHER = '\u0000other'

type Tab = 'containers' | 'compose' | 'images' | 'volumes' | 'networks' | 'disk'
const TABS: readonly Tab[] = ['containers', 'compose', 'images', 'volumes', 'networks', 'disk']
const TAB_KEY: Record<Tab, I18nKey> = {
  containers: 'docker.tab.containers',
  compose: 'docker.tab.compose',
  images: 'docker.tab.images',
  volumes: 'docker.tab.volumes',
  networks: 'docker.tab.networks',
  disk: 'docker.viewDisk'
}
const TAB_ICON: Record<Tab, DIconName> = { containers: 'cube', compose: 'stack', images: 'image', volumes: 'volume', networks: 'network', disk: 'disk' }
type CView = 'group' | 'table'
type SortBy = 'name' | 'cpu' | 'mem'

/** Thứ tự ô đếm: cái cần để ý nhất ngay sau tổng. */
const TONES: readonly DockerTone[] = ['running', 'problem', 'paused', 'stopped']
const TONE_ICON: Record<DockerTone, DIconName> = { running: 'play', problem: 'alert', paused: 'pause', stopped: 'stop' }
const TONE_KPI: Record<DockerTone, I18nKey> = {
  running: 'docker.kpi.running',
  problem: 'docker.kpi.problem',
  paused: 'docker.kpi.paused',
  stopped: 'docker.kpi.stopped'
}
const STATE_LABEL: Record<DockerState, I18nKey> = {
  running: 'docker.st.running',
  restarting: 'docker.st.restarting',
  paused: 'docker.st.paused',
  exited: 'docker.st.exited',
  created: 'docker.st.created',
  dead: 'docker.st.dead',
  removing: 'docker.st.removing',
  unknown: 'docker.st.unknown'
}

const ERROR_KEY: Partial<Record<DockerErrorCode, I18nKey>> = {
  'not-installed': 'docker.errNotInstalled',
  permission: 'docker.errPermission',
  'daemon-down': 'docker.errDaemonDown',
  'sudo-password': 'docker.errSudoPassword'
}
const ACTION_KEY: Record<DockerActionDto, I18nKey> = { start: 'docker.start', stop: 'docker.stop', restart: 'docker.restart' }
const ACTION_ICON: Record<DockerActionDto, DIconName> = { start: 'play', stop: 'stop', restart: 'refresh' }

const DISK_KEY: Partial<Record<DockerDiskKind, I18nKey>> = {
  images: 'docker.diskImages',
  containers: 'docker.diskContainers',
  volumes: 'docker.diskVolumes',
  cache: 'docker.diskCache'
}
const DISK_ICON: Record<DockerDiskKind, DIconName> = { images: 'image', containers: 'cube', volumes: 'volume', cache: 'stack', other: 'disk' }
const PRUNE_LABEL: Record<DockerPruneKind, I18nKey> = {
  containers: 'docker.pruneContainers',
  'dangling-images': 'docker.pruneDangling',
  'unused-images': 'docker.pruneUnused',
  cache: 'docker.pruneCache',
  volumes: 'docker.pruneVolumes'
}
const PRUNE_WARN: Record<DockerPruneKind, I18nKey> = {
  containers: 'docker.pruneContainersWarn',
  'dangling-images': 'docker.pruneDanglingWarn',
  'unused-images': 'docker.pruneUnusedWarn',
  cache: 'docker.pruneCacheWarn',
  volumes: 'docker.pruneVolumesWarn'
}

/**
 * Bản main cũ (HMR lúc `pnpm dev` khi main chưa khởi động lại) gửi container thiếu các trường mới.
 * Trải giá trị mặc định ra trước để trang không sập vì `undefined.length`.
 */
const DEFAULTS: Omit<DockerContainerDto, 'id' | 'name' | 'image' | 'state' | 'status' | 'health' | 'exitCode' | 'ports' | 'project' | 'service'> = {
  cpuPct: null,
  memPct: null,
  memUsage: null,
  memBytes: null,
  memLimitBytes: null,
  netIO: null,
  blockIO: null,
  pids: null,
  createdAt: '',
  mounts: [],
  networks: [],
  workingDir: null,
  configFiles: [],
  dependsOn: []
}

interface Snap {
  containers: DockerContainerDto[]
  info: DockerInfoDto | null
  images: DockerImageDto[]
  volumes: DockerVolumeDto[]
  networks: DockerNetworkDto[]
  at: number
}

interface FleetCell {
  status: 'pending' | 'scanning' | 'done' | 'error'
  summary?: DockerSummary
  errorCode?: DockerErrorCode
  error?: string
}

interface Confirm {
  action: DockerActionDto
  names: string[]
  /** "container web" / "project shop (3 container)" — để câu hỏi nói rõ phạm vi. */
  what: string
}

interface MenuItem {
  label: string
  icon: DIconName
  run: () => void
  disabled?: boolean
  title?: string
}

function loadSudoHosts(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SUDO_KEY) ?? '[]')
    return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

function loadFleetMemo(): DockerFleetMemo {
  try {
    return normalizeDockerFleetMemo(JSON.parse(localStorage.getItem(LS_FLEET_MEMO) ?? '{}'))
  } catch {
    return {}
  }
}

/** Lần đầu (chưa lưu lựa chọn nào): chọn sẵn những host lần trước có Docker — KHÔNG chọn cả fleet. */
function loadFleetSel(memo: DockerFleetMemo): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(LS_FLEET_SEL) ?? 'null')
    if (Array.isArray(raw)) return new Set(raw.filter((x): x is string => typeof x === 'string'))
  } catch {
    /* hỏng → như chưa lưu */
  }
  return new Set(Object.entries(memo).filter(([, v]) => v.docker).map(([id]) => id))
}

function saveSudoHosts(ids: Set<string>): void {
  try {
    localStorage.setItem(SUDO_KEY, JSON.stringify([...ids]))
  } catch {
    /* localStorage lỗi — chỉ mất persist */
  }
}

const MiB = 1024 * 1024
const fmtMem = (bytes: number | null | undefined): string => (bytes == null ? '–' : formatMb(bytes / MiB) || '0 MB')
const hhmmss = (ts: number): string => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const isUp = (c: DockerContainerDto): boolean => c.state === 'running' || c.state === 'paused' || c.state === 'restarting'
const keyOf = (p: ComposeProject): string => p.project ?? STANDALONE
const shortId = (id: string): string => id.replace(/^sha256:/, '').slice(0, 12)
const anonVolume = (name: string): boolean => /^[0-9a-f]{64}$/.test(name)

/**
 * Cột nào hiện từ bề rộng nào — đo theo CHÍNH cột danh sách (`@container` bọc nó), không theo cửa sổ:
 * mở panel chi tiết là danh sách hẹp lại, và tên container phải luôn còn ~200px. Mốc tính từ tổng
 * bề rộng các cột cố định. Class viết nguyên văn để Tailwind quét thấy (không ghép chuỗi).
 */
type ColKey = 'project' | 'image' | 'uptime' | 'ports' | 'ram'
const COLS: Record<'group' | 'table', Record<ColKey, readonly [string, string]>> = {
  group: {
    project: ['hidden', 'hidden'],
    image: ['hidden @4xl:table-column', 'hidden @4xl:table-cell'],
    uptime: ['hidden @5xl:table-column', 'hidden @5xl:table-cell'],
    ports: ['hidden @6xl:table-column', 'hidden @6xl:table-cell'],
    ram: ['hidden @min-[84rem]:table-column', 'hidden @min-[84rem]:table-cell']
  },
  table: {
    project: ['hidden @3xl:table-column', 'hidden @3xl:table-cell'],
    image: ['hidden @5xl:table-column', 'hidden @5xl:table-cell'],
    uptime: ['hidden @6xl:table-column', 'hidden @6xl:table-cell'],
    ports: ['hidden @min-[84rem]:table-column', 'hidden @min-[84rem]:table-cell'],
    ram: ['hidden @min-[92rem]:table-column', 'hidden @min-[92rem]:table-cell']
  }
}

/**
 * F06 — Docker trên một host SSH, dạng bảng điều khiển: đầu trang là số đếm theo trạng thái và
 * phần Docker đang ăn của máy (CPU/RAM quy theo số lõi và RAM thật của máy), rồi sáu mục:
 *
 *  - **Container**: gom theo compose project (thu gọn được) hoặc một bảng phẳng; tích nhiều dòng để
 *    start/stop/restart một lượt; panel chi tiết (cổng, network, mount, nhãn compose).
 *  - **Compose**: sơ đồ các project quanh bệ Docker, panel project (thư mục + file compose, sơ đồ
 *    kết nối từ cổng mở ra và depends_on) và ba biểu đồ.
 *  - **Image / Volume / Network**: ai đang dùng cái gì, cái gì bỏ không.
 *  - **Dung lượng**: `docker system df` + lệnh dọn (chỉ CHÉP, sau khi xác nhận).
 *
 * Mọi lệnh đọc chạy qua kênh exec riêng (không đụng terminal đang mở). App chỉ tự chạy
 * start/stop/restart, luôn sau hộp hỏi. Lệnh còn lại (vào shell, `docker run`, `docker compose`,
 * prune) là CHÉP rồi mở terminal — không tự gõ hộ: với host có login script, lúc tab báo "đã kết
 * nối" có thể vẫn đang ở máy gate, gõ sớm là lệnh rơi vào nhầm máy.
 */
export function DockerPage({ active = true }: { active?: boolean }) {
  const t = useT()
  const allHosts = useDataStore((s) => s.hosts)
  const hosts = useMemo(() => allHosts.filter((h) => h.protocol === 'ssh'), [allHosts])
  const groups = useDataStore((s) => s.groups)
  const push = useToastsStore((s) => s.push)

  const [mode, setMode] = useState<'host' | 'fleet'>('host')
  const [hostId, setHostId] = useState(() => localStorage.getItem(LS_HOST) ?? '')
  const host = hosts.find((h) => h.id === hostId) ?? null
  const [tab, setTab] = useState<Tab>(() => {
    const v = localStorage.getItem(LS_TAB) as Tab | null
    return v && TABS.includes(v) ? v : 'containers'
  })
  const [cview, setCview] = useState<CView>(() => (localStorage.getItem(LS_CVIEW) === 'table' ? 'table' : 'group'))
  const [sortBy, setSortBy] = useState<SortBy>('name')
  const [filter, setFilter] = useState('')
  const [tone, setTone] = useState<DockerTone | null>(null)
  const [snap, setSnap] = useState<Snap | null>(null)
  const [error, setError] = useState<{ text: string; code?: DockerErrorCode } | null>(null)
  const [busy, setBusy] = useState(false)
  const [acting, setActing] = useState(false)
  const [auto, setAuto] = useState(() => localStorage.getItem(LS_AUTO) !== '0')
  const [hist, setHist] = useState<TrendPoint[]>([])
  const [sudoHosts, setSudoHosts] = useState<Set<string>>(loadSudoHosts)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [sel, setSel] = useState<string | null>(null)
  const [projKey, setProjKey] = useState<string | null>(null)
  const [projClosed, setProjClosed] = useState(false)
  const [projPicked, setProjPicked] = useState(false)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [logs, setLogs] = useState<{ name: string; mode: 'tail' | 'follow'; n: number } | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [runOpen, setRunOpen] = useState(false)
  const [disk, setDisk] = useState<DockerDiskResultDto | null>(null)
  const [diskBusy, setDiskBusy] = useState(false)
  const [prune, setPrune] = useState<DockerPruneKind | null>(null)
  const [allImages, setAllImages] = useState(false)
  const [fleet, setFleet] = useState<Record<string, FleetCell>>({})
  const [scanning, setScanning] = useState(false)
  const [fleetMemo, setFleetMemo] = useState<DockerFleetMemo>(loadFleetMemo)
  const [fleetSel, setFleetSel] = useState<Set<string>>(() => loadFleetSel(fleetMemo))
  const [pickerOpen, setPickerOpen] = useState(true)
  const workspaces = useWorkspacesStore((s) => s.workspaces)
  const gen = useRef(0)
  const diskGen = useRef(0)
  const fleetGen = useRef(0)
  const inflight = useRef(false)
  const started = useRef(false)
  const projColor = useRef(new Map<string, string>())
  const logSeq = useRef(0)

  const sudo = sudoHosts.has(hostId)
  /** Host đã chọn cho lượt quét fleet mà vẫn còn trong danh sách (host đã xoá thì tự rơi ra). */
  const fleetPicked = hosts.filter((h) => fleetSel.has(h.id))

  // Tab bị đóng giữa lúc quét: bỏ kết quả về sau, không setState trên component đã gỡ
  useEffect(
    () => () => {
      gen.current += 1
      fleetGen.current += 1
      diskGen.current += 1
    },
    []
  )

  useEffect(() => {
    if (!menuFor) return
    const close = (): void => setMenuFor(null)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menuFor])

  /** Ghi nhớ host có Docker hay không (null = lượt này không kết luận được gì → giữ nguyên). */
  const notePresence = (hid: string, presence: boolean | null): void => {
    if (presence === null) return
    setFleetMemo((cur) => {
      const next = rememberDockerPresence(cur, hid, presence, Date.now())
      try {
        localStorage.setItem(LS_FLEET_MEMO, JSON.stringify(next))
      } catch {
        /* chỉ mất persist */
      }
      return next
    })
  }
  const pickFleet = (next: Set<string>): void => {
    setFleetSel(next)
    try {
      localStorage.setItem(LS_FLEET_SEL, JSON.stringify([...next]))
    } catch {
      /* chỉ mất persist */
    }
  }

  const load = async (hid = hostId, useSudo = sudoHosts.has(hid)): Promise<void> => {
    if (!hid) return
    const my = ++gen.current
    inflight.current = true
    setBusy(true)
    try {
      const res = await window.infra.docker.list(hid, useSudo)
      notePresence(hid, dockerPresence(res))
      if (my !== gen.current) return
      if (!res.ok) {
        // Giữ số liệu lần trước (nếu có) — banner lỗi nói rõ chúng là của lúc nào
        setError({ text: res.error ?? 'unknown', code: res.errorCode })
        return
      }
      const containers = res.containers.map((c) => ({ ...DEFAULTS, ...c }))
      const info = res.info ?? null
      const now = Date.now()
      setError(null)
      setSnap({ containers, info, images: res.images ?? [], volumes: res.volumes ?? [], networks: res.networks ?? [], at: now })
      const u = dockerUsage(containers, info)
      setHist((prev) => [...prev.filter((p) => now - p.ts <= TREND_MS), { ts: now, cpu: u.cpuPct, mem: u.memPct }])
    } catch (e) {
      if (my === gen.current) setError({ text: e instanceof Error ? e.message : String(e) })
    } finally {
      if (my === gen.current) {
        setBusy(false)
        inflight.current = false
      }
    }
  }

  const loadDisk = async (hid = hostId, useSudo = sudoHosts.has(hid)): Promise<void> => {
    if (!hid) return
    const my = ++diskGen.current
    setDiskBusy(true)
    try {
      const res = await window.infra.docker.disk(hid, useSudo)
      if (my === diskGen.current) setDisk(res)
    } catch (e) {
      if (my === diskGen.current) setDisk({ ok: false, usage: [], images: [], error: e instanceof Error ? e.message : String(e) })
    } finally {
      if (my === diskGen.current) setDiskBusy(false)
    }
  }

  const refresh = (): void => {
    void load()
    if (tab === 'disk') void loadDisk()
  }

  // Lần đầu trang hiện: quét host đã chọn lần trước (nếu host đó còn)
  useEffect(() => {
    if (!active || started.current) return
    started.current = true
    if (hostId && hosts.some((h) => h.id === hostId)) {
      void load()
      if (tab === 'disk') void loadDisk()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  // Tự làm mới: chỉ khi trang đang hiện; lượt trước chưa xong thì bỏ lượt này (máy chậm không bị dồn)
  useEffect(() => {
    if (!auto || !hostId || !active || mode !== 'host') return
    const timer = window.setInterval(() => {
      if (!document.hidden && !inflight.current) void load()
    }, REFRESH_MS)
    return () => window.clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, hostId, active, mode, sudoHosts])

  const pickHost = (id: string): void => {
    gen.current += 1
    diskGen.current += 1
    inflight.current = false
    setHostId(id)
    localStorage.setItem(LS_HOST, id)
    setSnap(null)
    setError(null)
    setBusy(false)
    setHist([])
    setDisk(null)
    setDiskBusy(false)
    setChecked(new Set())
    setSel(null)
    setProjKey(null)
    setProjClosed(false)
    setProjPicked(false)
    setLogs(null)
    setTone(null)
    setCollapsed(new Set())
    setAllImages(false)
    projColor.current = new Map()
    if (id) {
      void load(id)
      if (tab === 'disk') void loadDisk(id)
    }
  }

  const pickTab = (v: Tab): void => {
    setTab(v)
    localStorage.setItem(LS_TAB, v)
    if (v === 'disk' && hostId && disk === null && !diskBusy) void loadDisk()
  }

  const setSudo = (on: boolean): void => {
    const next = new Set(sudoHosts)
    if (on) next.add(hostId)
    else next.delete(hostId)
    setSudoHosts(next)
    saveSudoHosts(next)
    // Lệnh theo dõi log đang chạy được dựng với lựa chọn sudo CŨ — đóng, user mở lại nếu cần
    setLogs(null)
    setDisk(null)
    void load(hostId, on)
    if (tab === 'disk') void loadDisk(hostId, on)
  }

  // ───────── số liệu ─────────
  const containers = useMemo(() => snap?.containers ?? [], [snap])
  const summary = dockerSummary(containers)
  const usage = dockerUsage(containers, snap?.info)
  const projects = useMemo(() => composeProjects(containers), [containers])
  const needle = filter.trim().toLowerCase()
  const matchC = (c: DockerContainerDto): boolean =>
    (tone === null || dockerTone(c) === tone) &&
    (!needle ||
      c.name.toLowerCase().includes(needle) ||
      c.image.toLowerCase().includes(needle) ||
      (c.project ?? '').toLowerCase().includes(needle) ||
      (c.service ?? '').toLowerCase().includes(needle))
  const visible = containers.filter(matchC)
  const visibleProjects = composeProjects(visible)
  const cpuMax = Math.max(100, ...visible.map((c) => c.cpuPct ?? 0))
  const byName = new Map(containers.map((c) => [c.name, c]))
  const checkedNames = [...checked].filter((n) => byName.has(n))

  // Màu theo project, gán theo thứ tự tên lần đầu thấy và giữ suốt phiên (đổi thứ hạng không đổi màu).
  // Nhóm container lẻ cũng là một "project" (đứng cuối). Từ màu thứ 6 trở đi dùng màu "khác" — không
  // sinh thêm màu (dataviz: không quay vòng bảng màu).
  const colorOf = (key: string): string => {
    let c = projColor.current.get(key)
    if (!c) {
      const n = projColor.current.size
      c = n < PALETTE.length ? PALETTE[n]! : 'var(--pu-other)'
      projColor.current.set(key, c)
    }
    return c
  }
  for (const p of projects) colorOf(keyOf(p))
  const nameOf = (p: ComposeProject): string => p.project ?? t('docker.standalone')

  const topoItems: TopoItem[] = projects.map((p) => ({ key: keyOf(p), name: nameOf(p), color: colorOf(keyOf(p)), standalone: p.project === null, p }))
  const curProj = projects.find((p) => keyOf(p) === projKey) ?? (projClosed ? null : (projects[0] ?? null))

  // Cờ production kế thừa qua chuỗi group — chỉ cần MỘT nhóm trên đường lên gốc bật là tính
  const isProduction = ((): boolean => {
    const byId = new Map(groups.map((g) => [g.id, g]))
    const seen = new Set<string>()
    let current = host?.groupId ?? null
    while (current && !seen.has(current)) {
      seen.add(current)
      const group = byId.get(current)
      if (!group) break
      if (group.production) return true
      current = group.parentId
    }
    return false
  })()
  const groupName = (groupId: string | null): string => groups.find((g) => g.id === groupId)?.name ?? ''

  // ───────── hành động ─────────
  const ask = (action: DockerActionDto, names: string[], what: string): void => {
    if (names.length === 0) return
    if (names.length > DOCKER_BULK_MAX) return push(t('docker.bulk.tooMany', { n: DOCKER_BULK_MAX }))
    setConfirm({ action, names, what })
  }
  const runAction = async (c: Confirm): Promise<void> => {
    setActing(true)
    try {
      const res = await window.infra.docker.action(hostId, c.names.length === 1 ? c.names[0]! : c.names, c.action, sudo)
      if (res.ok) push(t('docker.actionDone', { action: c.action, what: c.what }), 'info')
      else push(t('docker.actionFailed', { action: c.action, error: (res.error ?? (res.stderr.trim() || res.stdout.trim())) || '?' }))
    } catch (e) {
      push(t('docker.actionFailed', { action: c.action, error: e instanceof Error ? e.message : String(e) }))
    }
    setActing(false)
    setChecked(new Set())
    void load()
  }

  const copyText = (text: string): void => {
    void navigator.clipboard.writeText(text).then(() => push(t('docker.copied', { text: text.length > 80 ? `${text.slice(0, 80)}…` : text }), 'info'))
  }
  /** Chép lệnh rồi mở terminal tới host — user tự dán khi đã đăng nhập xong (xem ghi chú đầu file). */
  const copyAndOpen = (command: string): void => {
    void navigator.clipboard.writeText(command).then(() => push(t('docker.shellCopied', { command }), 'info'))
    void useTabsStore.getState().openSsh(hostId)
  }
  const openShell = (name: string): void => {
    const command = dockerShellCommand(name, sudo)
    if (command) copyAndOpen(command)
  }
  const composeCmd = (p: ComposeProject, kind: ComposeCommandKind): string | null => dockerComposeCommand(kind, p, sudo)

  const openLogs = (name: string, m: 'tail' | 'follow'): void => setLogs({ name, mode: m, n: ++logSeq.current })

  const selectC = (name: string): void => setSel(name === sel ? null : name)
  const goContainer = (name: string): void => {
    pickTab('containers')
    setFilter('')
    setTone(null)
    setSel(name)
    const c = byName.get(name)
    if (c)
      setCollapsed((cur) => {
        const next = new Set(cur)
        next.delete(c.project ?? STANDALONE)
        return next
      })
  }
  const pickProject = (key: string): void => {
    setProjKey(key)
    setProjClosed(false)
    setProjPicked(true)
  }
  const filterTone = (k: DockerTone | null): void => {
    setTone(k === tone ? null : k)
    if (tab !== 'containers') pickTab('containers')
  }

  const toggleChecked = (names: string[], on: boolean): void =>
    setChecked((cur) => {
      const next = new Set(cur)
      for (const n of names) {
        if (on) next.add(n)
        else next.delete(n)
      }
      return next
    })

  // ───────── fleet ─────────
  const scanFleet = async (): Promise<void> => {
    const my = ++fleetGen.current
    // Chỉ những host đã chọn: mỗi host là một kết nối SSH, phần lớn fleet có khi không chạy Docker
    const targets = hosts.filter((h) => fleetSel.has(h.id)).map((h) => h.id)
    if (targets.length === 0) return
    setPickerOpen(false)
    setFleet(Object.fromEntries(targets.map((id) => [id, { status: 'pending' } satisfies FleetCell])))
    setScanning(true)
    const queue = [...targets]
    const worker = async (): Promise<void> => {
      for (;;) {
        const id = queue.shift()
        if (!id || my !== fleetGen.current) return
        setFleet((cur) => ({ ...cur, [id]: { status: 'scanning' } }))
        let cell: FleetCell
        try {
          const res = await window.infra.docker.list(id, sudoHosts.has(id))
          notePresence(id, dockerPresence(res))
          cell = res.ok ? { status: 'done', summary: dockerSummary(res.containers) } : { status: 'error', errorCode: res.errorCode, error: res.error }
        } catch (e) {
          cell = { status: 'error', error: e instanceof Error ? e.message : String(e) }
        }
        if (my !== fleetGen.current) return
        setFleet((cur) => ({ ...cur, [id]: cell }))
      }
    }
    await Promise.all(Array.from({ length: Math.min(FLEET_CONCURRENCY, targets.length) }, worker))
    if (my === fleetGen.current) setScanning(false)
  }
  const stopFleet = (): void => {
    fleetGen.current += 1
    setScanning(false)
    // Host chưa tới lượt hoặc đang quét dở: bỏ khỏi lưới thay vì để treo chữ "đang quét"
    setFleet((cur) => Object.fromEntries(Object.entries(cur).filter(([, c]) => c.status === 'done' || c.status === 'error')))
  }
  const pickMode = (m: 'host' | 'fleet'): void => {
    if (m === 'fleet') setLogs(null)
    setMode(m)
  }

  // ───────── mảnh giao diện dùng chung ─────────
  const menu = (id: string, items: MenuItem[]): ReactNode => (
    <span className="relative inline-flex" onClick={(e) => e.stopPropagation()}>
      <IconBtn icon="more" title={t('docker.more')} act="more" expanded={menuFor === id} onClick={() => setMenuFor(menuFor === id ? null : id)} />
      {menuFor === id && (
        <div
          className="ui-menu border-edge bg-elevated absolute top-full right-0 z-30 mt-1 w-80 max-w-[80vw] rounded border p-1 text-left shadow-xl"
          onPointerDown={(ev) => ev.stopPropagation()}
        >
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              disabled={it.disabled}
              title={it.title}
              onClick={() => {
                setMenuFor(null)
                it.run()
              }}
              className="hover:bg-hover text-content flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1 text-left text-xs disabled:cursor-default disabled:opacity-45"
            >
              <span className="text-subtle">
                <DIcon name={it.icon} size={13} />
              </span>
              <span className="min-w-0 flex-1 truncate">{it.label}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  )

  const renderError = (err: { text: string; code?: DockerErrorCode }) => {
    const key = err.code ? ERROR_KEY[err.code] : undefined
    return (
      <div className="ui-card border-danger/60 mb-3 px-3 py-2.5 text-xs" style={{ '--tone': 'var(--c-danger)' } as CSSProperties}>
        <p className="text-danger">{key ? t(key) : err.text}</p>
        {key && <p className="text-subtle mt-1 font-mono text-[10px] break-all">{err.text}</p>}
        {snap && <p className="text-muted mt-1">{t('docker.staleData', { time: hhmmss(snap.at) })}</p>}
        {err.code === 'permission' && !sudo && (
          <Button className="mt-2 !px-2 !py-1 !text-xs" onClick={() => setSudo(true)}>
            {t('docker.trySudo')}
          </Button>
        )}
        {err.code === 'sudo-password' && sudo && (
          <Button className="mt-2 !px-2 !py-1 !text-xs" onClick={() => setSudo(false)}>
            {t('docker.dropSudo')}
          </Button>
        )}
      </div>
    )
  }

  const rowActions = (c: DockerContainerDto): ReactNode => (
    <div className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
      <IconBtn icon="open" title={t('docker.details')} act="detail" onClick={() => setSel(c.name)} />
      <IconBtn icon="terminal" title={t('docker.shell')} act="shell" disabled={c.state !== 'running'} onClick={() => openShell(c.name)} />
      <IconBtn icon="log" title={t('docker.logs')} act="logs" onClick={() => openLogs(c.name, 'tail')} />
      {menu(`c:${c.name}`, [
        isUp(c)
          ? { label: t('docker.stop'), icon: 'stop', run: () => ask('stop', [c.name], t('docker.whatOne', { name: c.name })) }
          : { label: t('docker.start'), icon: 'play', run: () => ask('start', [c.name], t('docker.whatOne', { name: c.name })) },
        { label: t('docker.restart'), icon: 'refresh', run: () => ask('restart', [c.name], t('docker.whatOne', { name: c.name })) },
        { label: t('docker.follow'), icon: 'log', run: () => openLogs(c.name, 'follow') },
        { label: t('docker.copyName'), icon: 'copy', run: () => copyText(c.name) },
        { label: t('docker.copyId'), icon: 'hash', run: () => copyText(c.id) }
      ])}
    </div>
  )

  // ───────── đầu trang ─────────
  const lastAt = snap ? hhmmss(snap.at) : null
  const header = (
    <div className="mb-3 flex flex-wrap items-start gap-3">
      <span className="dk-logo -my-1 shrink-0" aria-hidden>
        <DockerHub size={64} lit={summary.running > 0} />
      </span>
      <div className="min-w-48 flex-1">
        <h2 className="text-content text-lg leading-tight font-semibold">{t('docker.title')}</h2>
        <p className="text-subtle text-xs">
          {t('docker.subtitle')}{' '}
          <span className="cursor-help" title={t('docker.desc')}>
            ⓘ
          </span>
        </p>
      </div>
      {mode === 'host' && (
        <div className="flex flex-wrap items-center gap-2">
          <Button className="inline-flex items-center gap-1.5 !px-3 !py-1.5 !text-xs" disabled={!hostId || busy} onClick={refresh} title={t('docker.refresh')} data-act="refresh">
            <DIcon name="refresh" size={14} className={busy ? 'animate-spin' : ''} /> {t('docker.refreshBtn')}
          </Button>
          <Button className="inline-flex items-center gap-1.5 !px-3 !py-1.5 !text-xs" disabled={!hostId} onClick={() => pickTab('disk')} title={t('docker.pruneBtnTip')}>
            <DIcon name="broom" size={14} /> {t('docker.pruneBtn')}
          </Button>
          <Button variant="primary" className="inline-flex items-center gap-1.5 !px-3 !py-1.5 !text-xs" disabled={!hostId} onClick={() => setRunOpen(true)} title={t('docker.run.tip')} data-act="create">
            <DIcon name="plus" size={14} /> {t('docker.createBtn')}
          </Button>
        </div>
      )}
    </div>
  )

  const contextBar = (
    <div className="text-muted mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
      <div className="ui-seg border-edge-strong flex shrink-0 overflow-hidden rounded border" role="tablist">
        {(['host', 'fleet'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => pickMode(m)}
            className={`inline-flex cursor-pointer items-center gap-1.5 px-3 py-1 ${mode === m ? 'bg-accent-soft/60 text-accent-fg' : 'text-muted hover:bg-hover'}`}
          >
            <DIcon name={m === 'host' ? 'cube' : 'fleet'} size={13} />
            {t(m === 'host' ? 'docker.modeHost' : 'docker.modeFleet')}
          </button>
        ))}
      </div>
      {mode === 'host' && (
        <>
          <Select className="!w-56 !py-1 !text-xs" value={host ? hostId : ''} onChange={(e) => pickHost(e.target.value)}>
            <option value="">{t('procs.chooseHost')}</option>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </Select>
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 select-none" title={t('docker.sudoHint')}>
            <input type="checkbox" className="accent-accent" disabled={!hostId} checked={sudo} onChange={(e) => setSudo(e.target.checked)} />
            sudo
          </label>
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 select-none" title={t('docker.autoTip', { s: REFRESH_MS / 1000 })}>
            <input
              type="checkbox"
              className="accent-accent"
              checked={auto}
              onChange={(e) => {
                setAuto(e.target.checked)
                localStorage.setItem(LS_AUTO, e.target.checked ? '1' : '0')
              }}
            />
            {t('docker.auto', { s: REFRESH_MS / 1000 })}
          </label>
          {isProduction && (
            <span className="ui-status px-2 py-px text-[10px] font-semibold" style={{ '--tone': 'var(--c-danger)' } as CSSProperties}>
              PRODUCTION
            </span>
          )}
          <span className="text-subtle ml-auto flex flex-wrap items-center gap-x-3 text-[11px] tabular-nums">
            {snap?.info?.serverVersion && <span>Docker {snap.info.serverVersion}</span>}
            {snap?.info?.ncpu != null && <span>{t('procs.cores', { n: snap.info.ncpu })}</span>}
            {snap?.info?.memTotalBytes != null && <span>RAM {fmtMem(snap.info.memTotalBytes)}</span>}
            {lastAt && <span>{t('docker.updatedAt', { time: lastAt })}</span>}
          </span>
        </>
      )}
      {mode === 'fleet' && (
        <>
          {scanning ? (
            <Button className="!px-3 !py-1 !text-xs" onClick={stopFleet}>
              {t('docker.fleetStop')}
            </Button>
          ) : (
            <Button
              variant="primary"
              className="!px-3 !py-1 !text-xs"
              disabled={fleetPicked.length === 0}
              title={fleetPicked.length === 0 ? t('docker.fleet.pickFirst') : undefined}
              onClick={() => void scanFleet()}
              data-act="fleet-scan"
            >
              {t('docker.fleetScan', { n: fleetPicked.length })}
            </Button>
          )}
          {Object.keys(fleet).length > 0 && (
            <span className="text-subtle tabular-nums">
              {t('docker.fleetProgress', {
                done: Object.values(fleet).filter((c) => c.status === 'done' || c.status === 'error').length,
                total: Object.keys(fleet).length
              })}
            </span>
          )}
        </>
      )}
    </div>
  )

  const kpis = (
    <div className="mb-4 grid gap-3 @6xl/dk:grid-cols-[minmax(0,5fr)_minmax(0,2.8fr)]">
      <div className="grid grid-cols-2 gap-3 @xl/dk:grid-cols-3 @3xl/dk:grid-cols-5">
        <Kpi icon="cube" tone="var(--c-accent)" label={t('docker.kpi.total')} value={snap ? summary.total : null} on={false} title={t('docker.kpi.totalTip')} onClick={() => filterTone(null)}>
          <span className="bg-input mt-1.5 flex h-1 overflow-hidden rounded-full">
            {(['running', 'problem', 'paused', 'stopped'] as const).map(
              (k) => summary[k] > 0 && <span key={k} className="h-full" style={{ width: `${(summary[k] / Math.max(1, summary.total)) * 100}%`, background: TONE_COLOR[k] }} />
            )}
          </span>
        </Kpi>
        {TONES.map((k) => (
          <Kpi
            key={k}
            icon={TONE_ICON[k]}
            tone={k === 'problem' && summary.problem === 0 ? 'var(--c-muted)' : TONE_COLOR[k]}
            label={t(TONE_KPI[k])}
            value={snap ? summary[k] : null}
            on={tone === k}
            alert={k === 'problem' && summary.problem > 0}
            title={k === 'problem' ? t('docker.note') : undefined}
            onClick={() => filterTone(k)}
          />
        ))}
      </div>
      <div className="grid gap-3 @xl/dk:grid-cols-2">
        <Metric icon="cpu" label={t('docker.kpi.cpu')} tip={t('docker.kpi.cpuTip')} sub={usage.cpuSum !== null ? t('docker.kpi.cpuSub', { sum: usage.cpuSum.toFixed(1), n: usage.ncpu ?? '?' }) : undefined}>
          <div className="flex items-end gap-3">
            <span className="text-content text-xl leading-none font-semibold tabular-nums">
              {usage.cpuPct !== null ? `${usage.cpuPct.toFixed(1)}%` : usage.cpuSum !== null ? `∑${usage.cpuSum.toFixed(1)}%` : '–'}
            </span>
            <MiniSpark values={hist.map((p) => p.cpu).filter((v): v is number => v !== null)} color="var(--tone-cyan)" />
          </div>
        </Metric>
        <Metric icon="mem" label={t('docker.kpi.mem')} tip={t('docker.kpi.memTip')} sub={usage.memBytes !== null ? `${fmtMem(usage.memBytes)} / ${fmtMem(usage.memTotalBytes)}` : undefined}>
          <div className="flex items-center gap-3">
            <span className="bg-input h-2 min-w-0 flex-1 overflow-hidden rounded-full">
              <span className="dk-bar block h-full rounded-full" style={{ width: `${Math.min(100, usage.memPct ?? 0)}%` }} />
            </span>
            <span className="text-content text-xl leading-none font-semibold tabular-nums">{usage.memPct !== null ? `${usage.memPct.toFixed(1)}%` : '–'}</span>
          </div>
        </Metric>
      </div>
    </div>
  )

  const counts: Partial<Record<Tab, number>> = snap
    ? {
        containers: containers.length,
        compose: projects.filter((p) => p.project !== null).length,
        images: snap.images.length,
        volumes: snap.volumes.length,
        networks: snap.networks.length
      }
    : {}
  const searchPh: Record<Tab, I18nKey> = {
    containers: 'docker.filterPh',
    compose: 'docker.filterPh',
    images: 'docker.filterImagesPh',
    volumes: 'docker.filterNamePh',
    networks: 'docker.filterNamePh',
    disk: 'docker.filterNamePh'
  }
  const tabsRow = (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <div className="flex flex-wrap gap-1.5" role="tablist">
        {TABS.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} data-tab={k} className="dk-tab inline-flex cursor-pointer items-center gap-1.5 px-2.5 py-1.5 text-xs" onClick={() => pickTab(k)}>
            <DIcon name={TAB_ICON[k]} size={14} />
            {t(TAB_KEY[k])}
            {counts[k] !== undefined && <span className="tabular-nums opacity-75">({counts[k]})</span>}
          </button>
        ))}
      </div>
      {tab !== 'disk' && (
        <label className="ui-field border-edge bg-input focus-within:border-accent flex min-w-48 flex-1 items-center gap-2 rounded border px-2.5">
          <span className="text-subtle">
            <DIcon name="search" size={14} />
          </span>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t(searchPh[tab])}
            className="text-content placeholder-subtle min-w-0 flex-1 bg-transparent py-1.5 text-xs outline-none"
          />
          {filter && (
            <button type="button" className="text-subtle hover:text-content cursor-pointer text-xs" onClick={() => setFilter('')} aria-label={t('common.close')}>
              ✕
            </button>
          )}
        </label>
      )}
      {tone && (tab === 'containers' || tab === 'compose') && (
        <button type="button" className="ui-status cursor-pointer px-2 py-px text-[10px]" style={{ '--tone': TONE_COLOR[tone] } as CSSProperties} onClick={() => setTone(null)} title={t('procs.clearState')}>
          {t(TONE_SHORT[tone])} ✕
        </button>
      )}
      {tab === 'containers' && (
        <div className="ui-seg border-edge-strong flex shrink-0 overflow-hidden rounded border text-xs" role="group">
          {(['group', 'table'] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={cview === v}
              title={t(v === 'group' ? 'docker.viewGroup' : 'docker.viewTable')}
              aria-label={t(v === 'group' ? 'docker.viewGroup' : 'docker.viewTable')}
              className={`cursor-pointer px-2.5 py-1.5 ${cview === v ? 'bg-accent-soft/60 text-accent-fg' : 'text-muted hover:bg-hover'}`}
              onClick={() => {
                setCview(v)
                localStorage.setItem(LS_CVIEW, v)
              }}
            >
              <DIcon name={v === 'group' ? 'list' : 'table'} size={15} />
            </button>
          ))}
        </div>
      )}
    </div>
  )

  // ───────── tab Container ─────────
  const statePill = (c: DockerContainerDto) => {
    const k = dockerTone(c)
    const label = c.health === 'unhealthy' ? t('docker.st.unhealthy') : t(STATE_LABEL[c.state], { code: c.exitCode ?? '?' })
    return (
      <span className="ui-status inline-flex max-w-full items-center gap-1 px-2 py-px text-[10px] whitespace-nowrap" style={{ '--tone': TONE_COLOR[k] } as CSSProperties} title={c.status}>
        <DIcon name={c.state === 'running' && k === 'running' ? 'play' : TONE_ICON[k]} size={9} />
        <span className="truncate">{label}</span>
      </span>
    )
  }
  const healthMark = (c: DockerContainerDto) =>
    c.health && (
      <span className={c.health === 'healthy' ? 'text-success' : c.health === 'unhealthy' ? 'text-danger' : 'text-warning'} title={t(`docker.health.${c.health}` as I18nKey)}>
        <DIcon name="heart" size={12} />
      </span>
    )
  const portsCell = (c: DockerContainerDto) => {
    const ps = parseDockerPorts(c.ports)
    if (ps.length === 0) return <span className="text-subtle">—</span>
    const first = ps.find((p) => p.hostPort !== null) ?? ps[0]!
    const text = first.hostPort !== null ? `${dockerPortAddr(first)}→${first.target}` : first.target
    return (
      <span className="text-muted flex min-w-0 items-center gap-1" title={c.ports}>
        <span className="truncate">{text}</span>
        {ps.length > 1 && <span className="text-subtle shrink-0">+{ps.length - 1}</span>}
      </span>
    )
  }

  const colgroup = (withProject: boolean) => {
    const K = COLS[withProject ? 'table' : 'group']
    return (
      <colgroup>
        <col className="w-[34px]" />
        <col />
        {withProject && <col className={`w-[130px] ${K.project[0]}`} />}
        <col className={`w-[18%] ${K.image[0]}`} />
        <col className="w-[118px]" />
        <col className={`w-[118px] ${K.uptime[0]}`} />
        <col className={`w-[150px] ${K.ports[0]}`} />
        <col className="w-[96px]" />
        <col className="w-[96px]" />
        <col className={`w-[140px] ${K.ram[0]}`} />
        <col className="w-[118px]" />
      </colgroup>
    )
  }
  const sortHead = (k: SortBy, label: string) =>
    cview === 'table' ? (
      <button type="button" className={`cursor-pointer uppercase ${sortBy === k ? 'text-content' : 'hover:text-content'}`} onClick={() => setSortBy(k)}>
        {label}
        {sortBy === k && (k === 'name' ? ' ▲' : ' ▼')}
      </button>
    ) : (
      label
    )
  const thead = (withProject: boolean, all: DockerContainerDto[]) => {
    const names = all.map((c) => c.name)
    const allOn = names.length > 0 && names.every((n) => checked.has(n))
    const K = COLS[withProject ? 'table' : 'group']
    return (
      <thead className="text-subtle text-left text-[10px] tracking-wider uppercase">
        <tr>
          <th className="px-2 py-1.5">
            <input type="checkbox" className="accent-accent" aria-label={t('docker.bulk.all')} checked={allOn} onChange={(e) => toggleChecked(names, e.target.checked)} />
          </th>
          <th className="px-2 py-1.5 font-medium">{sortHead('name', 'Container')}</th>
          {withProject && <th className={`px-2 py-1.5 font-medium ${K.project[1]}`}>Project</th>}
          <th className={`px-2 py-1.5 font-medium ${K.image[1]}`}>{t('docker.colImage')}</th>
          <th className="px-2 py-1.5 font-medium">{t('docker.colStatus')}</th>
          <th className={`px-2 py-1.5 font-medium ${K.uptime[1]}`}>Uptime</th>
          <th className={`px-2 py-1.5 font-medium ${K.ports[1]}`}>{t('docker.colPorts')}</th>
          <th className="px-2 py-1.5 text-right font-medium">{sortHead('cpu', 'CPU %')}</th>
          <th className="px-2 py-1.5 text-right font-medium">{sortHead('mem', 'RAM %')}</th>
          <th className={`px-2 py-1.5 text-right font-medium ${K.ram[1]}`}>RAM</th>
          <th className="px-2 py-1.5 text-right font-medium">{t('docker.colActions')}</th>
        </tr>
      </thead>
    )
  }
  const row = (c: DockerContainerDto, withProject: boolean) => {
    const K = COLS[withProject ? 'table' : 'group']
    return (
    <tr key={c.id} className="proc-row group hover:bg-hover cursor-pointer" data-sel={sel === c.name || undefined} onClick={() => selectC(c.name)}>
      <td className="px-2 py-1.5" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" className="accent-accent" aria-label={c.name} checked={checked.has(c.name)} onChange={(e) => toggleChecked([c.name], e.target.checked)} />
      </td>
      <td className="px-2 py-1.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="size-1.5 shrink-0 rounded-full" style={{ background: TONE_COLOR[dockerTone(c)] }} />
          <span className="text-content truncate font-mono" title={c.name}>
            {c.name}
          </span>
        </span>
      </td>
      {withProject && (
        <td className={`truncate px-2 py-1.5 ${K.project[1]}`}>
          {c.project ? (
            <span className="inline-flex max-w-full items-center gap-1.5">
              <span className="size-2 shrink-0 rounded-sm" style={{ background: colorOf(c.project) }} />
              <span className="text-muted truncate">{c.project}</span>
            </span>
          ) : (
            <span className="text-subtle">—</span>
          )}
        </td>
      )}
      <td className={`text-subtle truncate px-2 py-1.5 font-mono ${K.image[1]}`} title={c.image}>
        {c.image.startsWith('sha256:') ? `sha256:${shortId(c.image)}…` : c.image}
      </td>
      <td className="px-2 py-1.5">{statePill(c)}</td>
      <td className={`text-muted px-2 py-1.5 ${K.uptime[1]}`}>
        <span className="flex min-w-0 items-center gap-1" title={c.status}>
          <span className="truncate">{stripDockerHealth(c.status)}</span>
          {healthMark(c)}
        </span>
      </td>
      <td className={`px-2 py-1.5 font-mono ${K.ports[1]}`}>{portsCell(c)}</td>
      <td className="px-2 py-1.5 font-mono">
        <Meter value={c.cpuPct} max={cpuMax} warnAt={80} />
      </td>
      <td className="px-2 py-1.5 font-mono">
        <Meter value={c.memPct} max={100} warnAt={80} />
      </td>
      <td className={`text-muted truncate px-2 py-1.5 text-right font-mono whitespace-nowrap ${K.ram[1]}`} title={c.memUsage ?? undefined}>
        {c.memUsage ?? '—'}
      </td>
      <td className="px-1 py-1">{rowActions(c)}</td>
    </tr>
    )
  }

  const groupActions = (p: ComposeProject, labeled = false): ReactNode => {
    const names = p.containers.map((c) => c.name)
    const what = p.project ? t('docker.whatProject', { name: p.project, n: names.length }) : t('docker.whatStandalone', { n: names.length })
    const up = p.containers.filter(isUp).length
    const items: MenuItem[] = [
      { label: t('docker.compose.logs'), icon: 'log', run: () => composeCmd(p, 'logs') && copyAndOpen(composeCmd(p, 'logs')!), disabled: !composeCmd(p, 'logs'), title: composeCmd(p, 'logs') ?? t('docker.compose.noDir') },
      { label: t('docker.compose.up'), icon: 'refresh', run: () => composeCmd(p, 'up') && copyAndOpen(composeCmd(p, 'up')!), disabled: !composeCmd(p, 'up'), title: composeCmd(p, 'up') ?? t('docker.compose.noDir') },
      ...(p.workingDir ? [{ label: t('docker.copyDir'), icon: 'folder' as const, run: () => copyText(p.workingDir!) }] : [])
    ]
    if (labeled) {
      const b = 'inline-flex items-center gap-1.5 !px-2.5 !py-1 !text-[11px]'
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button variant="primary" className={b} disabled={acting || up === names.length} title={what} onClick={() => ask('start', names, what)}>
            <DIcon name="play" size={11} /> {t('docker.start')}
          </Button>
          <Button className={b} disabled={acting || up === 0} title={what} onClick={() => ask('stop', names, what)}>
            <DIcon name="stop" size={11} /> {t('docker.stop')}
          </Button>
          <Button className={b} disabled={acting} title={what} onClick={() => ask('restart', names, what)}>
            <DIcon name="refresh" size={11} /> {t('docker.restart')}
          </Button>
          {p.project !== null && menu(`pd:${keyOf(p)}`, items)}
        </div>
      )
    }
    return (
      <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
        <IconBtn boxed icon="play" title={`${t('docker.start')} · ${what}`} act="g-start" disabled={acting || up === names.length} onClick={() => ask('start', names, what)} />
        <IconBtn boxed icon="stop" title={`${t('docker.stop')} · ${what}`} act="g-stop" disabled={acting || up === 0} onClick={() => ask('stop', names, what)} />
        <IconBtn boxed icon="refresh" title={`${t('docker.restart')} · ${what}`} act="g-restart" disabled={acting} onClick={() => ask('restart', names, what)} />
        {p.project !== null && menu(`g:${keyOf(p)}`, items)}
      </div>
    )
  }

  const groupView = visibleProjects.map((p) => {
    const key = keyOf(p)
    const isCollapsed = collapsed.has(key)
    const color = colorOf(key)
    return (
      <section key={key} className="dk-group ui-card mb-3" style={{ '--proj': color } as CSSProperties} data-group={key}>
        <header className={`flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 ${isCollapsed ? '' : 'border-edge border-b'}`}>
          <button
            type="button"
            className="text-subtle hover:text-content cursor-pointer"
            aria-expanded={!isCollapsed}
            aria-label={t(isCollapsed ? 'procs.expand' : 'procs.collapse')}
            onClick={() =>
              setCollapsed((cur) => {
                const next = new Set(cur)
                if (next.has(key)) next.delete(key)
                else next.add(key)
                return next
              })
            }
          >
            <DIcon name="chevron" size={15} className={`transition-transform ${isCollapsed ? '' : 'rotate-90'}`} />
          </button>
          <span style={{ color }}>
            <DIcon name="stack" size={18} />
          </span>
          <h4 className="text-content min-w-0 truncate text-sm font-semibold" title={nameOf(p)}>
            {nameOf(p)}
          </h4>
          <span className="dk-badge shrink-0 px-2 py-px text-[10px]">{p.project ? 'Compose' : t('docker.standaloneShort')}</span>
          {p.state !== 'running' && (
            <span className="ui-status shrink-0 px-2 py-px text-[10px]" style={{ '--tone': STATE_COLOR[p.state] } as CSSProperties}>
              {t(STATE_KEY[p.state])}
            </span>
          )}
          <span className="min-w-2 flex-1" />
          <span className="text-subtle text-[11px] tabular-nums">
            {isCollapsed && <span className="mr-2">{t('docker.count', { n: p.containers.length })}</span>}
            <span className="hidden @3xl:inline">
              CPU {p.cpuPct !== null ? `${p.cpuPct.toFixed(1)}%` : '–'} · RAM {fmtMem(p.memBytes)}
            </span>
          </span>
          {groupActions(p)}
        </header>
        {!isCollapsed && (
          <table className="w-full table-fixed text-[11px]">
            {colgroup(false)}
            {thead(false, p.containers)}
            <tbody className="divide-edge/50 divide-y">{p.containers.map((c) => row(c, false))}</tbody>
          </table>
        )}
      </section>
    )
  })

  const sorted = [...visible].sort((a, b) =>
    sortBy === 'cpu'
      ? (b.cpuPct ?? -1) - (a.cpuPct ?? -1) || a.name.localeCompare(b.name)
      : sortBy === 'mem'
        ? (b.memPct ?? -1) - (a.memPct ?? -1) || a.name.localeCompare(b.name)
        : a.name.localeCompare(b.name, undefined, { numeric: true })
  )
  const tableView = (
    <section className="ui-card">
      <table className="w-full table-fixed text-[11px]">
        {colgroup(true)}
        {thead(true, sorted)}
        <tbody className="divide-edge/50 divide-y">{sorted.map((c) => row(c, true))}</tbody>
      </table>
    </section>
  )

  const bulkBar = checkedNames.length > 0 && (
    <div className="dk-bulk ui-card sticky top-0 z-20 mb-3 flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
      <span className="text-content font-medium">{t('docker.bulk.selected', { n: checkedNames.length })}</span>
      {(['start', 'stop', 'restart'] as const).map((a) => (
        <Button
          key={a}
          className="inline-flex items-center gap-1.5 !px-2.5 !py-1 !text-xs"
          disabled={acting}
          data-act={`bulk-${a}`}
          onClick={() => ask(a, checkedNames, t('docker.whatMany', { n: checkedNames.length }))}
        >
          <DIcon name={ACTION_ICON[a]} size={12} /> {t(ACTION_KEY[a])}
        </Button>
      ))}
      <button type="button" className="text-subtle hover:text-content ml-auto cursor-pointer" onClick={() => setChecked(new Set())}>
        {t('docker.bulk.clear')}
      </button>
    </div>
  )

  const selC = sel ? (byName.get(sel) ?? null) : null
  const containerDetail = selC && (
    <ContainerDetail
      c={selC}
      t={t}
      color={colorOf(selC.project ?? STANDALONE)}
      statePill={statePill(selC)}
      acting={acting}
      onClose={() => setSel(null)}
      onAction={(a) => ask(a, [selC.name], t('docker.whatOne', { name: selC.name }))}
      onLogs={(m) => openLogs(selC.name, m)}
      onShell={() => openShell(selC.name)}
      onCopy={copyText}
      onProject={() => {
        pickTab('compose')
        pickProject(selC.project ?? STANDALONE)
      }}
    />
  )

  const emptyBox = (text: string, art = false) => (
    <div className="ui-card text-subtle flex flex-col items-center gap-2 px-4 py-10 text-center text-xs">
      {art && <DockerHub size={150} lit={false} />}
      <span>{text}</span>
    </div>
  )
  const needHost = !hostId || !host
  const noData = !snap && (busy ? emptyBox(t('docker.loading'), true) : !error ? emptyBox(t('docker.pickFirst'), true) : null)

  const containersTab = (
    <div className={`grid gap-4 ${selC ? '@6xl/dk:grid-cols-[minmax(0,1fr)_23rem]' : ''}`}>
      <div className="@container min-w-0">
        {bulkBar}
        {selC && <div className="mb-3 @6xl/dk:hidden">{containerDetail}</div>}
        {snap && containers.length === 0 && emptyBox(t('docker.empty'), true)}
        {snap && containers.length > 0 && visible.length === 0 && emptyBox(t('procs.empty'))}
        {visible.length > 0 && (cview === 'group' ? groupView : tableView)}
        {snap && containers.length > 0 && <p className="text-subtle mt-2 max-w-4xl text-[10px] leading-relaxed">{t('docker.note')}</p>}
      </div>
      {selC && (
        <aside className="hidden min-w-0 @6xl/dk:sticky @6xl/dk:top-0 @6xl/dk:block @6xl/dk:self-start">
          {containerDetail}
        </aside>
      )}
    </div>
  )

  // ───────── tab Compose ─────────
  const projDetail = curProj && (
    <ProjectDetail
      p={curProj}
      name={nameOf(curProj)}
      color={colorOf(keyOf(curProj))}
      t={t}
      acting={acting}
      actions={groupActions(curProj, true)}
      onClose={() => {
        setProjClosed(true)
        setProjKey(null)
        setProjPicked(false)
      }}
      onContainer={goContainer}
      onCopy={copyText}
    />
  )

  const projParts = ((): DonutPart[] => {
    const named = [...projects].sort((a, b) => b.containers.length - a.containers.length || nameOf(a).localeCompare(nameOf(b)))
    let shown = named.filter((p) => colorOf(keyOf(p)) !== 'var(--pu-other)').slice(0, PALETTE.length)
    // Chỉ còn đúng MỘT nhóm ngoài bảng màu: gọi nó bằng tên (xám), đừng gọi là "khác"
    if (named.length - shown.length === 1) shown = named
    const rest = named.filter((p) => !shown.includes(p)).reduce((n, p) => n + p.containers.length, 0)
    const pct = (n: number): string => `${n} (${((n / Math.max(1, containers.length)) * 100).toFixed(1)}%)`
    return [
      ...shown.map((p) => ({ key: keyOf(p), label: nameOf(p), value: p.containers.length, text: pct(p.containers.length), color: colorOf(keyOf(p)) })),
      ...(rest > 0 ? [{ key: OTHER, label: t('procs.other'), value: rest, text: pct(rest), color: 'var(--pu-other)' }] : [])
    ]
  })()
  const toneParts: DonutPart[] = (['running', 'problem', 'paused', 'stopped'] as const).map((k) => ({
    key: k,
    label: t(TONE_SHORT[k]),
    value: summary[k],
    text: `${summary[k]} (${((summary[k] / Math.max(1, summary.total)) * 100).toFixed(1)}%)`,
    color: TONE_COLOR[k]
  }))
  const legend = (parts: DonutPart[], onPick: (key: string) => void, isOn: (key: string) => boolean) => (
    <ul className="min-w-0 flex-1 space-y-1 text-[11px]">
      {parts.map((p) => (
        <li key={p.key}>
          <button
            type="button"
            disabled={p.key === OTHER}
            onClick={() => onPick(p.key)}
            className={`flex w-full min-w-0 items-center gap-2 rounded px-1 text-left ${p.key === OTHER ? 'cursor-default' : 'hover:bg-hover cursor-pointer'} ${isOn(p.key) ? 'bg-hover' : ''}`}
          >
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: p.color }} />
            <span className="text-content min-w-0 flex-1 truncate">{p.label}</span>
            <span className="text-muted shrink-0 font-mono tabular-nums">{p.text}</span>
          </button>
        </li>
      ))}
    </ul>
  )
  const charts = (
    <div className="mt-4 grid gap-3 @4xl/dk:grid-cols-3">
      <section className="ui-card p-3">
        <h3 className="text-content mb-2 text-xs font-semibold" title={t('docker.chart.trendTip')}>
          {t('docker.chart.trend')} <span className="text-subtle cursor-help font-normal">ⓘ</span>
        </h3>
        <HostTrend points={hist} labels={{ cpu: t('docker.kpi.cpu'), mem: t('docker.kpi.mem'), empty: t('docker.chart.trendEmpty') }} />
      </section>
      <section className="ui-card p-3">
        <h3 className="text-content mb-2 text-xs font-semibold">{t('docker.chart.byProject')}</h3>
        <div className="flex items-center gap-3">
          <UserDonut parts={projParts} center={String(containers.length)} sub={t('docker.chart.containers')} />
          {legend(projParts, (k) => pickProject(k), (k) => curProj !== null && keyOf(curProj) === k)}
        </div>
      </section>
      <section className="ui-card p-3">
        <h3 className="text-content mb-2 text-xs font-semibold">{t('docker.chart.byState')}</h3>
        <div className="flex items-center gap-3">
          <UserDonut parts={toneParts} center={String(summary.total)} sub={t('docker.chart.containers')} />
          {legend(toneParts, (k) => filterTone(k as DockerTone), (k) => tone === k)}
        </div>
      </section>
    </div>
  )

  const composeTab = (
    <div className={`grid gap-4 ${curProj ? '@6xl/dk:grid-cols-[minmax(0,1fr)_23rem]' : ''}`}>
      <div className="min-w-0">
        {curProj && projPicked && <div className="mb-3 @6xl/dk:hidden">{projDetail}</div>}
        {projects.length === 0 ? (
          emptyBox(t('docker.empty'), true)
        ) : (
          <section className="dk-topo-wrap ui-card p-4">
            <DockerTopology
              items={needle ? topoItems.filter((i) => i.name.toLowerCase().includes(needle) || i.p.containers.some(matchC)) : topoItems}
              selected={curProj ? keyOf(curProj) : null}
              onSelect={pickProject}
              hubTitle={host?.label ?? 'Docker'}
              hubSub={snap?.info?.serverVersion ? `Docker ${snap.info.serverVersion}` : t('docker.title')}
              t={t}
            />
          </section>
        )}
        {charts}
      </div>
      {curProj && <aside className="hidden min-w-0 @6xl/dk:sticky @6xl/dk:top-0 @6xl/dk:block @6xl/dk:self-start">{projDetail}</aside>}
    </div>
  )

  // ───────── tab Image / Volume / Network ─────────
  const images = (snap?.images ?? []).filter((i) => !needle || `${i.repository}:${i.tag}`.toLowerCase().includes(needle) || i.id.toLowerCase().includes(needle))
  const imageUsers = new Map((snap?.images ?? []).map((i) => [`${i.id}|${i.repository}|${i.tag}`, dockerImageUsers(i, containers)]))
  const imageMax = Math.max(1, ...images.map((i) => i.sizeBytes ?? 0))
  const unusedImages = (snap?.images ?? []).filter((i) => (imageUsers.get(`${i.id}|${i.repository}|${i.tag}`) ?? []).length === 0).length
  const usersCell = (names: string[]) =>
    names.length === 0 ? (
      <span className="ui-status px-2 py-px text-[10px]" style={{ '--tone': 'var(--c-muted)' } as CSSProperties}>
        {t('docker.unused')}
      </span>
    ) : (
      <span className="flex min-w-0 flex-wrap items-center gap-1" title={names.join('\n')}>
        {names.slice(0, 2).map((n) => (
          <button key={n} type="button" className="dk-chip max-w-40 cursor-pointer truncate px-1.5 py-px font-mono text-[10px]" onClick={() => goContainer(n)}>
            {n}
          </button>
        ))}
        {names.length > 2 && <span className="text-subtle text-[10px]">+{names.length - 2}</span>}
      </span>
    )
  const listHead = (title: string, extra?: ReactNode) => (
    <div className="border-edge flex flex-wrap items-center gap-2 border-b px-3 py-2">
      <span className="text-content text-xs font-semibold">{title}</span>
      {extra}
    </div>
  )
  const th = 'px-2 py-1.5 font-medium'
  const imagesTab = (
    <section className="ui-card @container">
      {listHead(
        t('docker.imagesTitle'),
        <span className="text-subtle ml-auto text-[11px]">{t('docker.imagesMeta', { n: snap?.images.length ?? 0, unused: unusedImages })}</span>
      )}
      <table className="w-full table-fixed text-[11px]">
        <colgroup>
          <col />
          <col className="hidden w-[110px] @3xl:table-column" />
          <col className="hidden w-[130px] @4xl:table-column" />
          <col className="w-[34%] @3xl:w-[28%]" />
          <col className="w-[180px]" />
        </colgroup>
        <thead className="text-subtle text-left text-[10px] tracking-wider uppercase">
          <tr>
            <th className={th}>{t('docker.colImage')}</th>
            <th className={`${th} hidden @3xl:table-cell`}>ID</th>
            <th className={`${th} hidden @4xl:table-cell`}>{t('docker.colCreated')}</th>
            <th className={th}>{t('docker.colUsedBy')}</th>
            <th className={`${th} text-right`}>{t('docker.colSize')}</th>
          </tr>
        </thead>
        <tbody className="divide-edge/50 divide-y">
          {(allImages ? images : images.slice(0, IMAGES_SHOWN)).map((i, index) => (
            <tr key={`${i.id}:${i.repository}:${i.tag}:${index}`} className="hover:bg-hover">
              <td className="px-2 py-1.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="text-subtle">
                    <DIcon name="image" size={13} />
                  </span>
                  <span className={`truncate font-mono ${i.dangling ? 'text-subtle' : 'text-content'}`} title={`${i.repository}:${i.tag}`}>
                    {i.repository}
                    <span className="text-subtle">:{i.tag}</span>
                  </span>
                  {i.dangling && <span className="border-warning/60 text-warning shrink-0 rounded border px-1 text-[9px]">{t('docker.imgDangling')}</span>}
                </span>
              </td>
              <td className="text-subtle hidden truncate px-2 py-1.5 font-mono @3xl:table-cell">{shortId(i.id)}</td>
              <td className="text-subtle hidden truncate px-2 py-1.5 @4xl:table-cell">{i.created || '—'}</td>
              <td className="px-2 py-1.5">{usersCell(imageUsers.get(`${i.id}|${i.repository}|${i.tag}`) ?? [])}</td>
              <td className="px-2 py-1.5">
                <div className="flex items-center justify-end gap-1.5 font-mono">
                  <span className="text-content whitespace-nowrap">{formatDockerBytes(i.sizeBytes)}</span>
                  <span className="bg-input inline-block h-1.5 w-20 shrink-0 overflow-hidden rounded-full">
                    <span className="dk-bar block h-full rounded-full" style={{ width: `${((i.sizeBytes ?? 0) / imageMax) * 100}%` }} />
                  </span>
                </div>
              </td>
            </tr>
          ))}
          {images.length === 0 && (
            <tr>
              <td colSpan={5} className="text-subtle px-2 py-6 text-center">
                {snap ? t('procs.empty') : '…'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {!allImages && images.length > IMAGES_SHOWN && (
        <button type="button" className="text-muted hover:text-content hover:bg-hover border-edge w-full cursor-pointer border-t px-2 py-1.5 text-[11px]" onClick={() => setAllImages(true)}>
          {t('docker.imgShowAll', { n: images.length })}
        </button>
      )}
      <p className="text-subtle border-edge border-t px-3 py-2 text-[10px] leading-relaxed">{t('docker.imagesNote')}</p>
    </section>
  )

  const volumes = (snap?.volumes ?? []).filter((v) => !needle || v.name.toLowerCase().includes(needle) || (v.project ?? '').toLowerCase().includes(needle))
  const volumeUsers = new Map((snap?.volumes ?? []).map((v) => [v.name, dockerVolumeUsers(v.name, containers)]))
  const unusedVolumes = (snap?.volumes ?? []).filter((v) => (volumeUsers.get(v.name) ?? []).length === 0).length
  const projCell = (project: string | null) =>
    project ? (
      <span className="inline-flex max-w-full items-center gap-1.5">
        <span className="size-2 shrink-0 rounded-sm" style={{ background: colorOf(project) }} />
        <span className="text-muted truncate">{project}</span>
      </span>
    ) : (
      <span className="text-subtle">—</span>
    )
  const volumesTab = (
    <section className="ui-card @container">
      {listHead(t('docker.volumesTitle'), <span className="text-subtle ml-auto text-[11px]">{t('docker.volumesMeta', { n: snap?.volumes.length ?? 0, unused: unusedVolumes })}</span>)}
      <table className="w-full table-fixed text-[11px]">
        <colgroup>
          <col />
          <col className="hidden w-[90px] @3xl:table-column" />
          <col className="w-[22%]" />
          <col className="w-[30%] @4xl:w-[24%]" />
          <col className="hidden w-[26%] @4xl:table-column" />
        </colgroup>
        <thead className="text-subtle text-left text-[10px] tracking-wider uppercase">
          <tr>
            <th className={th}>{t('docker.colName')}</th>
            <th className={`${th} hidden @3xl:table-cell`}>Driver</th>
            <th className={th}>Project</th>
            <th className={th}>{t('docker.colUsedBy')}</th>
            <th className={`${th} hidden @4xl:table-cell`}>Mountpoint</th>
          </tr>
        </thead>
        <tbody className="divide-edge/50 divide-y">
          {volumes.map((v) => (
            <tr key={v.name} className="hover:bg-hover">
              <td className="px-2 py-1.5">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="text-subtle">
                    <DIcon name="volume" size={13} />
                  </span>
                  <span className="text-content truncate font-mono" title={v.name}>
                    {anonVolume(v.name) ? `${v.name.slice(0, 12)}…` : v.name}
                  </span>
                  {anonVolume(v.name) && <span className="text-subtle border-edge shrink-0 rounded border px-1 text-[9px]">{t('docker.anonVolume')}</span>}
                </span>
              </td>
              <td className="text-muted hidden truncate px-2 py-1.5 @3xl:table-cell">{v.driver || '—'}</td>
              <td className="px-2 py-1.5">{projCell(v.project)}</td>
              <td className="px-2 py-1.5">{usersCell(volumeUsers.get(v.name) ?? [])}</td>
              <td className="text-subtle hidden px-2 py-1.5 font-mono @4xl:table-cell">
                <span className="block truncate text-left [direction:rtl]" title={v.mountpoint}>
                  {`‎${v.mountpoint || '—'}‎`}
                </span>
              </td>
            </tr>
          ))}
          {volumes.length === 0 && (
            <tr>
              <td colSpan={5} className="text-subtle px-2 py-6 text-center">
                {snap ? t('procs.empty') : '…'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="text-subtle border-edge border-t px-3 py-2 text-[10px] leading-relaxed">{t('docker.volumesNote')}</p>
    </section>
  )

  const networks = (snap?.networks ?? []).filter((n) => !needle || n.name.toLowerCase().includes(needle) || (n.project ?? '').toLowerCase().includes(needle))
  const networksTab = (
    <section className="ui-card @container">
      {listHead(t('docker.networksTitle'), <span className="text-subtle ml-auto text-[11px]">{t('docker.networksMeta', { n: snap?.networks.length ?? 0 })}</span>)}
      <table className="w-full table-fixed text-[11px]">
        <colgroup>
          <col />
          <col className="w-[90px]" />
          <col className="hidden w-[80px] @3xl:table-column" />
          <col className="hidden w-[20%] @3xl:table-column" />
          <col className="w-[34%] @3xl:w-[30%]" />
        </colgroup>
        <thead className="text-subtle text-left text-[10px] tracking-wider uppercase">
          <tr>
            <th className={th}>{t('docker.colName')}</th>
            <th className={th}>Driver</th>
            <th className={`${th} hidden @3xl:table-cell`}>Scope</th>
            <th className={`${th} hidden @3xl:table-cell`}>Project</th>
            <th className={th}>Container</th>
          </tr>
        </thead>
        <tbody className="divide-edge/50 divide-y">
          {networks.map((n) => {
            const users = dockerNetworkUsers(n.name, containers)
            const builtin = DOCKER_BUILTIN_NETWORKS.includes(n.name)
            return (
              <tr key={n.id || n.name} className="hover:bg-hover">
                <td className="px-2 py-1.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="text-subtle">
                      <DIcon name="network" size={13} />
                    </span>
                    <span className="text-content truncate font-mono" title={n.id}>
                      {n.name}
                    </span>
                    {builtin && <span className="text-subtle border-edge shrink-0 rounded border px-1 text-[9px]">{t('docker.netBuiltin')}</span>}
                    {n.internal && (
                      <span className="text-warning border-warning/60 shrink-0 rounded border px-1 text-[9px]" title={t('docker.netInternalTip')}>
                        internal
                      </span>
                    )}
                  </span>
                </td>
                <td className="text-muted truncate px-2 py-1.5">{n.driver || '—'}</td>
                <td className="text-subtle hidden truncate px-2 py-1.5 @3xl:table-cell">{n.scope || '—'}</td>
                <td className="hidden px-2 py-1.5 @3xl:table-cell">{projCell(n.project)}</td>
                <td className="px-2 py-1.5">{builtin && users.length === 0 ? <span className="text-subtle">—</span> : usersCell(users)}</td>
              </tr>
            )
          })}
          {networks.length === 0 && (
            <tr>
              <td colSpan={5} className="text-subtle px-2 py-6 text-center">
                {snap ? t('procs.empty') : '…'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  )

  // ───────── tab Dung lượng ─────────
  const diskError = disk && !disk.ok ? { text: disk.error ?? 'unknown', code: disk.errorCode } : null
  const diskTotals = dockerDiskTotals(disk?.usage ?? [])
  const pruneCommand = prune ? dockerPruneCommand(prune, sudo) : null
  const diskTab = (
    <>
      {diskError && renderError(diskError)}
      {disk === null && emptyBox(t(diskBusy ? 'docker.diskLoading' : 'docker.diskPick'))}
      {disk?.ok && (
        <>
          <section className="ui-card mb-3 px-4 py-3">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="text-content text-2xl leading-none font-semibold tabular-nums">{formatDockerBytes(diskTotals.sizeBytes)}</span>
              <span className="text-muted text-xs">{t('docker.diskTotal')}</span>
              <span className="text-warning ml-auto text-lg font-semibold tabular-nums">{formatDockerBytes(diskTotals.reclaimBytes)}</span>
              <span className="text-muted text-xs">{t('docker.diskReclaim')}</span>
            </div>
            <div className="bg-input mt-2.5 flex h-2.5 gap-0.5 overflow-hidden rounded-full">
              {disk.usage.map(
                (u, i) =>
                  (u.sizeBytes ?? 0) > 0 && (
                    <div
                      key={u.label}
                      className="h-full"
                      style={{ width: `${((u.sizeBytes ?? 0) / Math.max(1, diskTotals.sizeBytes)) * 100}%`, background: PALETTE[i % PALETTE.length] }}
                      title={`${DISK_KEY[u.kind] ? t(DISK_KEY[u.kind]!) : u.label}: ${formatDockerBytes(u.sizeBytes)}`}
                    />
                  )
              )}
            </div>
          </section>
          <div className="mb-3 grid gap-3 @2xl/dk:grid-cols-2 @5xl/dk:grid-cols-4">
            {disk.usage.map((u, i) => {
              const size = u.sizeBytes ?? 0
              const reclaim = Math.min(size, u.reclaimBytes ?? 0)
              const kindKey = DISK_KEY[u.kind]
              return (
                <section key={u.label} className="ui-card flex flex-col gap-1.5 px-3 py-2.5">
                  <div className="flex items-center gap-1.5">
                    <span style={{ color: PALETTE[i % PALETTE.length] }}>
                      <DIcon name={DISK_ICON[u.kind]} size={15} />
                    </span>
                    <span className="text-content min-w-0 truncate text-xs font-medium">{kindKey ? t(kindKey) : u.label}</span>
                    {u.total !== null && <span className="text-subtle ml-auto text-[10px] whitespace-nowrap tabular-nums">{t('docker.diskInUse', { active: u.active ?? '?', total: u.total })}</span>}
                  </div>
                  <span className="text-content text-lg leading-none font-semibold tabular-nums">{formatDockerBytes(u.sizeBytes)}</span>
                  {/* Phần vàng = Docker cho là bỏ được; phần còn lại đang có container dùng */}
                  <span className="bg-input flex h-1.5 gap-0.5 overflow-hidden rounded-full">
                    {size > 0 && <span className="bg-edge-strong h-full" style={{ width: `${((size - reclaim) / size) * 100}%` }} />}
                    {size > 0 && reclaim > 0 && <span className="bg-warning h-full" style={{ width: `${(reclaim / size) * 100}%` }} />}
                  </span>
                  <span className={`text-[11px] tabular-nums ${reclaim > 0 ? 'text-warning' : 'text-subtle'}`}>
                    {u.reclaimBytes === null ? '—' : t('docker.diskReclaimOf', { size: formatDockerBytes(u.reclaimBytes) })}
                  </span>
                  <div className="mt-auto flex flex-wrap gap-1 pt-0.5">
                    {DOCKER_PRUNE_BY_KIND[u.kind].map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => setPrune(kind)}
                        title={dockerPruneCommand(kind, sudo) ?? undefined}
                        className="ui-tbtn border-edge text-muted hover:text-content hover:bg-hover inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]"
                      >
                        <DIcon name="copy" size={11} /> {t(PRUNE_LABEL[kind])}
                      </button>
                    ))}
                  </div>
                </section>
              )
            })}
          </div>
        </>
      )}
      <p className="text-subtle mt-1 max-w-4xl text-[10px] leading-relaxed">{t('docker.diskNote')}</p>
    </>
  )

  // ───────── cả fleet ─────────
  const fleetTotal = Object.keys(fleet).length
  const fleetHosts = hosts
    .filter((h) => fleet[h.id])
    // Host có container sự cố đứng đầu, rồi host có container, rồi host lỗi/không có Docker
    .sort((a, b) => {
      const rank = (id: string): number => {
        const cell = fleet[id]
        if (!cell || cell.status !== 'done') return cell?.status === 'error' ? 3 : 2
        return (cell.summary?.problem ?? 0) > 0 ? 0 : 1
      }
      return rank(a.id) - rank(b.id) || a.label.localeCompare(b.label, undefined, { numeric: true })
    })
  const fleetView = (
    <>
      {pickerOpen ? (
        <FleetHostPicker hosts={hosts} groups={groups} workspaces={workspaces} memo={fleetMemo} selected={fleetSel} onChange={pickFleet} t={t} />
      ) : (
        <div className="ui-card text-muted mb-4 flex min-w-0 flex-wrap items-center gap-2 px-3 py-2 text-xs">
          <span className="text-content font-medium">{t('docker.fleet.picked', { n: fleetPicked.length, total: hosts.length })}</span>
          <span className="text-subtle min-w-0 flex-1 truncate" title={fleetPicked.map((h) => h.label).join(', ')}>
            {fleetPicked.map((h) => h.label).join(', ')}
          </span>
          <Button className="!px-2.5 !py-1 !text-xs" disabled={scanning} onClick={() => setPickerOpen(true)} data-act="fleet-change">
            {t('docker.fleet.change')}
          </Button>
        </div>
      )}
      {fleetTotal === 0 && !pickerOpen && emptyBox(t('docker.fleetHint'), true)}
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}>
        {fleetHosts.map((h) => {
          const cell = fleet[h.id]!
          const s = cell.summary
          const problem = (s?.problem ?? 0) > 0
          const errKey = cell.errorCode ? ERROR_KEY[cell.errorCode] : undefined
          const toneVar = problem ? 'var(--c-danger)' : cell.status === 'done' && (s?.running ?? 0) > 0 ? 'var(--c-success)' : 'var(--c-muted)'
          return (
            <button
              key={h.id}
              type="button"
              onClick={() => {
                setMode('host')
                pickTab('containers')
                pickHost(h.id)
              }}
              title={cell.status === 'error' ? cell.error : undefined}
              className="dk-fleet ui-card hover:bg-hover flex cursor-pointer flex-col gap-1 px-3 py-2.5 text-left"
              style={{ '--tone': toneVar } as CSSProperties}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span style={{ color: toneVar }}>
                  <DIcon name="cube" size={15} />
                </span>
                <span className="text-content truncate text-xs font-semibold">{h.label}</span>
              </span>
              {/* host không thuộc nhóm nào vẫn giữ dòng này (khoảng trắng không ngắt) để các ô cao bằng nhau */}
              <span className="text-subtle truncate text-[10px]">{groupName(h.groupId) || '\u00a0'}</span>
              {cell.status === 'pending' && <span className="text-subtle text-[11px]">{t('docker.fleetPending')}</span>}
              {cell.status === 'scanning' && <span className="text-accent-fg text-[11px]">{t('docker.fleetScanning')}</span>}
              {cell.status === 'error' && <span className="text-subtle line-clamp-2 text-[11px] leading-snug">{errKey ? t(errKey) : (cell.error ?? '').slice(0, 80)}</span>}
              {cell.status === 'done' && s && s.total === 0 && <span className="text-subtle text-[11px]">{t('docker.fleetNone')}</span>}
              {cell.status === 'done' && s && s.total > 0 && (
                <>
                  <span className="flex items-baseline gap-1.5">
                    <span className="text-success text-xl leading-none font-semibold tabular-nums">{s.running}</span>
                    <span className="text-muted text-[11px]">{t('docker.fleetRunning', { total: s.total })}</span>
                  </span>
                  <span className={`text-[11px] ${problem ? 'text-danger' : 'text-subtle'}`}>{problem ? t('docker.fleetProblem', { n: s.problem }) : t('docker.fleetOk')}</span>
                  <span className="bg-input flex h-1 overflow-hidden rounded-full">
                    {(['running', 'problem', 'paused', 'stopped'] as const).map(
                      (key) => s[key] > 0 && <span key={key} className="h-full" style={{ width: `${(s[key] / s.total) * 100}%`, background: TONE_COLOR[key] }} />
                    )}
                  </span>
                </>
              )}
            </button>
          )
        })}
      </div>
      {fleetTotal > 0 && <p className="text-subtle mt-3 max-w-4xl text-[10px] leading-relaxed">{t('docker.fleetNote')}</p>}
    </>
  )

  const body = ((): ReactNode => {
    if (mode === 'fleet') return fleetView
    if (needHost) return emptyBox(t('docker.pickFirst'), true)
    if (tab === 'disk') return diskTab
    return (
      <>
        {error && renderError(error)}
        {noData}
        {snap && tab === 'containers' && containersTab}
        {snap && tab === 'compose' && composeTab}
        {snap && tab === 'images' && imagesTab}
        {snap && tab === 'volumes' && volumesTab}
        {snap && tab === 'networks' && networksTab}
      </>
    )
  })()

  return (
    <ModalOrPanel embedded title={t('docker.title')}>
      <div className="@container/dk w-full">
        {header}
        {contextBar}
        {mode === 'host' && !needHost && kpis}
        {mode === 'host' && !needHost && tabsRow}
        {body}
      </div>

      {logs && mode === 'host' && hostId && (
        <DockerLogDock
          key={`${hostId}|${sudo}|${logs.name}|${logs.n}`}
          hostId={hostId}
          hostLabel={host?.label ?? ''}
          name={logs.name}
          sudo={sudo}
          initial={logs.mode}
          onClose={() => setLogs(null)}
          t={t}
        />
      )}

      {confirm && (
        <ConfirmModal
          title={`docker ${confirm.action}`}
          tone={confirm.action === 'start' ? 'primary' : 'danger'}
          message={
            <>
              {t('docker.confirmWhat', { action: confirm.action, what: confirm.what, host: host?.label ?? '' })}
              {confirm.names.length > 1 && (
                <div className="bg-input text-muted mt-2 max-h-32 overflow-y-auto rounded px-2 py-1 font-mono text-[11px] leading-relaxed">{confirm.names.join('\n')}</div>
              )}
              {isProduction && <div className="text-danger mt-2 font-medium">{t('docker.confirmProduction')}</div>}
            </>
          }
          confirmLabel={t(ACTION_KEY[confirm.action])}
          onConfirm={() => {
            const c = confirm
            setConfirm(null)
            void runAction(c)
          }}
          onCancel={() => setConfirm(null)}
        />
      )}

      {prune && pruneCommand && (
        <ConfirmModal
          title={t('docker.pruneTitle')}
          message={
            <>
              <code className="bg-app text-content block rounded px-2 py-1 font-mono text-xs break-all select-text">{pruneCommand}</code>
              <div className="mt-2">{t(PRUNE_WARN[prune])}</div>
              <div className="text-muted mt-2 text-xs">{t('docker.pruneNote', { host: host?.label ?? '' })}</div>
              {isProduction && <div className="text-danger mt-2 font-medium">{t('docker.confirmProduction')}</div>}
            </>
          }
          confirmLabel={t('docker.pruneCopy')}
          onConfirm={() => {
            const command = pruneCommand
            setPrune(null)
            void navigator.clipboard.writeText(command).then(() => push(t('docker.pruneCopied', { command }), 'info'))
          }}
          onCancel={() => setPrune(null)}
        />
      )}

      {runOpen && (
        <DockerRunDialog
          hostLabel={host?.label ?? ''}
          networks={(snap?.networks ?? []).map((n) => n.name).filter((n) => n !== 'none')}
          sudo={sudo}
          production={isProduction}
          onCancel={() => setRunOpen(false)}
          onCopy={(command) => {
            setRunOpen(false)
            copyAndOpen(command)
          }}
          t={t}
        />
      )}
    </ModalOrPanel>
  )
}

// ───────────────────────── mảnh nhỏ ─────────────────────────

function IconBtn({
  icon,
  title,
  onClick,
  disabled,
  act,
  boxed,
  expanded
}: {
  icon: DIconName
  title: string
  onClick: () => void
  disabled?: boolean
  act?: string
  boxed?: boolean
  expanded?: boolean
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-expanded={expanded}
      disabled={disabled}
      data-act={act}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className={`text-subtle hover:text-content hover:bg-hover inline-flex cursor-pointer items-center justify-center rounded disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent ${
        boxed ? 'dk-ibtn size-7' : 'size-6'
      }`}
    >
      <DIcon name={icon} size={boxed ? 14 : 13} />
    </button>
  )
}

/** Số + thanh ngang ngay trong ô: lướt mắt theo cột là thấy container nào trội. */
function Meter({ value, max, warnAt }: { value: number | null; max: number; warnAt: number }) {
  if (value === null) return <span className="text-subtle block text-right">—</span>
  const warn = value >= warnAt
  return (
    <div className="flex items-center justify-end gap-1.5">
      <span className={`tabular-nums ${warn ? 'text-warning' : 'text-content'}`}>{value.toFixed(1)}</span>
      <span className="bg-input inline-block h-1.5 w-11 shrink-0 overflow-hidden rounded-full">
        <span className={`block h-full rounded-full ${warn ? 'bg-warning' : 'dk-bar'}`} style={{ width: `${Math.min(100, Math.max(2, (value / max) * 100))}%` }} />
      </span>
    </div>
  )
}

function Kpi({
  icon,
  tone,
  label,
  value,
  on,
  alert,
  title,
  onClick,
  children
}: {
  icon: DIconName
  tone: string
  label: string
  value: number | null
  on: boolean
  alert?: boolean
  title?: string
  onClick: () => void
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={onClick}
      className="dk-kpi ui-card flex min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 text-left"
      style={{ '--tone': tone } as CSSProperties}
      data-alert={alert || undefined}
    >
      <span className="dk-kpi-icon flex size-10 shrink-0 items-center justify-center rounded-full">
        <DIcon name={icon} size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="text-muted block truncate text-[11px]">{label}</span>
        <span className={`block text-2xl leading-tight font-semibold tabular-nums ${alert ? 'text-danger' : 'text-content'}`}>{value ?? '–'}</span>
        {children}
      </span>
    </button>
  )
}

function Metric({ icon, label, sub, tip, children }: { icon: DIconName; label: string; sub?: string; tip?: string; children: ReactNode }) {
  return (
    <div className="dk-kpi ui-card flex min-w-0 items-center gap-3 px-3 py-2.5" title={tip} style={{ '--tone': 'var(--tone-cyan)' } as CSSProperties}>
      <span className="dk-kpi-icon flex size-10 shrink-0 items-center justify-center rounded-lg">
        <DIcon name={icon} size={19} />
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

function DRow({ icon, k, children }: { icon: DIconName; k: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)] items-start gap-2 py-1.5">
      <dt className="text-muted flex items-center gap-1.5">
        <span className="text-subtle shrink-0">
          <DIcon name={icon} size={13} />
        </span>
        <span className="truncate">{k}</span>
      </dt>
      <dd className="text-content min-w-0 text-right break-words">{children}</dd>
    </div>
  )
}

function CopyBtn({ text, onCopy, t }: { text: string; onCopy: (s: string) => void; t: T }) {
  return (
    <button type="button" className="text-subtle hover:text-content ml-1 inline-flex cursor-pointer align-middle" title={t('docker.copy')} aria-label={t('docker.copy')} onClick={() => onCopy(text)}>
      <DIcon name="copy" size={12} />
    </button>
  )
}

function ContainerDetail({
  c,
  t,
  color,
  statePill,
  acting,
  onClose,
  onAction,
  onLogs,
  onShell,
  onCopy,
  onProject
}: {
  c: DockerContainerDto
  t: T
  color: string
  statePill: ReactNode
  acting: boolean
  onClose: () => void
  onAction: (a: DockerActionDto) => void
  onLogs: (m: 'tail' | 'follow') => void
  onShell: () => void
  onCopy: (s: string) => void
  onProject: () => void
}) {
  const k = dockerTone(c)
  const ports = parseDockerPorts(c.ports)
  const btn = 'inline-flex items-center gap-1.5 !px-2.5 !py-1 !text-[11px]'
  return (
    <section className="dk-detail ui-card p-4" style={{ '--proj': color } as CSSProperties}>
      <div className="mb-1 flex min-w-0 items-center gap-2">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg" style={{ color: TONE_COLOR[k], background: `color-mix(in srgb, ${TONE_COLOR[k]} 14%, transparent)` }}>
          <DIcon name="cube" size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-content truncate font-mono text-sm font-semibold" title={c.name}>
            {c.name}
          </h3>
          <div className="text-subtle truncate font-mono text-[11px]" title={c.image}>
            {c.image}
          </div>
        </div>
        <button type="button" className="text-subtle hover:text-content cursor-pointer self-start px-1" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="mt-2 mb-3 flex flex-wrap items-center gap-1.5">
        {statePill}
        {c.health && <span className="text-subtle text-[11px]">{t(`docker.health.${c.health}` as I18nKey)}</span>}
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        {isUp(c) ? (
          <Button className={btn} disabled={acting} onClick={() => onAction('stop')} data-act="d-stop">
            <DIcon name="stop" size={11} /> {t('docker.stop')}
          </Button>
        ) : (
          <Button variant="primary" className={btn} disabled={acting} onClick={() => onAction('start')} data-act="d-start">
            <DIcon name="play" size={11} /> {t('docker.start')}
          </Button>
        )}
        <Button className={btn} disabled={acting} onClick={() => onAction('restart')}>
          <DIcon name="refresh" size={11} /> {t('docker.restart')}
        </Button>
        <Button className={btn} onClick={() => onLogs('tail')}>
          <DIcon name="log" size={11} /> Log
        </Button>
        <Button className={btn} disabled={c.state !== 'running'} onClick={onShell} title={t('docker.shell')}>
          <DIcon name="terminal" size={11} /> Shell
        </Button>
      </div>
      <dl className="divide-edge/60 divide-y text-[11px]">
        <DRow icon="hash" k="ID">
          <span className="font-mono">{shortId(c.id)}</span>
          <CopyBtn text={c.id} onCopy={onCopy} t={t} />
        </DRow>
        <DRow icon="stack" k={t('docker.d.project')}>
          {c.project ? (
            <button type="button" className="text-accent-fg cursor-pointer hover:underline" onClick={onProject}>
              {c.project}
              {c.service && <span className="text-subtle"> / {c.service}</span>}
            </button>
          ) : (
            <span className="text-subtle">{t('docker.standalone')}</span>
          )}
        </DRow>
        <DRow icon="clock" k={t('docker.d.status')}>
          {c.status || '—'}
        </DRow>
        {c.createdAt && (
          <DRow icon="plus" k={t('docker.d.created')}>
            <span className="font-mono">{c.createdAt.replace(/\s[+-]\d{4}\s.*$/, '')}</span>
          </DRow>
        )}
        <DRow icon="globe" k={t('docker.d.ports')}>
          {ports.length === 0 ? (
            <span className="text-subtle">—</span>
          ) : (
            <span className="flex flex-wrap justify-end gap-1">
              {ports.map((p) => (
                <span
                  key={`${p.hostIp}|${p.hostPort}|${p.target}`}
                  className="dk-chip px-1.5 py-px font-mono text-[10px]"
                  title={p.hostPort === null ? t('docker.d.exposeOnly') : p.hostIp ? t('docker.d.boundTo', { ip: p.hostIp }) : t('docker.d.boundAll')}
                >
                  {p.hostPort !== null ? `${dockerPortAddr(p)} → ${p.target}` : p.target}
                </span>
              ))}
            </span>
          )}
        </DRow>
        <DRow icon="network" k="Network">
          {c.networks.length === 0 ? <span className="text-subtle">—</span> : <span className="font-mono">{c.networks.join(', ')}</span>}
        </DRow>
        <DRow icon="volume" k="Mount">
          {c.mounts.length === 0 ? (
            <span className="text-subtle">—</span>
          ) : (
            <span className="flex flex-col items-end gap-0.5">
              {c.mounts.map((m) => (
                <span key={m} className="block max-w-full truncate text-left font-mono [direction:rtl]" title={m}>
                  {`‎${anonVolume(m) ? `${m.slice(0, 12)}…` : m}‎`}
                </span>
              ))}
            </span>
          )}
        </DRow>
        {c.workingDir && (
          <DRow icon="folder" k={t('docker.d.dir')}>
            <span className="font-mono break-all">{c.workingDir}</span>
            <CopyBtn text={c.workingDir} onCopy={onCopy} t={t} />
          </DRow>
        )}
        <DRow icon="cpu" k="CPU">
          {c.cpuPct !== null ? `${c.cpuPct.toFixed(2)}%` : '—'}
          {c.pids !== null && <span className="text-subtle"> · {t('docker.d.pids', { n: c.pids })}</span>}
        </DRow>
        <DRow icon="mem" k="RAM">
          {c.memUsage ? (
            <>
              <span className="font-mono">{c.memUsage}</span>
              {c.memPct !== null && <span className="text-subtle"> · {c.memPct.toFixed(1)}%</span>}
            </>
          ) : (
            '—'
          )}
        </DRow>
        {(c.netIO || c.blockIO) && (
          <DRow icon="arrow" k={t('docker.d.io')}>
            <span className="font-mono">
              {c.netIO && <span title={t('docker.d.netIO')}>net {c.netIO}</span>}
              {c.netIO && c.blockIO && <br />}
              {c.blockIO && <span title={t('docker.d.blockIO')}>disk {c.blockIO}</span>}
            </span>
          </DRow>
        )}
      </dl>
    </section>
  )
}

function ProjectDetail({
  p,
  name,
  color,
  t,
  acting,
  actions,
  onClose,
  onContainer,
  onCopy
}: {
  p: ComposeProject
  name: string
  color: string
  t: T
  acting: boolean
  actions: ReactNode
  onClose: () => void
  onContainer: (name: string) => void
  onCopy: (s: string) => void
}) {
  const links = composeLinks(p.containers)
  const uptime =
    p.uptimeMin === null
      ? '—'
      : p.uptimeMax !== null && formatUptime(p.uptimeMax) !== formatUptime(p.uptimeMin)
        ? `${formatUptime(p.uptimeMin)} – ${formatUptime(p.uptimeMax)}`
        : formatUptime(p.uptimeMin)
  return (
    <section className="dk-detail ui-card p-4" style={{ '--proj': color } as CSSProperties} aria-busy={acting || undefined}>
      <div className="mb-3 flex min-w-0 items-start gap-2.5">
        <span className="dk-proj-icon flex size-10 shrink-0 items-center justify-center rounded-xl" style={{ color }}>
          <DIcon name="stack" size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-content truncate text-base font-semibold" title={name}>
            {name}
          </h3>
          <span className="dk-badge mt-0.5 inline-block px-2 py-px text-[10px]">{p.project ? t('docker.composeProject') : t('docker.standaloneShort')}</span>
        </div>
        <button type="button" className="text-subtle hover:text-content cursor-pointer px-1" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
          ✕
        </button>
      </div>
      <div className="mb-3">{actions}</div>
      <dl className="divide-edge/60 divide-y text-[11px]">
        <DRow icon="status" k={t('docker.d.status')}>
          <span className="inline-flex items-center gap-1.5" style={{ color: STATE_COLOR[p.state] }}>
            <span className="size-2 rounded-full" style={{ background: STATE_COLOR[p.state] }} />
            {t(STATE_KEY[p.state])}
          </span>
        </DRow>
        <DRow icon="cube" k={t('docker.d.count')}>
          {p.containers.length}
          {p.summary.running !== p.containers.length && <span className="text-subtle"> · {t('docker.d.runningN', { n: p.summary.running })}</span>}
        </DRow>
        <DRow icon="clock" k={t('docker.d.uptime')}>
          <span title={t('docker.d.uptimeTip')}>{uptime}</span>
        </DRow>
        {p.configFiles.length > 0 && (
          <DRow icon="file" k={t('docker.d.composeFile')}>
            {p.configFiles.map((f) => (
              <span key={f} className="block font-mono" title={f}>
                {f.split('/').pop()}
                <CopyBtn text={f} onCopy={onCopy} t={t} />
              </span>
            ))}
          </DRow>
        )}
        {p.workingDir && (
          <DRow icon="folder" k={t('docker.d.dir')}>
            <span className="font-mono break-all">{p.workingDir}</span>
            <CopyBtn text={p.workingDir} onCopy={onCopy} t={t} />
          </DRow>
        )}
        <DRow icon="cpu" k={t('docker.d.resources')}>
          CPU {p.cpuPct !== null ? `${p.cpuPct.toFixed(1)}%` : '–'} · RAM {fmtMem(p.memBytes)}
        </DRow>
      </dl>

      <h4 className="text-content mt-4 mb-1.5 text-xs font-semibold">{t('docker.d.containers', { n: p.containers.length })}</h4>
      <ul className="border-edge divide-edge/60 divide-y rounded border">
        {p.containers.map((c) => (
          <li key={c.id}>
            <button type="button" className="hover:bg-hover flex w-full min-w-0 cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-[11px]" onClick={() => onContainer(c.name)} title={c.status}>
              <span className="size-1.5 shrink-0 rounded-full" style={{ background: TONE_COLOR[dockerTone(c)] }} />
              <span className="text-content min-w-0 flex-1 truncate font-mono">{c.name}</span>
              <span className="text-subtle shrink-0 tabular-nums">CPU {c.cpuPct !== null ? c.cpuPct.toFixed(1) : '–'}%</span>
              <span className="text-subtle w-16 shrink-0 text-right tabular-nums">RAM {c.memPct !== null ? c.memPct.toFixed(1) : '–'}%</span>
            </button>
          </li>
        ))}
      </ul>

      <h4 className="text-content mt-4 mb-1.5 text-xs font-semibold" title={t('docker.d.linksTip')}>
        {t('docker.d.links')} <span className="text-subtle cursor-help font-normal">ⓘ</span>
      </h4>
      {links.entries.length === 0 && links.deps.length === 0 ? (
        <p className="text-subtle text-[11px] leading-relaxed">{t('docker.d.noLinks')}</p>
      ) : (
        <div className="flex flex-col gap-1.5 text-[11px]">
          {links.entries.map((e) => (
            <div key={`${e.addr}|${e.target}|${e.service}`} className="flex min-w-0 items-center gap-1.5">
              <span className="dk-chip inline-flex shrink-0 items-center gap-1 px-1.5 py-0.5 font-mono" title={e.addr.startsWith(':') ? t('docker.d.boundAll') : t('docker.d.boundTo', { ip: e.addr.split(':')[0] ?? '' })}>
                <DIcon name="globe" size={11} />
                {e.addr}
              </span>
              <span className="text-subtle">
                <DIcon name="arrow" size={12} />
              </span>
              <span className="dk-chip inline-flex min-w-0 items-center gap-1 px-1.5 py-0.5">
                <DIcon name="cube" size={11} />
                <span className="truncate">{e.service}</span>
                <span className="text-subtle font-mono text-[10px]">{e.target}</span>
              </span>
            </div>
          ))}
          {links.deps.map((d) => (
            <div key={`${d.from}>${d.to}`} className="flex min-w-0 items-center gap-1.5" title={t('docker.d.dependsTip', { from: d.from, to: d.to })}>
              <span className="dk-chip inline-flex min-w-0 items-center gap-1 px-1.5 py-0.5">
                <DIcon name="cube" size={11} />
                <span className="truncate">{d.from}</span>
              </span>
              <span className="text-subtle text-[10px]">{t('docker.d.dependsOn')}</span>
              <span className="dk-chip inline-flex min-w-0 items-center gap-1 px-1.5 py-0.5">
                <DIcon name="cube" size={11} />
                <span className="truncate">{d.to}</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
