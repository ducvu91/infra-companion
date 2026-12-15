/**
 * F33 — Tiến trình: dựng lệnh, parse, sắp xếp và dựng CÂY cha–con. Toàn hàm thuần, test ở
 * `packages/core/src/processes/processes.test.ts`. Main chỉ chạy lệnh rồi đưa output vào đây.
 */
import type { ProcDetailDto, ProcFdDto, ProcHostInfoDto, ProcessInfoDto, ProcThreadDto } from './types'

export type ProcessSort = 'cpu' | 'mem'

/**
 * Trần số tiến trình đưa về renderer. Máy bình thường có vài trăm; con số này chỉ để một máy đang
 * gặp sự cố (fork bomb) không đẩy hàng chục MB qua IPC mỗi 5 giây.
 */
export const PROCESS_MAX = 5000

/**
 * Lấy MỌI tiến trình kèm PID cha. Cố ý không `--sort` và không `| head`: sắp xếp và cắt làm ở đây
 * (có test), còn cây cha–con và tổng theo user chỉ đúng khi có đủ cả máy.
 */
export function processListCommand(): string {
  return 'ps -eo pid=,ppid=,user=,stat=,pcpu=,pmem=,rss=,etime=,comm='
}

/** Parse output của `processListCommand` — comm là cột cuối, có thể chứa khoảng trắng. */
export function parseProcesses(stdout: string): ProcessInfoDto[] {
  const out: ProcessInfoDto[] = []
  for (const line of stdout.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+([A-Za-z][A-Za-z<+]*)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.+)$/)
    if (!m) continue
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      user: m[3]!,
      state: m[4]!,
      cpuPct: Number(m[5]),
      memPct: Number(m[6]),
      rssKb: Number(m[7]),
      elapsed: m[8]!,
      command: m[9]!.trim()
    })
  }
  return out
}

function metric(p: Pick<ProcessInfoDto, 'cpuPct' | 'memPct'>, by: ProcessSort): number {
  const value = by === 'cpu' ? p.cpuPct : p.memPct
  return Number.isFinite(value) ? value : 0
}

/** Nặng nhất trước theo cột đang chọn; hoà thì theo cột còn lại, rồi PID — để thứ tự không nhảy giữa hai lần làm mới. */
export function sortProcesses(processes: readonly ProcessInfoDto[], by: ProcessSort): ProcessInfoDto[] {
  const other: ProcessSort = by === 'cpu' ? 'mem' : 'cpu'
  return [...processes].sort((a, b) => metric(b, by) - metric(a, by) || metric(b, other) - metric(a, other) || a.pid - b.pid)
}

export interface ProcessTreeRow {
  proc: ProcessInfoDto
  /** 0 = gốc (thường là PID 1 và kthreadd). */
  depth: number
  /** Số con cháu (mọi cấp), không tính chính nó. */
  descendants: number
  /** Chính nó + mọi con cháu. RAM cộng dồn có tính trùng phần bộ nhớ dùng chung giữa các tiến trình fork. */
  cpuTotal: number
  memTotal: number
  /** Có con và đang bị thu gọn — các con không có mặt trong danh sách trả về. */
  collapsed: boolean
}

export interface ProcessTreeOptions {
  sortBy: ProcessSort
  /** PID đang thu gọn. Bị BỎ QUA khi có `match`: đang tìm thì phải thấy được thứ tìm ra. */
  collapsed?: ReadonlySet<number>
  /** Lọc: giữ tiến trình khớp và mọi tổ tiên của nó (để còn thấy nó thuộc nhánh nào). */
  match?: (p: ProcessInfoDto) => boolean
}

const round1 = (n: number): number => Math.round(n * 10) / 10

/**
 * Dựng cây cha–con rồi TRẢI PHẲNG theo thứ tự hiển thị (cha trước, con ngay sau, thụt theo `depth`).
 *
 * - Gốc = tiến trình có PPID 0, hoặc cha không có trong ảnh chụp (cha vừa thoát giữa lúc `ps` chạy).
 * - Anh em xếp theo TỔNG CẢ NHÁNH giảm dần: một master nhẹ với 30 worker nặng phải nổi lên trên.
 * - Vòng lặp PPID (không xảy ra trên máy thật, nhưng dữ liệu là của máy khác gửi về): node nào chưa
 *   được thăm sau khi duyệt từ các gốc thì thành gốc — không tiến trình nào được biến mất khỏi bảng.
 */
export function buildProcessTree(processes: readonly ProcessInfoDto[], opts: ProcessTreeOptions): ProcessTreeRow[] {
  const byPid = new Map<number, ProcessInfoDto>()
  for (const p of processes) if (!byPid.has(p.pid)) byPid.set(p.pid, p)
  const all = [...byPid.values()]

  const children = new Map<number, ProcessInfoDto[]>()
  const roots: ProcessInfoDto[] = []
  for (const p of all) {
    if (p.ppid === 0 || p.ppid === p.pid || !byPid.has(p.ppid)) {
      roots.push(p)
      continue
    }
    const list = children.get(p.ppid)
    if (list) list.push(p)
    else children.set(p.ppid, [p])
  }

  // Thứ tự duyệt (cha trước con) — dùng lại theo chiều ngược để cộng dồn từ lá lên
  const order: ProcessInfoDto[] = []
  const seen = new Set<number>()
  const walk = (start: ProcessInfoDto): void => {
    const stack = [start]
    while (stack.length > 0) {
      const p = stack.pop()!
      if (seen.has(p.pid)) continue
      seen.add(p.pid)
      order.push(p)
      for (const child of children.get(p.pid) ?? []) if (!seen.has(child.pid)) stack.push(child)
    }
  }
  for (const root of roots) walk(root)
  for (const p of all) {
    if (seen.has(p.pid)) continue
    // Thuộc một vòng PPID: nâng lên làm gốc và gỡ khỏi danh sách con của "cha" nó
    const siblings = children.get(p.ppid)
    if (siblings) children.set(p.ppid, siblings.filter((s) => s.pid !== p.pid))
    roots.push(p)
    walk(p)
  }

  const totals = new Map<number, { cpu: number; mem: number; descendants: number; keep: boolean }>()
  for (let i = order.length - 1; i >= 0; i--) {
    const p = order[i]!
    let cpu = metric(p, 'cpu')
    let mem = metric(p, 'mem')
    let descendants = 0
    let keep = opts.match ? opts.match(p) : true
    for (const child of children.get(p.pid) ?? []) {
      const t = totals.get(child.pid)
      if (!t) continue
      cpu += t.cpu
      mem += t.mem
      descendants += t.descendants + 1
      if (opts.match && t.keep) keep = true
    }
    totals.set(p.pid, { cpu, mem, descendants, keep })
  }

  const weight = (p: ProcessInfoDto): number => {
    const t = totals.get(p.pid)
    return t ? (opts.sortBy === 'cpu' ? t.cpu : t.mem) : 0
  }
  const bySubtree = (a: ProcessInfoDto, b: ProcessInfoDto): number => weight(b) - weight(a) || a.pid - b.pid

  const rows: ProcessTreeRow[] = []
  const stack: Array<{ proc: ProcessInfoDto; depth: number }> = [...roots].sort(bySubtree).reverse().map((proc) => ({ proc, depth: 0 }))
  const emitted = new Set<number>()
  while (stack.length > 0) {
    const { proc, depth } = stack.pop()!
    if (emitted.has(proc.pid)) continue
    emitted.add(proc.pid)
    const t = totals.get(proc.pid)
    if (!t || !t.keep) continue
    const kids = (children.get(proc.pid) ?? []).filter((c) => totals.get(c.pid)?.keep)
    const collapsed = !opts.match && kids.length > 0 && (opts.collapsed?.has(proc.pid) ?? false)
    rows.push({ proc, depth, descendants: t.descendants, cpuTotal: round1(t.cpu), memTotal: round1(t.mem), collapsed })
    if (collapsed) continue
    // Đẩy ngược để con nặng nhất được lấy ra trước
    for (const child of [...kids].sort(bySubtree).reverse()) stack.push({ proc: child, depth: depth + 1 })
  }
  return rows
}

/**
 * PID của `kthreadd` (cha của mọi luồng nhân) nếu có. Nhánh này thường có cả trăm dòng `kworker/…`
 * không ai cần đọc, nên giao diện thu gọn nó mặc định. Nhận diện bằng cả PID, PPID lẫn tên — trong
 * container PID 2 có thể là một tiến trình bình thường.
 */
export function kernelThreadRoot(processes: readonly ProcessInfoDto[]): number | null {
  const p = processes.find((x) => x.pid === 2)
  return p && p.ppid === 0 && p.command === 'kthreadd' ? p.pid : null
}

// ───────────────────────── Trang Tiến trình: quét cả máy + chi tiết một tiến trình ─────────────────────────

const SCAN_SECTIONS = ['PS', 'OS', 'UP', 'CPU', 'STAT', 'MEM', 'DISK'] as const
type ScanSection = (typeof SCAN_SECTIONS)[number]

/**
 * Một lượt quét của trang Tiến trình: danh sách ps (kèm STAT) cùng OS, uptime/load, số nhân, dòng
 * `cpu` của /proc/stat, RAM và phân vùng `/`. Một lệnh exec, mỗi khúc mở bằng `@@TÊN`. Chỉ `;`, `|`,
 * `2>/dev/null` — không `$(...)`, `$?`, heredoc (host qua login script bọc thêm quote ở mỗi hop).
 * ps đứng đầu và không nuốt stderr, để lỗi thật của nó vẫn hiện ra.
 */
export function processScanCommand(): string {
  return [
    'echo @@PS',
    processListCommand(),
    'echo @@OS',
    'grep -m1 ^PRETTY_NAME= /etc/os-release 2>/dev/null',
    'echo @@UP',
    'cat /proc/uptime /proc/loadavg 2>/dev/null',
    'echo @@CPU',
    'nproc 2>/dev/null',
    'echo @@STAT',
    'head -n 1 /proc/stat 2>/dev/null',
    'echo @@MEM',
    'grep -e ^MemTotal: -e ^MemAvailable: /proc/meminfo 2>/dev/null',
    'echo @@DISK',
    'df -P / 2>/dev/null | tail -n 1'
  ].join('; ')
}

/** Tách output theo dòng `@@TÊN`; dòng trước khúc đầu (banner login script) bị bỏ. */
function splitSections<T extends string>(stdout: string, names: readonly T[]): Map<T, string[]> {
  const parts = new Map<T, string[]>()
  let cur: T | null = null
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const mark = /^@@([A-Z]+)$/.exec(line.trim())
    if (mark && (names as readonly string[]).includes(mark[1]!)) {
      cur = mark[1] as T
      parts.set(cur, [])
      continue
    }
    if (cur) parts.get(cur)!.push(line)
  }
  return parts
}

const numOrNull = (s: string | undefined): number | null => {
  if (s === undefined || s.trim() === '') return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

/**
 * Đọc output của `processScanCommand()`. Output không có dòng `@@PS` (server trả kiểu cũ, chỉ có ps)
 * thì coi cả output là danh sách tiến trình và không có thông tin máy.
 */
export function parseProcessScan(stdout: string): { processes: ProcessInfoDto[]; host: ProcHostInfoDto | null } {
  const parts = splitSections<ScanSection>(stdout, SCAN_SECTIONS)
  if (!parts.has('PS')) return { processes: parseProcesses(stdout), host: null }
  const lines = (k: ScanSection): string[] => (parts.get(k) ?? []).map((l) => l.trim()).filter(Boolean)

  const osLine = lines('OS')[0]
  const os = osLine ? osLine.replace(/^PRETTY_NAME=/, '').replace(/^["']|["']$/g, '').trim() || null : null
  const up = lines('UP')
  const uptime = numOrNull(up[0]?.split(/\s+/)[0])
  const cpu = numOrNull(lines('CPU')[0])
  const mem = new Map<string, number>()
  for (const l of lines('MEM')) {
    const m = l.match(/^(MemTotal|MemAvailable):\s+(\d+)/)
    if (m) mem.set(m[1]!, Number(m[2]))
  }
  // df -P: Filesystem 1024-blocks Used Available Capacity Mounted
  const df = lines('DISK')[0]?.split(/\s+/)
  const diskTotal = df && /^\d+$/.test(df[1] ?? '') ? Number(df[1]) : null
  const diskUsed = df && /^\d+$/.test(df[2] ?? '') ? Number(df[2]) : null

  return {
    processes: parseProcesses((parts.get('PS') ?? []).join('\n')),
    host: {
      os,
      uptimeSec: uptime === null ? null : Math.floor(uptime),
      load1: numOrNull(up[1]?.split(/\s+/)[0]),
      cpuCount: cpu !== null && cpu > 0 ? Math.floor(cpu) : null,
      cpuStat: parseCpuStatLine(lines('STAT')[0]),
      memTotalKb: mem.get('MemTotal') ?? null,
      memAvailKb: mem.get('MemAvailable') ?? null,
      diskTotalKb: diskTotal,
      diskUsedKb: diskUsed
    }
  }
}

/**
 * `cpu  user nice system idle iowait irq softirq steal guest guest_nice` → [tổng, nhàn]. guest đã
 * nằm trong user nên chỉ cộng 8 cột đầu; nhàn = idle + iowait (chờ đĩa không phải bận CPU).
 */
export function parseCpuStatLine(line: string | undefined): [number, number] | null {
  if (!line) return null
  const m = line.trim().match(/^cpu\s+(.+)$/)
  if (!m) return null
  const v = m[1]!.split(/\s+/).map(Number)
  if (v.length < 4 || v.slice(0, 4).some((x) => !Number.isFinite(x))) return null
  const head = v.slice(0, 8).map((x) => (Number.isFinite(x) ? x : 0))
  const total = head.reduce((a, b) => a + b, 0)
  return [total, head[3]! + (head[4] ?? 0)]
}

/** CPU% cả máy giữa hai lần đọc /proc/stat; null khi chưa đủ hai lần hoặc bộ đếm quay lại (máy khởi động lại). */
export function hostCpuPct(prev: readonly [number, number] | null | undefined, cur: readonly [number, number] | null | undefined): number | null {
  if (!prev || !cur) return null
  const dt = cur[0] - prev[0]
  const di = cur[1] - prev[1]
  if (dt <= 0 || di < 0) return null
  return Math.round(Math.min(100, Math.max(0, (1 - di / dt) * 100)) * 10) / 10
}

export interface ProcessStateCounts {
  total: number
  /** R */
  running: number
  /** S và I (luồng nhân nhàn rỗi) */
  sleeping: number
  /** D — chờ I/O không ngắt được: làm tăng load dù CPU đứng yên. */
  blocked: number
  /** T và t */
  stopped: number
  /** Z */
  zombie: number
}

export function processStateCounts(processes: readonly Pick<ProcessInfoDto, 'state'>[]): ProcessStateCounts {
  const c: ProcessStateCounts = { total: processes.length, running: 0, sleeping: 0, blocked: 0, stopped: 0, zombie: 0 }
  for (const p of processes) {
    const s = p.state.charAt(0)
    if (s === 'R') c.running++
    else if (s === 'D') c.blocked++
    else if (s === 'T' || s === 't') c.stopped++
    else if (s === 'Z') c.zombie++
    else c.sleeping++
  }
  return c
}

export interface UserUsage {
  user: string
  count: number
  cpuPct: number
  memPct: number
  rssKb: number
}

/**
 * CPU / RAM / RSS cộng theo user, xếp theo `by` giảm dần. RSS cộng dồn tính trùng phần bộ nhớ dùng
 * chung giữa các tiến trình fork, nên tổng có thể lớn hơn RAM đang dùng thật.
 */
export function usageByUser(processes: readonly Pick<ProcessInfoDto, 'user' | 'cpuPct' | 'memPct' | 'rssKb'>[], by: ProcessSort): UserUsage[] {
  const map = new Map<string, UserUsage>()
  for (const p of processes) {
    let u = map.get(p.user)
    if (!u) map.set(p.user, (u = { user: p.user, count: 0, cpuPct: 0, memPct: 0, rssKb: 0 }))
    u.count++
    u.cpuPct += Number.isFinite(p.cpuPct) ? p.cpuPct : 0
    u.memPct += Number.isFinite(p.memPct) ? p.memPct : 0
    u.rssKb += Number.isFinite(p.rssKb) ? p.rssKb : 0
  }
  const out = [...map.values()].map((u) => ({ ...u, cpuPct: round1(u.cpuPct), memPct: round1(u.memPct) }))
  return out.sort((a, b) => metric(b, by) - metric(a, by) || b.rssKb - a.rssKb || a.user.localeCompare(b.user))
}

/** etime của ps (`[[dd-]hh:]mm:ss`) → giây; null khi sai dạng. */
export function parseEtime(s: string): number | null {
  const m = s.trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/)
  if (!m) return null
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4])
}

/** PID hợp lệ cho lệnh chi tiết (không nhận 0/1 hay chuỗi lạ — PID đi thẳng vào dòng lệnh). */
export function isValidPid(pid: unknown): pid is number {
  return typeof pid === 'number' && Number.isInteger(pid) && pid > 1 && pid <= 4_194_304
}

/** Số dòng fd tối đa lấy về — nginx/haproxy có thể mở hàng chục nghìn socket. */
export const PROC_FD_MAX = 300

const DETAIL_SECTIONS = ['INFO', 'CG', 'THR', 'FDN', 'FD'] as const
type DetailSection = (typeof DETAIL_SECTIONS)[number]

/**
 * Lệnh đọc chi tiết MỘT tiến trình, null khi PID không hợp lệ. Chỉ đọc: ps của chính PID đó (kèm số
 * luồng, nice, VSZ và cả dòng lệnh), cgroup (để biết service systemd), danh sách luồng, và file đang mở
 * (cần đúng user của tiến trình hoặc root — lỗi được giữ lại để báo "thiếu quyền" thay vì "không có").
 * Không đọc /proc/PID/environ: biến môi trường của tiến trình hay chứa mật khẩu.
 */
export function processDetailCommand(pid: number): string | null {
  if (!isValidPid(pid)) return null
  return [
    'echo @@INFO',
    `ps -o pid=,ppid=,user=,stat=,nlwp=,ni=,pcpu=,pmem=,rss=,vsz=,etime=,args= -p ${pid}`,
    'echo @@CG',
    `cat /proc/${pid}/cgroup 2>/dev/null`,
    'echo @@THR',
    `ps -L -o tid=,pcpu=,stat=,comm= -p ${pid} 2>/dev/null`,
    'echo @@FDN',
    `ls /proc/${pid}/fd 2>/dev/null | wc -l`,
    'echo @@FD',
    `ls -l /proc/${pid}/fd 2>&1 | head -n ${PROC_FD_MAX + 1}`
  ].join('; ')
}

/**
 * Service systemd từ nội dung /proc/PID/cgroup (v1: dòng `name=systemd:`, v2: dòng `0::`). Chỉ nhận
 * service hệ thống: tiến trình trong phiên đăng nhập (`user.slice`, `user@1000.service`) hay container
 * (`docker-….scope`) trả null — "khởi động lại service" ở đó là sai đối tượng.
 */
export function systemdUnitFromCgroup(text: string): string | null {
  let path: string | null = null
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    const v1 = line.match(/^\d+:name=systemd:(.*)$/)
    if (v1) {
      path = v1[1]!
      break
    }
    const v2 = line.match(/^0::(.*)$/)
    if (v2) path = v2[1]!
  }
  if (!path) return null
  const segs = path.split('/').filter(Boolean)
  if (segs.some((s) => s === 'user.slice' || s.startsWith('user@') || s.startsWith('user-'))) return null
  const unit = segs.find((s) => s.endsWith('.service'))
  return unit && /^[A-Za-z0-9@._:\\-]+$/.test(unit) ? unit : null
}

function fdKind(target: string): ProcFdDto['kind'] {
  if (target.startsWith('socket:')) return 'socket'
  if (target.startsWith('pipe:')) return 'pipe'
  if (target.startsWith('/dev/')) return 'device'
  if (target.startsWith('/')) return 'file'
  return 'other'
}

/** Đọc output của `processDetailCommand`; null khi tiến trình không còn (ps không in dòng nào). */
export function parseProcessDetail(stdout: string): ProcDetailDto | null {
  const parts = splitSections<DetailSection>(stdout, DETAIL_SECTIONS)
  const lines = (k: DetailSection): string[] => (parts.get(k) ?? []).map((l) => l.trim()).filter(Boolean)
  let info: RegExpMatchArray | null = null
  for (const l of lines('INFO')) {
    info = l.match(/^(\d+)\s+(\d+)\s+(\S+)\s+([A-Za-z][A-Za-z<+]*)\s+(\d+|-)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/)
    if (info) break
  }
  if (!info) return null

  const threadList: ProcThreadDto[] = []
  for (const l of lines('THR')) {
    const m = l.match(/^(\d+)\s+([\d.]+)\s+([A-Za-z][A-Za-z<+]*)\s+(.+)$/)
    if (m) threadList.push({ tid: Number(m[1]), cpuPct: Number(m[2]), state: m[3]!, name: m[4]!.trim() })
  }
  threadList.sort((a, b) => b.cpuPct - a.cpuPct || a.tid - b.tid)

  const fdLines = lines('FD')
  const fdDenied = fdLines.some((l) => /permission denied|operation not permitted/i.test(l))
  const fds: ProcFdDto[] = []
  for (const l of fdLines) {
    const m = l.match(/\s(\d+) -> (.+)$/)
    if (m) fds.push({ fd: Number(m[1]), target: m[2]!, kind: fdKind(m[2]!) })
    if (fds.length >= PROC_FD_MAX) break
  }
  const fdn = numOrNull(lines('FDN')[0])

  return {
    pid: Number(info[1]),
    ppid: Number(info[2]),
    user: info[3]!,
    state: info[4]!,
    threads: info[5] === '-' ? null : Number(info[5]),
    nice: info[6]!,
    cpuPct: Number(info[7]),
    memPct: Number(info[8]),
    rssKb: Number(info[9]),
    vszKb: Number(info[10]),
    elapsed: info[11]!,
    args: info[12]!.trim(),
    unit: systemdUnitFromCgroup((parts.get('CG') ?? []).join('\n')),
    threadList,
    fdCount: fdDenied ? null : fdn,
    fds,
    fdDenied
  }
}
