/**
 * Trang Phân tích log — dựng lệnh và đọc kết quả.
 *
 * Log KHÔNG được kéo về máy: một ngày access log của site lớn là hàng chục triệu dòng. Thay vào
 * đó một chương trình awk (`logReportAwk.ts`) chạy ngay trên server, đọc cả file đã xoay vòng
 * (`.gz`…), và chỉ in ra vài KB số đã cộng: mỗi dòng một bản ghi, tách bằng tab, mở đầu bằng thẻ.
 * File này dựng lệnh đó và đọc lại các bản ghi — hàm thuần, test ở
 * `packages/core/src/logReport/logReport.test.ts`.
 *
 * Mốc thời gian là chuỗi 14 ký tự `YYYYMMDDHHMMSS` theo GIỜ CỦA SERVER (lấy bằng `date` trên
 * chính máy đó). Ô thời gian là 12 ký tự `YYYYMMDDHHMM`. App không đổi múi giờ: so sánh chuỗi là
 * đủ, và giờ hiện trên biểu đồ khớp với giờ trong file log mà user sẽ mở ra đối chiếu.
 */
import { LOG_AWK_ACCESS, LOG_AWK_COMMON, LOG_AWK_ERROR } from './logReportAwk'

export type LogRange = '1h' | '24h' | '3d' | '7d'
export const LOG_RANGES: readonly LogRange[] = ['1h', '24h', '3d', '7d']
export const LOG_RANGE_HOURS: Record<LogRange, number> = { '1h': 1, '24h': 24, '3d': 72, '7d': 168 }
/** Độ rộng một ô của biểu đồ (phút) — 60–168 ô cho mỗi khoảng. */
export const LOG_RANGE_STEP_MIN: Record<LogRange, number> = { '1h': 1, '24h': 10, '3d': 30, '7d': 60 }

export type LogKind = 'access' | 'error'

/** Khung thời gian server thật sự dùng. `prevFrom..from` = kỳ trước cùng độ dài để so. */
export interface LogWindow {
  now: string
  from: string
  prevFrom: string
  stepMin: number
}

/** Một file đã (hoặc không) đọc. `lines` = -1: không mở được (quyền). `src` = chỉ số nguồn. */
export interface LogFileRead {
  path: string
  lines: number
  used: number
  src: number
}

/**
 * Một NGUỒN user đã chọn (file gốc hoặc mẫu có `*`): `found` = số file khớp (kể cả bản xoay
 * vòng), `old` = số file bỏ qua vì sửa lần cuối trước cả kỳ trước. `found` = 0 → không thấy.
 */
export interface LogSourceBase {
  path: string
  found: number
  old: number
  /** Số THƯ MỤC khớp mẫu (user gõ `/var/log/tomcat*`): không đọc, nhưng nói được vì sao "không thấy". */
  dirs: number
  lines: number
}

export interface AccessSource extends LogSourceBase {
  total: number
  c4: number
  c5: number
  bytes: number
  prevTotal: number
  prevC5: number
}

export interface ErrorSource extends LogSourceBase {
  total: number
  crit: number
  error: number
  warn: number
  /** crit + error của kỳ trước. */
  prevBad: number
}

/** Tối đa số nguồn mỗi loại trong một lần chạy. */
export const LOG_MAX_SOURCES = 12

export interface AccessBucket {
  key: string
  total: number
  c4: number
  c5: number
}

export interface AccessReport {
  window: LogWindow
  files: LogFileRead[]
  sources: AccessSource[]
  linesRead: number
  /** Dòng không đọc được định dạng (không có `[thời gian]`, không có mã trạng thái…). */
  badLines: number
  total: number
  bytes: number
  uniqueIps: number
  c4: number
  c5: number
  staticHits: number
  botHits: number
  /** Có trường User-Agent nhưng rỗng / `-`. */
  noUaHits: number
  /**
   * Dòng KHÔNG có trường User-Agent (Tomcat AccessLogValve mặc định, Apache `common`). Tách riêng
   * để log không ghi UA không bị báo là "100% request không có User-Agent".
   */
  noUaField: number
  sensitiveHits: number
  /** Request vào file bí mật (`/.env`, `/.git/`…) mà server trả 2xx. */
  secretExposed: number
  loginPosts: number
  prev: { total: number; c4: number; c5: number; bytes: number; uniqueIps: number }
  /** Phút đông nhất (12 ký tự) và số request trong phút đó. */
  peakMinute: { key: string; count: number } | null
  buckets: AccessBucket[]
  statusCodes: { code: string; count: number }[]
  methods: { method: string; count: number }[]
  topIps: { ip: string; count: number; c4: number; c5: number; c404: number }[]
  topNets: { net: string; count: number; ips: number }[]
  /** `src` = nguồn (file) của đường dẫn: cùng `/` ở hai vhost là hai dòng. */
  topPaths: { src: number; path: string; count: number; c4: number; c5: number }[]
  errorPaths: { src: number; path: string; c5: number; count: number }[]
  topAgents: { agent: string; count: number; bot: boolean }[]
  sensitive: { path: string; count: number; ok: number; kind: 'secret' | 'probe' }[]
  sensitiveIps: { ip: string; count: number }[]
  loginIps: { ip: string; count: number; fail: number }[]
  notFoundIps: { ip: string; count: number }[]
}

export type ErrorLevel = 'crit' | 'error' | 'warn' | 'info'

export interface ErrorSignature {
  /** Thông điệp đã chuẩn hoá (số → `#`) — gom các dòng cùng một loại lỗi. */
  sig: string
  count: number
  level: ErrorLevel
  first: string
  last: string
  /** Số lần trong kỳ trước — 0 nghĩa là lỗi MỚI xuất hiện. */
  prev: number
  /** Các nguồn có lỗi này. */
  srcs: number[]
  /** Một dòng gốc làm ví dụ (cắt 400 ký tự). */
  example: string
}

/** Exception Java đếm từ dòng mở đầu stack trace (`java.x.YException: …`, `Caused by: …`). */
export interface JavaException {
  cls: string
  count: number
  prev: number
  last: string
  srcs: number[]
  example: string
}

export interface ErrorBucket {
  key: string
  total: number
  crit: number
  error: number
  warn: number
}

export interface ErrorReport {
  window: LogWindow
  files: LogFileRead[]
  sources: ErrorSource[]
  linesRead: number
  total: number
  byLevel: Record<ErrorLevel, number>
  prevByLevel: Record<ErrorLevel, number>
  /** Dòng không mở đầu bằng thời gian (stack trace, dòng nối) — không tính là sự kiện riêng. */
  continuation: number
  buckets: ErrorBucket[]
  signatures: ErrorSignature[]
  exceptions: JavaException[]
  clients: { ip: string; count: number }[]
}

/** Lý do không có báo cáo, để UI nói được nguyên nhân thay vì "trống". */
export type LogReportProblem = 'date' | 'nofile' | 'unreadable' | 'incomplete' | 'empty-output'

export type LogPartResult<T> = { ok: true; report: T } | { ok: false; problem: LogReportProblem | 'exec'; detail?: string }

export interface LogReportRunInput {
  runId: string
  hostId: string
  range: LogRange
  accessPaths: string[]
  errorPaths: string[]
}

export interface LogReportDto {
  runId: string
  hostId: string
  range: LogRange
  accessPaths: string[]
  errorPaths: string[]
  access: LogPartResult<AccessReport> | null
  error: LogPartResult<ErrorReport> | null
  cancelled: boolean
  startedAt: number
  finishedAt: number
}

export interface LogReportProgress {
  runId: string
  kind: LogKind
  /** Sự kiện tiến độ awk in ra stderr (xem `logProgress.ts`). */
  ev: import('./logProgress').LogProgressEvent
}

/** Kết quả dò file log có trên host. */
export interface LogDetectResult {
  ok: boolean
  access: string[]
  error: string[]
  detail?: string
}

// ---------------------------------------------------------------------------------------------
// Lệnh
// ---------------------------------------------------------------------------------------------

function shq(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`
}

/**
 * Đường dẫn file log hợp lệ để đưa vào lệnh: tuyệt đối, không nháy đơn, `|`, `\`, xuống dòng hay
 * ký tự điều khiển. Nháy đơn bị cấm vì chương trình awk tự bọc đường dẫn trong `'…'`; `|` là dấu
 * nối các nguồn; `\` bị awk `-v` nuốt mất. ĐƯỢC có `*` để chọn cả họ file theo ngày của Tomcat
 * (`/var/log/tomcat/localhost_access_log.*.txt`). Trả về chuỗi đã cắt khoảng trắng, hoặc null.
 */
export function cleanLogPath(path: string): string | null {
  const p = path.trim()
  if (!p.startsWith('/') || p.length > 400) return null
  // eslint-disable-next-line no-control-regex
  if (/['|\\\u0000-\u001f\u007f]/.test(p)) return null
  if (p.endsWith('/')) return null
  return p
}

/** Bọc một đường dẫn cho shell nhưng để `*` ngoài nháy (cho shell mở rộng). */
export function shGlob(path: string): string {
  return path.split('*').map(shq).join('*')
}

/** Danh sách file cho lệnh gợi ý (`grep … <các file>`), giữ `*` mở rộng được. */
export function logPathsArg(paths: readonly string[]): string {
  return paths.map(shGlob).join(' ')
}

/** Chuẩn hoá danh sách nguồn: bỏ trống/không hợp lệ/trùng, tối đa `LOG_MAX_SOURCES`. */
export function cleanLogPaths(paths: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of paths) {
    const p = cleanLogPath(raw)
    if (p && !out.includes(p)) out.push(p)
    if (out.length >= LOG_MAX_SOURCES) break
  }
  return out
}

/**
 * Lệnh chạy một phần báo cáo cho MỘT HOẶC NHIỀU nguồn cùng loại. `base64` do nơi gọi đưa vào
 * (main có `Buffer`, shared thì không).
 *
 * Chương trình đi qua lệnh dưới dạng base64 rồi `awk -f /dev/stdin`: lệnh chỉ còn chữ, số, `|`
 * và đường dẫn — không `$`, không heredoc — nên đi được qua host có login script (CLAUDE.md §4).
 * Không ghi file nào lên server. `nice -n 19` để site đang chạy không bị giành CPU.
 */
export function logReportCommand(
  kind: LogKind,
  paths: readonly string[],
  range: LogRange,
  base64: (text: string) => string,
  /** File của phần chạy SAU — chỉ để đo cỡ cho thanh tiến độ, không đọc nội dung. */
  otherPaths: readonly string[] = []
): string {
  const clean = cleanLogPaths(paths)
  if (clean.length === 0 || clean.length !== paths.length) throw new Error('invalid log path')
  const other = cleanLogPaths(otherPaths)
  const program = LOG_AWK_COMMON + (kind === 'access' ? LOG_AWK_ACCESS : LOG_AWK_ERROR)
  const vars =
    `-v hours=${LOG_RANGE_HOURS[range]} -v step=${LOG_RANGE_STEP_MIN[range]} -v paths=${shq(clean.join('|'))}` +
    (other.length > 0 ? ` -v xpaths=${shq(other.join('|'))}` : '')
  return `echo ${base64(program)} | base64 -d | nice -n 19 awk ${vars} -f /dev/stdin`
}

/** Thư mục log của Tomcat theo các cách cài phổ biến (gói của distro, tarball, Docker image). */
const TOMCAT_DIRS = ['/var/log/tomcat*', '/opt/tomcat*/logs', '/usr/share/tomcat*/logs', '/usr/local/tomcat*/logs', '/opt/*/tomcat*/logs']

/** Thư mục thường chứa log web/app — dò bằng glob, chỉ liệt kê tên (`ls -1d`). */
const DETECT_GLOBS = [
  '/var/log/httpd/*log',
  '/var/log/apache2/*.log',
  '/var/log/nginx/*.log',
  '/var/log/php-fpm/*log',
  '/var/log/php*-fpm.log',
  ...TOMCAT_DIRS.flatMap((d) => [`${d}/catalina.out`, `${d}/*.log`, `${d}/*.txt`]),
  '/var/log/mysql/error.log',
  '/var/log/mysqld.log',
  '/var/log/mariadb/mariadb.log',
  '/var/log/messages',
  '/var/log/syslog'
]

export function logDetectCommand(): string {
  return `ls -1d ${DETECT_GLOBS.join(' ')} 2>/dev/null`
}

/** Log thuộc Tomcat (đặt sau Apache/Nginx thì access log của nó ghi LẠI cùng request). */
export function isTomcatLog(path: string): boolean {
  return /tomcat/i.test(path) || /\/(catalina[.]|localhost_access_log|localhost[.]|manager[.]|host-manager[.])/.test(path)
}

/**
 * Tên file → nguồn để chọn:
 *  - bản xoay vòng (`access_log-20261215`, `error.log.1`, `.gz`) → file gốc (chương trình tự tìm
 *    lại các bản xoay vòng từ file gốc);
 *  - file đặt tên theo ngày (`catalina.2026-12-16.log`, `localhost_access_log.2026-12-16.txt`)
 *    → mẫu `*` của cả họ (`catalina.*.log`).
 */
export function logSourceOf(path: string): string {
  const slash = path.lastIndexOf('/')
  const dir = path.slice(0, slash + 1)
  let name = path.slice(slash + 1).replace(/\.(gz|bz2|xz|zst)$/i, '')
  const dated = /^(.+?[._-])(\d{4}-\d{2}-\d{2}|\d{8})(\.[A-Za-z]+)$/.exec(name)
  if (dated) return `${dir}${dated[1]}*${dated[3]}`
  name = name.replace(/[-.](\d{8,10}|\d+)$/, '')
  return dir + name
}

/**
 * Chia output `ls -1d` thành access / error, mỗi họ file một nguồn. Access lên trước theo độ
 * "chuẩn" của tên, Tomcat xếp sau web server.
 */
export function classifyLogFiles(stdout: string): { access: string[]; error: string[] } {
  const access: string[] = []
  const error: string[] = []
  const seen = new Set<string>()
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('/')) continue
    const p = logSourceOf(line)
    if (seen.has(p) || !cleanLogPath(p)) continue
    seen.add(p)
    const name = p.slice(p.lastIndexOf('/') + 1).toLowerCase()
    if (name.includes('access')) access.push(p)
    else if (/error|catalina|fpm|mysql|mariadb|messages|syslog/.test(name) || isTomcatLog(p)) error.push(p)
  }
  const rank = (p: string): number => (isTomcatLog(p) ? 3 : /\/(access_log|access\.log)$/.test(p) ? 0 : /ssl/.test(p) ? 2 : 1)
  access.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  const erank = (p: string): number =>
    /\/(error_log|error\.log)$/.test(p) ? 0 : /messages|syslog/.test(p) ? 6 : /mysql|mariadb/.test(p) ? 5 : /catalina/.test(p) ? 3 : isTomcatLog(p) ? 4 : /ssl/.test(p) ? 2 : 1
  error.sort((a, b) => erank(a) - erank(b) || a.localeCompare(b))
  return { access, error }
}

/**
 * Nguồn tích sẵn sau khi dò:
 *  - access: mọi access log của web server; Tomcat chỉ khi KHÔNG có web server nào (Tomcat đứng
 *    sau Apache/Nginx thì mỗi request ghi hai lần — cộng chung là gấp đôi số request);
 *  - error: mọi error log của web/app (kể cả Tomcat), trừ log hệ thống, MySQL và ứng dụng quản
 *    trị của Tomcat (`manager`, `host-manager`) — nhiều tiếng ồn, user tự tích nếu cần.
 */
export function defaultLogSelection(found: { access: readonly string[]; error: readonly string[] }): { access: string[]; error: string[] } {
  const web = found.access.filter((p) => !isTomcatLog(p))
  const access = (web.length > 0 ? web : [...found.access]).slice(0, LOG_MAX_SOURCES)
  const error = found.error.filter((p) => !/messages|syslog|mysql|mariadb|\/(host-)?manager[.]/.test(p)).slice(0, LOG_MAX_SOURCES)
  return { access, error }
}

// ---------------------------------------------------------------------------------------------
// Thời gian
// ---------------------------------------------------------------------------------------------

/** `YYYYMMDDHHMM[SS]` → ms (coi như UTC: chỉ để tính khoảng cách, không đổi múi giờ). */
export function logKeyToMs(key: string): number {
  const n = (a: number, b: number): number => Number(key.slice(a, b)) || 0
  return Date.UTC(n(0, 4), n(4, 6) - 1, n(6, 8), n(8, 10), n(10, 12), key.length >= 14 ? n(12, 14) : 0)
}

function msToBucketKey(ms: number): string {
  const d = new Date(ms)
  const p = (v: number): string => String(v).padStart(2, '0')
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`
}

/** Mọi ô từ `from` tới `now` (cả ô không có request — biểu đồ không được nối bừa qua chỗ trống). */
export function bucketKeys(window: LogWindow): string[] {
  const step = Math.max(1, window.stepMin) * 60_000
  const start = Math.floor(logKeyToMs(window.from) / step) * step
  const end = logKeyToMs(window.now)
  const keys: string[] = []
  for (let t = start; t <= end && keys.length < 2000; t += step) keys.push(msToBucketKey(t))
  return keys
}

/** "16/12 05:30" — nhãn trục/tooltip theo giờ server. */
export function logKeyLabel(key: string, withDate = true): string {
  const hm = `${key.slice(8, 10)}:${key.slice(10, 12)}`
  return withDate ? `${key.slice(6, 8)}/${key.slice(4, 6)} ${hm}` : hm
}

// ---------------------------------------------------------------------------------------------
// Đọc output
// ---------------------------------------------------------------------------------------------

const num = (s: string | undefined): number => {
  const v = Number(s)
  return Number.isFinite(v) ? v : 0
}

interface ParsedCommon {
  window: LogWindow | null
  files: LogFileRead[]
  sources: LogSourceBase[]
  problem: LogReportProblem | null
  ended: boolean
  rows: string[][]
}

function parseCommon(stdout: string): ParsedCommon {
  const out: ParsedCommon = { window: null, files: [], sources: [], problem: null, ended: false, rows: [] }
  for (const line of stdout.split(/\r?\n/)) {
    if (line === 'END') {
      out.ended = true
      continue
    }
    const f = line.split('\t')
    const tag = f[0]
    if (tag === 'H' && f.length >= 5) out.window = { now: f[1]!, from: f[2]!, prevFrom: f[3]!, stepMin: num(f[4]) || 1 }
    else if (tag === 'E') out.problem = f[1] === 'date' ? 'date' : 'nofile'
    else if (tag === 'F' && f.length >= 4) out.files.push({ path: f[1]!, lines: num(f[2]), used: num(f[3]), src: num(f[4]) })
    else if (tag === 'SF' && f.length >= 5) out.sources[num(f[1])] = { path: f[2]!, found: num(f[3]), old: num(f[4]), dirs: f.length >= 6 ? num(f[5]) : 0, lines: 0 }
    else if (tag) out.rows.push(f)
  }
  for (let i = 0; i < out.sources.length; i++) out.sources[i] ??= { path: '', found: 0, old: 0, dirs: 0, lines: 0 }
  return out
}

/** Lỗi chung của một lần chạy, theo thứ tự nguyên nhân gốc trước. */
function commonProblem(c: ParsedCommon, stdout: string): LogReportProblem | null {
  if (stdout.trim() === '') return 'empty-output'
  if (c.problem) return c.problem
  if (!c.window) return 'empty-output'
  if (c.files.length > 0 && c.files.every((f) => f.lines === -1)) return 'unreadable'
  if (!c.ended) return 'incomplete'
  return null
}

/** Gộp các dòng trùng khoá (chương trình có thể in cùng một mục ở nhiều danh sách top). */
function uniqBy<T>(items: T[], key: (t: T) => string): T[] {
  const seen = new Set<string>()
  return items.filter((t) => {
    const k = key(t)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** Khoá `<nguồn> <đường dẫn>` của chương trình access → hai phần. */
function splitSrcKey(key: string | undefined): { src: number; path: string } {
  const k = key ?? ''
  const sp = k.indexOf(' ')
  if (sp > 0 && /^\d+$/.test(k.slice(0, sp))) return { src: Number(k.slice(0, sp)), path: k.slice(sp + 1) }
  return { src: 0, path: k }
}

const srcList = (s: string | undefined): number[] => (s ? s.split(',').filter((x) => /^\d+$/.test(x)).map(Number) : [])

export function parseAccessOutput(stdout: string): LogPartResult<AccessReport> {
  const c = parseCommon(stdout)
  const problem = commonProblem(c, stdout)
  if (problem) return { ok: false, problem }
  const window = c.window!
  const r: AccessReport = {
    window,
    files: c.files,
    sources: c.sources.map((s) => ({ ...s, total: 0, c4: 0, c5: 0, bytes: 0, prevTotal: 0, prevC5: 0 })),
    linesRead: 0,
    badLines: 0,
    total: 0,
    bytes: 0,
    uniqueIps: 0,
    c4: 0,
    c5: 0,
    staticHits: 0,
    botHits: 0,
    noUaHits: 0,
    noUaField: 0,
    sensitiveHits: 0,
    secretExposed: 0,
    loginPosts: 0,
    prev: { total: 0, c4: 0, c5: 0, bytes: 0, uniqueIps: 0 },
    peakMinute: null,
    buckets: [],
    statusCodes: [],
    methods: [],
    topIps: [],
    topNets: [],
    topPaths: [],
    errorPaths: [],
    topAgents: [],
    sensitive: [],
    sensitiveIps: [],
    loginIps: [],
    notFoundIps: []
  }
  const bucketMap = new Map<string, AccessBucket>()
  for (const f of c.rows) {
    switch (f[0]) {
      case 'S':
        r.total = num(f[1])
        r.bytes = num(f[2])
        r.uniqueIps = num(f[3])
        r.c4 = num(f[4])
        r.c5 = num(f[5])
        r.badLines = num(f[6])
        r.staticHits = num(f[7])
        r.botHits = num(f[8])
        r.noUaHits = num(f[9])
        r.noUaField = num(f[10])
        break
      case 'SX':
        r.linesRead = num(f[1])
        r.sensitiveHits = num(f[2])
        r.secretExposed = num(f[3])
        r.loginPosts = num(f[4])
        break
      case 'PV':
        r.prev = { total: num(f[1]), c4: num(f[2]), c5: num(f[3]), bytes: num(f[4]), uniqueIps: num(f[5]) }
        break
      case 'SR': {
        const s = r.sources[num(f[1])]
        if (s) Object.assign(s, { total: num(f[2]), c4: num(f[3]), c5: num(f[4]), bytes: num(f[5]), prevTotal: num(f[6]), prevC5: num(f[7]), lines: num(f[8]) })
        break
      }
      case 'PK':
        r.peakMinute = { key: f[1] ?? '', count: num(f[2]) }
        break
      case 'B':
        bucketMap.set(f[1] ?? '', { key: f[1] ?? '', total: num(f[2]), c4: num(f[3]), c5: num(f[4]) })
        break
      case 'C':
        r.statusCodes.push({ code: f[1] ?? '', count: num(f[2]) })
        break
      case 'M':
        r.methods.push({ method: f[1] ?? '', count: num(f[2]) })
        break
      case 'TI':
        r.topIps.push({ ip: f[1] ?? '', count: num(f[2]), c4: num(f[3]), c5: num(f[4]), c404: num(f[5]) })
        break
      case 'TN':
        r.topNets.push({ net: f[1] ?? '', count: num(f[2]), ips: num(f[3]) })
        break
      case 'TP':
        r.topPaths.push({ ...splitSrcKey(f[1]), count: num(f[2]), c4: num(f[3]), c5: num(f[4]) })
        break
      case 'TE':
        r.errorPaths.push({ ...splitSrcKey(f[1]), c5: num(f[2]), count: num(f[3]) })
        break
      case 'TU':
        r.topAgents.push({ agent: f[1] ?? '', count: num(f[2]), bot: f[3] === '1' })
        break
      case 'TS':
        r.sensitive.push({ path: f[1] ?? '', count: num(f[2]), ok: num(f[3]), kind: f[4] === 'secret' ? 'secret' : 'probe' })
        break
      case 'TSI':
        r.sensitiveIps.push({ ip: f[1] ?? '', count: num(f[2]) })
        break
      case 'TL':
        r.loginIps.push({ ip: f[1] ?? '', count: num(f[2]), fail: num(f[3]) })
        break
      case 'T4':
        r.notFoundIps.push({ ip: f[1] ?? '', count: num(f[2]) })
        break
    }
  }
  r.buckets = bucketKeys(window).map((key) => bucketMap.get(key) ?? { key, total: 0, c4: 0, c5: 0 })
  const desc = <T extends { count: number }>(a: T[]): T[] => a.sort((x, y) => y.count - x.count)
  desc(r.statusCodes)
  desc(r.methods)
  return { ok: true, report: r }
}

const LEVELS: ErrorLevel[] = ['crit', 'error', 'warn', 'info']
const asLevel = (s: string | undefined): ErrorLevel => (LEVELS.includes(s as ErrorLevel) ? (s as ErrorLevel) : 'info')

export function parseErrorOutput(stdout: string): LogPartResult<ErrorReport> {
  const c = parseCommon(stdout)
  const problem = commonProblem(c, stdout)
  if (problem) return { ok: false, problem }
  const window = c.window!
  const zero = (): Record<ErrorLevel, number> => ({ crit: 0, error: 0, warn: 0, info: 0 })
  const r: ErrorReport = {
    window,
    files: c.files,
    sources: c.sources.map((s) => ({ ...s, total: 0, crit: 0, error: 0, warn: 0, prevBad: 0 })),
    linesRead: 0,
    total: 0,
    byLevel: zero(),
    prevByLevel: zero(),
    continuation: 0,
    buckets: [],
    signatures: [],
    exceptions: [],
    clients: []
  }
  const bucketMap = new Map<string, ErrorBucket>()
  for (const f of c.rows) {
    switch (f[0]) {
      case 'ES':
        r.total = num(f[1])
        r.byLevel = { crit: num(f[2]), error: num(f[3]), warn: num(f[4]), info: num(f[5]) }
        r.continuation = num(f[6])
        r.linesRead = num(f[7])
        break
      case 'EP':
        r.prevByLevel = { crit: num(f[1]), error: num(f[2]), warn: num(f[3]), info: num(f[4]) }
        break
      case 'SR': {
        const s = r.sources[num(f[1])]
        if (s) Object.assign(s, { total: num(f[2]), crit: num(f[3]), error: num(f[4]), warn: num(f[5]), prevBad: num(f[6]), lines: num(f[7]) })
        break
      }
      case 'EB':
        bucketMap.set(f[1] ?? '', { key: f[1] ?? '', total: num(f[2]), crit: num(f[3]), error: num(f[4]), warn: num(f[5]) })
        break
      case 'TG':
        r.signatures.push({
          sig: f[1] ?? '',
          count: num(f[2]),
          level: asLevel(f[3]),
          first: f[4] ?? '',
          last: f[5] ?? '',
          prev: num(f[6]),
          srcs: srcList(f[7]),
          example: f.slice(8).join(' ')
        })
        break
      case 'TX':
        r.exceptions.push({ cls: f[1] ?? '', count: num(f[2]), prev: num(f[3]), last: f[4] ?? '', srcs: srcList(f[5]), example: f.slice(6).join(' ') })
        break
      case 'TC':
        r.clients.push({ ip: f[1] ?? '', count: num(f[2]) })
        break
    }
  }
  const rank: Record<ErrorLevel, number> = { crit: 3, error: 2, warn: 1, info: 0 }
  r.signatures = uniqBy(r.signatures, (s) => s.sig).sort((a, b) => rank[b.level] - rank[a.level] || b.count - a.count)
  r.exceptions = uniqBy(r.exceptions, (x) => x.cls).sort((a, b) => b.count - a.count)
  r.buckets = bucketKeys(window).map((key) => bucketMap.get(key) ?? { key, total: 0, crit: 0, error: 0, warn: 0 })
  return { ok: true, report: r }
}
