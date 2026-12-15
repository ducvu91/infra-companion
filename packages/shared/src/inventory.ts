import type { HostFactsDto } from './types'

/**
 * Kiểm kê fleet — phần thuần mà RENDERER cần (lọc bảng, so lệch hai lần thu, định dạng uptime).
 * Lệnh thu và parser nằm ở core (`inventory/facts.ts`) vì chỉ main chạy chúng; renderer không
 * import được core (CLAUDE.md §5) nên phần dùng chung hai bên đặt ở đây.
 */

/** Khoá phiên bản phần mềm theo thứ tự hiện trong bảng. */
export const VERSION_KEYS: readonly string[] = ['php', 'nginx', 'apache', 'mysql', 'node', 'docker', 'python']

export function emptyFacts(): HostFactsDto {
  return {
    hostname: null,
    os: null,
    kernel: null,
    arch: null,
    cpuCount: null,
    memTotalMb: null,
    memAvailMb: null,
    load1: null,
    diskRootPct: null,
    diskTotalMb: null,
    uptimeSec: null,
    ipv4: [],
    listenPorts: [],
    virt: null,
    rebootRequired: false,
    versions: {}
  }
}

/** Một ô đã đổi giữa hai lần thu. `field` dạng `os`, `kernel`, `versions.php`, `listenPorts`… */
export interface FactChange {
  field: string
  before: string
  after: string
}

function show(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (Array.isArray(v)) return v.join(' ')
  return String(v)
}

/** So hai bản facts: chỉ trả các trường KHÁC nhau (uptime, RAM trống, load bỏ qua — chúng luôn đổi). */
export function diffFacts(prev: HostFactsDto | null, next: HostFactsDto): FactChange[] {
  if (!prev) return []
  const out: FactChange[] = []
  const scalar: Array<keyof HostFactsDto> = ['hostname', 'os', 'kernel', 'arch', 'cpuCount', 'memTotalMb', 'diskRootPct', 'diskTotalMb', 'ipv4', 'listenPorts', 'virt', 'rebootRequired']
  for (const key of scalar) {
    const a = show(prev[key])
    const b = show(next[key])
    if (a !== b) out.push({ field: key, before: a, after: b })
  }
  const keys = new Set([...Object.keys(prev.versions), ...Object.keys(next.versions)])
  for (const k of [...keys].sort()) {
    const a = prev.versions[k] ?? ''
    const b = next.versions[k] ?? ''
    if (a !== b) out.push({ field: `versions.${k}`, before: a, after: b })
  }
  return out
}

/** Chuỗi để tìm: mọi trường + "php 8.3.6" để gõ `php 7.4` là ra máy còn PHP 7.4. */
export function factsSearchBlob(label: string, facts: HostFactsDto): string {
  const parts = [
    label,
    facts.hostname ?? '',
    facts.os ?? '',
    facts.kernel ?? '',
    facts.arch ?? '',
    facts.virt ?? '',
    facts.rebootRequired ? 'reboot' : '',
    facts.ipv4.join(' '),
    facts.listenPorts.map((p) => `:${p}`).join(' '),
    ...Object.entries(facts.versions).map(([k, v]) => `${k} ${v}`),
    // tên phần mềm đoán theo cổng: gõ "redis" ra máy đang mở 6379
    ...inventoryChips(facts).map((c) => c.label)
  ]
  return parts.join(' ').toLowerCase()
}

/** Lọc AND theo từng từ (không phân biệt hoa thường). Chuỗi rỗng → giữ hết. */
export function filterFactsRows<T extends { label: string; facts: HostFactsDto }>(rows: readonly T[], query: string): T[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return [...rows]
  return rows.filter((r) => {
    const blob = factsSearchBlob(r.label, r.facts)
    return terms.every((t) => blob.includes(t))
  })
}

/** Uptime → "12d 5h" / "3h 20m". */
export function formatUptime(sec: number | null): string {
  if (sec === null) return ''
  const d = Math.floor(sec / 86_400)
  const h = Math.floor((sec % 86_400) / 3600)
  if (d > 0) return `${d}d ${h}h`
  const m = Math.floor((sec % 3600) / 60)
  return `${h}h ${m}m`
}

// ───────────────────────── Trang Inventory dạng thẻ ─────────────────────────

/** Phần mềm nhận ra trên một máy — một "chip" trên thẻ. */
export interface InvChip {
  key: string
  label: string
  version: string | null
}

/**
 * Cổng đang lắng nghe → phần mềm. Chỉ các cổng gần như chắc chắn của một phần mềm; cổng chung
 * chung (80, 8080) không đoán. MySQL đi theo CỔNG chứ không theo phiên bản: lệnh thu rơi về
 * `mysql --version` khi máy chỉ có client, mà máy app hay cài client.
 */
const PORT_CHIPS: ReadonlyArray<readonly [number, string, string]> = [
  [8009, 'tomcat', 'Tomcat'],
  [5672, 'rabbitmq', 'RabbitMQ'],
  [9092, 'kafka', 'Kafka'],
  [3306, 'mysql', 'MySQL'],
  [5432, 'postgres', 'PostgreSQL'],
  [27017, 'mongodb', 'MongoDB'],
  [9200, 'elasticsearch', 'Elasticsearch'],
  [6379, 'redis', 'Redis'],
  [11211, 'memcached', 'Memcached']
]
/** Phiên bản thấy được → phần mềm (python bỏ qua: gần như máy nào cũng có). */
const VERSION_CHIPS: ReadonlyArray<readonly [string, string]> = [
  ['nginx', 'Nginx'],
  ['apache', 'Apache'],
  ['php', 'PHP'],
  ['node', 'Node.js'],
  ['docker', 'Docker']
]

/** Chip của một máy, theo thứ tự: web → app → dữ liệu. */
export function inventoryChips(facts: HostFactsDto): InvChip[] {
  const out: InvChip[] = VERSION_CHIPS.filter(([k]) => facts.versions[k]).map(([key, label]) => ({ key, label, version: facts.versions[key] ?? null }))
  const ports = new Set(facts.listenPorts)
  for (const [port, key, label] of PORT_CHIPS) if (ports.has(port)) out.push({ key, label, version: key === 'mysql' ? (facts.versions['mysql'] ?? null) : null })
  return out
}

export type InvRole = 'app' | 'web' | 'db' | 'cache' | 'generic'

/**
 * Vai trò đoán từ chip (quyết định màu và hình trên thẻ). Thứ tự ưu tiên: có runtime ứng dụng
 * (Tomcat/Node/Docker/hàng đợi) là máy app dù có nginx đứng trước; có web server là máy web dù có
 * MySQL chạy kèm; chỉ còn CSDL là máy DB; chỉ còn cache là máy cache.
 */
export function inventoryRole(chips: readonly InvChip[]): InvRole {
  const has = (keys: readonly string[]): boolean => chips.some((c) => keys.includes(c.key))
  if (has(['tomcat', 'node', 'docker', 'rabbitmq', 'kafka'])) return 'app'
  if (has(['nginx', 'apache'])) return 'web'
  if (has(['mysql', 'postgres', 'mongodb', 'elasticsearch'])) return 'db'
  if (has(['redis', 'memcached'])) return 'cache'
  if (has(['php'])) return 'app'
  return 'generic'
}

/** % RAM đang dùng từ facts (MemTotal − MemAvailable). */
export function factsMemUsedPct(f: HostFactsDto): number | null {
  if (f.memTotalMb === null || f.memAvailMb === null || f.memTotalMb <= 0) return null
  return Math.max(0, Math.min(100, ((f.memTotalMb - f.memAvailMb) / f.memTotalMb) * 100))
}

/** Số đo sống của Monitoring cho một host (các trường cần cho thẻ). */
export interface InvLive {
  ok: boolean
  ts: number
  cpuPct: number | null
  load1: number | null
  cpuCount: number | null
  memUsedPct: number | null
  diskUsedPct: number | null
}

/**
 * online: có số đo sống của Monitoring, hoặc vừa thu xong (≤ 15 phút) · warning: online/cũ nhưng
 * có ngưỡng vượt · offline: Monitoring báo mất kết nối, hoặc lần thu gần nhất (trong phiên) lỗi ·
 * stale: chỉ có số của lần thu cũ · none: chưa thu bao giờ.
 */
export type InvStatus = 'online' | 'warning' | 'offline' | 'stale' | 'none'
export type InvWarn = 'cpu' | 'mem' | 'disk' | 'reboot'

export interface InvHealth {
  status: InvStatus
  /** Số trên thẻ là số đo sống (Monitoring) hay số của lần thu. */
  live: boolean
  /** % CPU thật (live) hoặc load/số lõi (`cpuKind` = 'load'). Có thể > 100 với load. */
  cpu: number | null
  cpuKind: 'cpu' | 'load'
  mem: number | null
  disk: number | null
  warns: InvWarn[]
}

/** Số đo Monitoring cũ hơn mức này coi như không có. */
export const INV_LIVE_MAX_AGE_MS = 2 * 60_000
/** Thu xong trong khoảng này vẫn coi là "online". */
export const INV_FRESH_MS = 15 * 60_000
export const INV_WARN = { cpu: 90, load: 100, mem: 90, disk: 85 } as const

export function inventoryHealth(input: {
  facts: HostFactsDto | null
  collectedAt: number | null
  /** Lần thu gần nhất trong phiên này lỗi. */
  failed: boolean
  live: InvLive | null
  now: number
}): InvHealth {
  const { facts, collectedAt, failed, now } = input
  const live = input.live && now - input.live.ts <= INV_LIVE_MAX_AGE_MS ? input.live : null
  const loadPct = (load: number | null, cores: number | null): number | null => (load !== null && cores ? (load / cores) * 100 : null)
  let cpu: number | null
  let cpuKind: 'cpu' | 'load' = 'load'
  if (live?.ok && live.cpuPct !== null) {
    cpu = live.cpuPct
    cpuKind = 'cpu'
  } else if (live?.ok) cpu = loadPct(live.load1, live.cpuCount ?? facts?.cpuCount ?? null)
  else cpu = facts ? loadPct(facts.load1, facts.cpuCount) : null
  const mem = live?.ok ? live.memUsedPct : facts ? factsMemUsedPct(facts) : null
  const disk = live?.ok ? live.diskUsedPct : (facts?.diskRootPct ?? null)

  const warns: InvWarn[] = []
  if (cpu !== null && cpu >= (cpuKind === 'cpu' ? INV_WARN.cpu : INV_WARN.load)) warns.push('cpu')
  if (mem !== null && mem >= INV_WARN.mem) warns.push('mem')
  if (disk !== null && disk >= INV_WARN.disk) warns.push('disk')
  if (facts?.rebootRequired) warns.push('reboot')

  let status: InvStatus
  if (live && !live.ok) status = 'offline'
  else if (!live && failed) status = 'offline'
  else if (!live && !facts) status = 'none'
  else if (warns.length > 0) status = 'warning'
  else if (live || (collectedAt !== null && now - collectedAt <= INV_FRESH_MS)) status = 'online'
  else status = 'stale'
  return { status, live: !!live?.ok, cpu, cpuKind, mem, disk, warns }
}

/** "AlmaLinux 9.3 (Shamrock Pink)" → "AlmaLinux 9" — nhóm cho bộ lọc hệ điều hành. */
export function osFamily(os: string | null): string | null {
  if (!os) return null
  const clean = os.replace(/\(.*?\)/g, '').trim()
  const m = clean.match(/^(.*?)\s*v?(\d+)(?:[.\d]*)\b/)
  return m && m[1] ? `${m[1].trim()} ${m[2]}` : clean || null
}

export interface InvTotals {
  /** Số máy đã có dữ liệu kiểm kê. */
  collected: number
  cpu: number
  memMb: number
  diskMb: number
  /** Máy có dữ liệu mà thiếu dung lượng đĩa (thu trước bản có số này) — tổng đang thiếu chúng. */
  diskMissing: number
  /** Họ hệ điều hành phổ biến nhất và số máy của nó. */
  topOs: { name: string; n: number } | null
}

export function inventoryTotals(facts: readonly HostFactsDto[]): InvTotals {
  let cpu = 0
  let memMb = 0
  let diskMb = 0
  let diskMissing = 0
  const os = new Map<string, number>()
  for (const f of facts) {
    cpu += f.cpuCount ?? 0
    memMb += f.memTotalMb ?? 0
    if (f.diskTotalMb === null) diskMissing++
    else diskMb += f.diskTotalMb
    const fam = osFamily(f.os)
    if (fam) os.set(fam, (os.get(fam) ?? 0) + 1)
  }
  let topOs: InvTotals['topOs'] = null
  for (const [name, n] of os) if (!topOs || n > topOs.n || (n === topOs.n && name < topOs.name)) topOs = { name, n }
  return { collected: facts.length, cpu, memMb, diskMb, diskMissing, topOs }
}

/** MB → "980 MB" / "7.9 GB" / "2.1 TB" (1024). */
export function formatMb(mb: number | null): string {
  if (mb === null) return ''
  if (mb < 1024) return `${Math.round(mb)} MB`
  const gb = mb / 1024
  if (gb < 1024) return `${gb >= 100 ? Math.round(gb) : gb.toFixed(1)} GB`
  const tb = gb / 1024
  return `${tb >= 100 ? Math.round(tb) : tb.toFixed(1)} TB`
}
