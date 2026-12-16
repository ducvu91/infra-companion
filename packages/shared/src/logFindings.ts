/**
 * Trang Phân tích log — từ số đã cộng ra DANH SÁCH BẤT THƯỜNG, mỗi mục kèm bằng chứng và lệnh
 * chỉ-đọc để user tự chạy (app không tự chạy lệnh sửa — CLAUDE.md §4).
 *
 * Mọi ngưỡng nằm ở đây, có tên, có test. Luật cố ý bảo thủ: một trang báo "nguy hiểm" mỗi ngày
 * vì nhiễu thì sau một tuần không ai đọc nữa. Không có "độ tin cậy %": luật không tính ra con số
 * đó, nên hiện nó là bịa.
 *
 * Văn bản dịch nằm ở i18n của renderer theo khoá `la.f.<kind>` (tiêu đề), `la.f.<kind>.d` (chi
 * tiết) và `la.rec.<kind>` (việc nên làm); ở đây chỉ có tham số.
 */
import { isPrivateIp } from './infraMap'
import { isTomcatLog, logKeyLabel, logKeyToMs, logPathsArg, type AccessReport, type ErrorReport, type ErrorSignature, type JavaException, type LogReportDto } from './logReport'

export type LogSeverity = 'critical' | 'warning' | 'info'
export type LogArea = 'traffic' | 'errors' | 'security' | 'bots' | 'source'

export type LogFindingKind =
  | 'spike'
  | 'surge'
  | 'drop'
  | '5xx-rate'
  | '5xx-spike'
  | '5xx-path'
  | '4xx-rate'
  | 'ip-heavy'
  | 'proxy-ip'
  | 'net-heavy'
  | 'bots'
  | 'no-ua'
  | 'probes'
  | 'secret-exposed'
  | 'login-brute'
  | 'scanner-404'
  | 'format'
  | 'mixed-tomcat'
  | KnownErrorId
  | 'java-exc'
  | 'err-crit'
  | 'err-new'
  | 'err-surge'

export type LogCommandLabel = 'recent' | 'agents' | 'config' | 'kernel' | 'coredump' | 'resources' | 'errorTail' | 'db' | 'listen'

export interface LogCommand {
  label: LogCommandLabel
  command: string
}

export interface LogFinding {
  id: string
  kind: LogFindingKind
  severity: LogSeverity
  area: LogArea
  params: Record<string, string | number>
  /** Ô thời gian để đánh dấu trên biểu đồ (12 ký tự). */
  bucketKey?: string
  commands: LogCommand[]
}

// --- Ngưỡng ---------------------------------------------------------------------------------

export const LOG_RULES = {
  /** Ô vọt: ≥ 3× trung vị VÀ hơn trung vị ít nhất 100 request (log ít thì 3× của 2 là 6 — nhiễu). */
  spikeRatio: 3,
  spikeMinExtra: 100,
  /** So với kỳ trước: tăng ≥ 2× (≥ 3× thì cảnh báo), giảm còn ≤ 50% (site có thể đang chết dần). */
  surgeRatio: 2,
  surgeWarnRatio: 3,
  surgeMinPrev: 500,
  dropRatio: 0.5,
  dropMinPrev: 1000,
  /** Tỉ lệ 5xx: ≥ 1% cảnh báo, ≥ 5% nguy hiểm; cần ít nhất 20 lỗi để không kêu vì 1/50. */
  err5Warn: 0.01,
  err5Crit: 0.05,
  err5Min: 20,
  /** Một ô có 5xx ≥ 5× trung vị 5xx và ≥ 20 lỗi. */
  err5SpikeRatio: 5,
  err5SpikeMin: 20,
  /** Một đường dẫn: ≥ 30 lỗi 5xx và ≥ 20% request của nó lỗi. */
  pathErrMin: 30,
  pathErrShare: 0.2,
  err4Info: 0.15,
  err4Warn: 0.3,
  err4Min: 200,
  /** Một IP chiếm ≥ 10% traffic (≥ 500 request). IP nội bộ chiếm ≥ 50% = gần như chắc là LB/proxy. */
  ipShare: 0.1,
  ipMin: 500,
  proxyShare: 0.5,
  /** Một dải /24 chiếm ≥ 20% với ≥ 3 IP khác nhau (xoay IP trong cùng dải). */
  netShare: 0.2,
  netMinIps: 3,
  netMin: 1000,
  botInfo: 0.2,
  botWarn: 0.4,
  botMin: 1000,
  noUaShare: 0.05,
  noUaMin: 500,
  probesInfo: 20,
  probesWarn: 200,
  probesWarnIps: 5,
  /** Số lần bị từ chối (401/403/429) của một IP để coi là dò mật khẩu. */
  loginFailMin: 20,
  /** Nhiều app trả 200 khi đăng nhập sai: POST nhiều bất thường cũng tính, ngưỡng theo độ dài khoảng. */
  loginPostsMin: 200,
  loginPostsPerHour: 20,
  scanner404Info: 300,
  scanner404Warn: 1000,
  /** ≥ 50% dòng không đọc được → định dạng log khác thứ chương trình hiểu. */
  badShare: 0.5,
  badMinLines: 100,
  errNewMin: 5,
  errSurgeRatio: 3,
  errSurgeMin: 50,
  /** Exception Java: ≥ 20 lần thì liệt kê; mới (kỳ trước 0) hoặc tăng 3× thì cảnh báo. */
  javaExcInfo: 20,
  /** Dòng không có trường User-Agent chiếm ≥ 50% → log không ghi UA (Tomcat), bỏ luật bot/UA rỗng. */
  noUaFieldShare: 0.5
} as const

/**
 * Exception gần như luôn là nhiễu: khách đóng trình duyệt giữa chừng thì Tomcat ghi
 * `ClientAbortException: Broken pipe`. Vẫn hiện trong bảng, không thành bất thường.
 */
const JAVA_NOISE = /ClientAbortException|EofException|AsyncRequestTimeoutException/

// --- Tiện ích ---------------------------------------------------------------------------------

function shq(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

const pct = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0)

/** Đoạn dài nhất của chữ ký không chứa `#` (số đã bị thay) — để `grep -F` tìm lại dòng gốc. */
export function signatureNeedle(sig: string): string {
  const parts = sig.split('#').map((p) => p.trim())
  let best = ''
  for (const p of parts) if (p.length > best.length) best = p
  return best.slice(0, 60)
}

// --- Lỗi đã biết trong error log ---------------------------------------------------------------

export type KnownErrorId =
  | 'segfault'
  | 'max-workers'
  | 'fpm-children'
  | 'php-memory'
  | 'php-fatal'
  | 'upstream-timeout'
  | 'upstream-refused'
  | 'too-many-files'
  | 'disk-full'
  | 'oom'
  | 'db-connections'
  | 'db-pool'
  | 'deadlock'

interface KnownError {
  id: KnownErrorId
  test: RegExp
  severity: LogSeverity
  /** `files` = danh sách file đã bọc cho shell (`logPathsArg`). */
  commands: (files: string) => LogCommand[]
}

/**
 * Lỗi có nguyên nhân quen thuộc. Thứ tự quan trọng: mỗi chữ ký chỉ khớp mục ĐẦU TIÊN (segfault
 * xếp trước "fatal" chung chung, hết bộ nhớ PHP xếp trước PHP Fatal).
 */
// Lệnh tìm cấu hình dùng `grep -r`, KHÔNG `-R`: `-R` đi theo mọi symlink nên lọt vào `/etc/httpd/logs`
// (→ /var/log/httpd) và quét cả GB log — vừa in nhầm dòng log thay cho cấu hình, vừa chạy rất lâu.
// `-r` vẫn theo symlink ghi THẲNG trên dòng lệnh (vd `/usr/share/tomcat*/conf` → /etc/tomcat).
export const KNOWN_ERRORS: readonly KnownError[] = [
  {
    id: 'segfault',
    test: /segmentation fault|exit signal|SIGSEGV|core dumped/i,
    severity: 'critical',
    commands: () => [
      { label: 'kernel', command: `dmesg -T 2>/dev/null | grep -iE 'segfault|general protection' | tail -n 20` },
      { label: 'coredump', command: 'coredumpctl list 2>/dev/null | tail -n 20' }
    ]
  },
  {
    id: 'max-workers',
    test: /MaxRequestWorkers|MaxClients setting|worker_connections are not enough|All threads \(\d+\) are currently busy|maxThreads/i,
    severity: 'critical',
    commands: () => [
      { label: 'config', command: `grep -rinE 'MaxRequestWorkers|ServerLimit|MaxClients|worker_connections' /etc/httpd /etc/apache2 /etc/nginx 2>/dev/null | head -n 30` },
      { label: 'config', command: `grep -HnE 'maxThreads|acceptCount|<Connector' /etc/tomcat*/server.xml /opt/tomcat*/conf/server.xml /usr/share/tomcat*/conf/server.xml 2>/dev/null | head -n 30` },
      { label: 'resources', command: `ps -eo comm | grep -cE '^(httpd|apache2|nginx)'` }
    ]
  },
  {
    id: 'fpm-children',
    test: /pm\.max_children|reached max_children/i,
    severity: 'critical',
    commands: () => [{ label: 'config', command: `grep -rinE 'pm\\.max_children|^pm ' /etc/php-fpm.d /etc/php-fpm.conf /etc/php 2>/dev/null | head -n 30` }]
  },
  {
    id: 'php-memory',
    test: /Allowed memory size of/i,
    severity: 'warning',
    commands: () => [{ label: 'config', command: `grep -rinE '^memory_limit' /etc/php.ini /etc/php 2>/dev/null | head -n 20` }]
  },
  {
    id: 'upstream-timeout',
    test: /upstream timed out|Gateway Time-?out|Timeout waiting for output|AH01075|timed out .*reading response|SocketTimeoutException|Read timed out/i,
    severity: 'warning',
    commands: () => [
      { label: 'config', command: `grep -rinE 'proxy_read_timeout|fastcgi_read_timeout|ProxyTimeout|^\\s*Timeout' /etc/nginx /etc/httpd /etc/apache2 2>/dev/null | head -n 30` }
    ]
  },
  {
    id: 'upstream-refused',
    test: /Connection refused|connect\(\) failed|AH00957|AH01079|No route to host|ConnectException/i,
    severity: 'warning',
    commands: () => [{ label: 'listen', command: 'ss -ltnp 2>/dev/null | head -n 40' }]
  },
  {
    id: 'too-many-files',
    test: /Too many open files/i,
    severity: 'critical',
    commands: () => [{ label: 'resources', command: 'cat /proc/sys/fs/file-nr; ulimit -n' }]
  },
  {
    id: 'disk-full',
    test: /No space left on device|Disk quota exceeded/i,
    severity: 'critical',
    commands: () => [{ label: 'resources', command: 'df -h; df -i' }]
  },
  {
    id: 'oom',
    test: /OutOfMemoryError|Out of memory|oom-killer|Cannot allocate memory/i,
    severity: 'critical',
    commands: () => [
      { label: 'kernel', command: `dmesg -T 2>/dev/null | grep -iE 'killed process|out of memory' | tail -n 20` },
      { label: 'resources', command: 'free -m' }
    ]
  },
  {
    id: 'db-connections',
    test: /Too many connections|max_user_connections|SQLSTATE\[HY000\] \[2002\]|server has gone away|Lost connection to MySQL/i,
    severity: 'warning',
    commands: () => [{ label: 'db', command: `mysql -e "SHOW GLOBAL STATUS LIKE 'Threads_connected'; SHOW VARIABLES LIKE 'max_connections'"` }]
  },
  {
    id: 'db-pool',
    test: /Cannot get a connection, pool error|Timeout waiting for idle object|Connection is not available, request timed out|CommunicationsLinkFailure|Communications link failure|CannotGetJdbcConnectionException/i,
    severity: 'warning',
    commands: () => [
      { label: 'config', command: `grep -rinE 'maxActive|maxTotal|maxIdle|maxWait|maximumPoolSize|connectionTimeout' /etc/tomcat* /opt/tomcat*/conf /usr/share/tomcat*/conf 2>/dev/null | head -n 30` },
      { label: 'db', command: `mysql -e "SHOW GLOBAL STATUS LIKE 'Threads_connected'; SHOW VARIABLES LIKE 'max_connections'"` }
    ]
  },
  {
    id: 'deadlock',
    test: /Deadlock found|Lock wait timeout exceeded/i,
    severity: 'warning',
    commands: () => [{ label: 'db', command: `mysql -e 'SHOW ENGINE INNODB STATUS\\G' | grep -A 40 'LATEST DETECTED DEADLOCK'` }]
  },
  {
    id: 'php-fatal',
    test: /PHP Fatal error|Uncaught (Error|Exception)/i,
    severity: 'warning',
    commands: (files) => [{ label: 'errorTail', command: `grep -F 'PHP Fatal' ${files} | tail -n 20` }]
  }
]

export function matchKnownError(sig: Pick<ErrorSignature, 'sig' | 'example'>): KnownError | null {
  const text = `${sig.sig}\n${sig.example}`
  return KNOWN_ERRORS.find((k) => k.test.test(text)) ?? null
}

/** Tên file cho người đọc: `catalina.*.log` thay vì cả đường dẫn. */
export function logSourceLabel(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1) || path
}

/** File của các nguồn `srcs` (bỏ chỉ số lạ); rỗng thì dùng mọi nguồn. */
function filesOf(paths: readonly string[], srcs: readonly number[]): string {
  const picked = srcs.map((i) => paths[i]).filter((p): p is string => !!p)
  return logPathsArg(picked.length > 0 ? picked : paths)
}

// --- Phân tích access log ---------------------------------------------------------------------

function analyzeAccess(r: AccessReport, paths: readonly string[]): LogFinding[] {
  const R = LOG_RULES
  const out: LogFinding[] = []
  const p = logPathsArg(paths)
  const stepSec = Math.max(1, r.window.stepMin) * 60
  const recentFor = (needle: string): LogCommand => ({ label: 'recent', command: `grep -F -- ${shq(needle)} ${p} | tail -n 30` })
  const agentsFor = (ip: string): LogCommand => ({
    label: 'agents',
    command: `grep -hF -- ${shq(`${ip} `)} ${p} | awk -F'"' '{print $6}' | sort | uniq -c | sort -rn | head -n 15`
  })

  if (r.linesRead >= R.badMinLines && r.badLines / r.linesRead >= R.badShare) {
    out.push({ id: 'format', kind: 'format', severity: 'warning', area: 'source', params: { bad: r.badLines, read: r.linesRead, pct: pct(r.badLines, r.linesRead) }, commands: [{ label: 'recent', command: `tail -n 5 ${p}` }] })
  }
  // Cộng chung access log của web server VÀ của Tomcat: Tomcat đứng sau Apache/Nginx thì mỗi
  // request được ghi hai lần — nói ra để user không đọc nhầm tổng là gấp đôi
  const tomcat = paths.filter(isTomcatLog)
  if (tomcat.length > 0 && tomcat.length < paths.length) {
    out.push({ id: 'mixed-tomcat', kind: 'mixed-tomcat', severity: 'info', area: 'source', params: { tomcat: tomcat.map(logSourceLabel).join(', ') }, commands: [] })
  }
  if (r.total === 0) return out

  // Lưu lượng vọt — ô đông nhất so với trung vị các ô
  const med = median(r.buckets.map((b) => b.total))
  const peak = r.buckets.reduce<(typeof r.buckets)[number] | null>((best, b) => (!best || b.total > best.total ? b : best), null)
  if (peak && peak.total >= med * R.spikeRatio && peak.total - med >= R.spikeMinExtra) {
    const spikes = r.buckets.filter((b) => b.total >= med * R.spikeRatio && b.total - med >= R.spikeMinExtra).length
    out.push({
      id: 'spike',
      kind: 'spike',
      severity: peak.total >= med * 6 ? 'warning' : 'info',
      area: 'traffic',
      bucketKey: peak.key,
      params: { at: logKeyLabel(peak.key), count: peak.total, rps: Math.round((peak.total / stepSec) * 10) / 10, times: med > 0 ? Math.round((peak.total / med) * 10) / 10 : peak.total, buckets: spikes },
      commands: r.topIps[0] ? [agentsFor(r.topIps[0].ip)] : []
    })
  }

  // So với kỳ trước
  if (r.prev.total >= R.surgeMinPrev && r.total >= r.prev.total * R.surgeRatio) {
    out.push({ id: 'surge', kind: 'surge', severity: r.total >= r.prev.total * R.surgeWarnRatio ? 'warning' : 'info', area: 'traffic', params: { now: r.total, prev: r.prev.total, pct: Math.round((r.total / r.prev.total - 1) * 100) }, commands: [] })
  }
  if (r.prev.total >= R.dropMinPrev && r.total <= r.prev.total * R.dropRatio) {
    out.push({ id: 'drop', kind: 'drop', severity: 'warning', area: 'traffic', params: { now: r.total, prev: r.prev.total, pct: Math.round((1 - r.total / r.prev.total) * 100) }, commands: [{ label: 'recent', command: `tail -n 30 ${p}` }] })
  }

  // 5xx
  const rate5 = r.c5 / r.total
  if (r.c5 >= R.err5Min && rate5 >= R.err5Warn) {
    out.push({
      id: '5xx-rate',
      kind: '5xx-rate',
      severity: rate5 >= R.err5Crit ? 'critical' : 'warning',
      area: 'errors',
      params: { count: r.c5, pct: pct(r.c5, r.total), prevPct: pct(r.prev.c5, r.prev.total) },
      commands: [{ label: 'recent', command: `grep -E '" 5[0-9][0-9] ' ${p} | tail -n 30` }]
    })
  }
  const med5 = median(r.buckets.map((b) => b.c5))
  const peak5 = r.buckets.reduce<(typeof r.buckets)[number] | null>((best, b) => (!best || b.c5 > best.c5 ? b : best), null)
  if (peak5 && peak5.c5 >= R.err5SpikeMin && peak5.c5 >= Math.max(1, med5) * R.err5SpikeRatio) {
    out.push({
      id: '5xx-spike',
      kind: '5xx-spike',
      severity: peak5.c5 >= peak5.total * 0.5 ? 'critical' : 'warning',
      area: 'errors',
      bucketKey: peak5.key,
      params: { at: logKeyLabel(peak5.key), count: peak5.c5, pct: pct(peak5.c5, peak5.total) },
      commands: []
    })
  }
  const badPath = r.errorPaths.find((e) => e.c5 >= R.pathErrMin && e.count > 0 && e.c5 / e.count >= R.pathErrShare)
  if (badPath) {
    out.push({
      id: '5xx-path',
      kind: '5xx-path',
      severity: 'warning',
      area: 'errors',
      params: { path: badPath.path, count: badPath.c5, pct: pct(badPath.c5, badPath.count), total: badPath.count, file: logSourceLabel(paths[badPath.src] ?? '') },
      commands: [{ label: 'recent', command: `grep -F -- ${shq(` ${badPath.path}`)} ${filesOf(paths, [badPath.src])} | grep -E '" 5[0-9][0-9] ' | tail -n 30` }]
    })
  }

  // 4xx
  const rate4 = r.c4 / r.total
  if (r.c4 >= R.err4Min && rate4 >= R.err4Info) {
    out.push({ id: '4xx-rate', kind: '4xx-rate', severity: rate4 >= R.err4Warn ? 'warning' : 'info', area: 'errors', params: { count: r.c4, pct: pct(r.c4, r.total), top: r.statusCodes.find((c) => c.code.startsWith('4'))?.code ?? '404' }, commands: [] })
  }

  // IP / dải IP
  const topIp = r.topIps[0]
  if (topIp && topIp.count >= R.ipMin) {
    const share = topIp.count / r.total
    // IP nội bộ chiếm phần lớn traffic = gần như chắc là LB/proxy (log không ghi IP thật của khách)
    if ((isPrivateIp(topIp.ip) || topIp.ip.startsWith('127.')) && share >= R.proxyShare) {
      out.push({ id: 'proxy-ip', kind: 'proxy-ip', severity: 'info', area: 'source', params: { ip: topIp.ip, pct: pct(topIp.count, r.total) }, commands: [] })
    } else if (share >= R.ipShare) {
      out.push({
        id: 'ip-heavy',
        kind: 'ip-heavy',
        severity: 'warning',
        area: 'traffic',
        params: { ip: topIp.ip, count: topIp.count, pct: pct(topIp.count, r.total), c4: topIp.c4, c5: topIp.c5 },
        commands: [recentFor(`${topIp.ip} `), agentsFor(topIp.ip)]
      })
    }
  }
  const topNet = r.topNets[0]
  if (topNet && topNet.count >= R.netMin && topNet.ips >= R.netMinIps && topNet.count / r.total >= R.netShare) {
    out.push({ id: 'net-heavy', kind: 'net-heavy', severity: 'warning', area: 'traffic', params: { net: topNet.net, count: topNet.count, ips: topNet.ips, pct: pct(topNet.count, r.total) }, commands: [] })
  }

  // Bot / UA rỗng — chỉ tính trên các dòng CÓ trường User-Agent (log Tomcat mặc định không ghi UA)
  const uaTotal = r.total - r.noUaField
  if (r.noUaField / r.total < R.noUaFieldShare) {
    if (uaTotal >= R.botMin && r.botHits / uaTotal >= R.botInfo) {
      out.push({ id: 'bots', kind: 'bots', severity: r.botHits / uaTotal >= R.botWarn ? 'warning' : 'info', area: 'bots', params: { count: r.botHits, pct: pct(r.botHits, uaTotal), top: r.topAgents.find((a) => a.bot)?.agent.slice(0, 60) ?? '' }, commands: [] })
    }
    if (r.noUaHits >= R.noUaMin && r.noUaHits / uaTotal >= R.noUaShare) {
      out.push({ id: 'no-ua', kind: 'no-ua', severity: 'info', area: 'bots', params: { count: r.noUaHits, pct: pct(r.noUaHits, uaTotal) }, commands: [] })
    }
  }

  // An ninh
  const exposed = r.sensitive.filter((s) => s.kind === 'secret' && s.ok > 0)
  if (exposed.length > 0) {
    out.push({
      id: 'secret-exposed',
      kind: 'secret-exposed',
      severity: 'warning',
      area: 'security',
      params: { path: exposed[0]!.path, count: exposed.reduce((n, s) => n + s.ok, 0), more: exposed.length - 1 },
      commands: [{ label: 'recent', command: `grep -F -- ${shq(exposed[0]!.path)} ${p} | grep -E '" 2[0-9][0-9] ' | tail -n 20` }]
    })
  }
  if (r.sensitiveHits >= R.probesInfo) {
    out.push({
      id: 'probes',
      kind: 'probes',
      severity: r.sensitiveHits >= R.probesWarn || r.sensitiveIps.length >= R.probesWarnIps ? 'warning' : 'info',
      area: 'security',
      params: { count: r.sensitiveHits, ips: r.sensitiveIps.length, top: r.sensitive[0]?.path ?? '' },
      commands: r.sensitiveIps[0] ? [recentFor(`${r.sensitiveIps[0].ip} `)] : []
    })
  }
  const hours = Math.max(1, (logKeyToMs(r.window.now) - logKeyToMs(r.window.from)) / 3_600_000)
  const postsMin = Math.max(R.loginPostsMin, R.loginPostsPerHour * hours)
  const brute = r.loginIps.filter((l) => l.fail >= R.loginFailMin || l.count >= postsMin)
  if (brute.length > 0) {
    out.push({
      id: 'login-brute',
      kind: 'login-brute',
      severity: 'warning',
      area: 'security',
      params: { ip: brute[0]!.ip, count: brute[0]!.count, fail: brute[0]!.fail, more: brute.length - 1 },
      commands: [{ label: 'recent', command: `grep -F -- ${shq(`${brute[0]!.ip} `)} ${p} | grep POST | tail -n 30` }]
    })
  }
  const scanner = r.notFoundIps[0]
  if (scanner && scanner.count >= R.scanner404Info) {
    out.push({ id: 'scanner-404', kind: 'scanner-404', severity: scanner.count >= R.scanner404Warn ? 'warning' : 'info', area: 'security', params: { ip: scanner.ip, count: scanner.count }, commands: [recentFor(`${scanner.ip} `)] })
  }
  return out
}

// --- Phân tích error log ----------------------------------------------------------------------

function analyzeErrors(r: ErrorReport, paths: readonly string[]): LogFinding[] {
  const R = LOG_RULES
  const out: LogFinding[] = []
  const p = logPathsArg(paths)
  const tailOf = (sig: string, srcs: readonly number[]): LogCommand => ({ label: 'errorTail', command: `grep -F -- ${shq(signatureNeedle(sig))} ${filesOf(paths, srcs)} | tail -n 20` })
  const known = new Map<KnownErrorId, { def: KnownError; count: number; sig: string; srcs: number[]; last: string }>()
  const addKnown = (k: KnownError, count: number, sig: string, srcs: number[], last: string): void => {
    const cur = known.get(k.id)
    if (cur) {
      cur.count += count
      if (last > cur.last) cur.last = last
    } else known.set(k.id, { def: k, count, sig, srcs, last })
  }
  const unknown: ErrorSignature[] = []
  for (const s of r.signatures) {
    if (s.level === 'info') continue
    const k = matchKnownError(s)
    if (k) addKnown(k, s.count, s.sig, s.srcs, s.last)
    else unknown.push(s)
  }
  // Exception Java: tên lớp + dòng đầu (`OutOfMemoryError: Java heap space`) cũng khớp lỗi đã biết
  const unknownExc: JavaException[] = []
  for (const x of r.exceptions) {
    const k = matchKnownError({ sig: x.cls, example: x.example })
    if (k) addKnown(k, x.count, x.cls, x.srcs, x.last)
    else if (!JAVA_NOISE.test(x.cls)) unknownExc.push(x)
  }
  for (const { def, count, sig, srcs, last } of known.values()) {
    out.push({
      id: def.id,
      kind: def.id,
      severity: def.severity,
      area: 'errors',
      params: { count, last: logKeyLabel(last), sig: sig.slice(0, 140) },
      commands: [...def.commands(filesOf(paths, srcs)), tailOf(sig, srcs)]
    })
  }
  const topExc = unknownExc[0]
  if (topExc && topExc.count >= R.javaExcInfo) {
    const fresh = unknownExc.filter((x) => x.prev === 0 && x.count >= R.errNewMin)
    const surging = topExc.count >= R.errSurgeMin && topExc.count >= Math.max(1, topExc.prev) * R.errSurgeRatio
    out.push({
      id: 'java-exc',
      kind: 'java-exc',
      severity: fresh.length > 0 || surging ? 'warning' : 'info',
      area: 'errors',
      params: { cls: topExc.cls.slice(topExc.cls.lastIndexOf('.') + 1), full: topExc.cls, count: topExc.count, prev: topExc.prev, kinds: unknownExc.length },
      commands: [{ label: 'errorTail', command: `grep -F -A 8 -- ${shq(topExc.cls)} ${filesOf(paths, topExc.srcs)} | tail -n 40` }]
    })
  }
  const crit = unknown.filter((s) => s.level === 'crit')
  if (crit.length > 0) {
    const top = crit[0]!
    out.push({
      id: 'err-crit',
      kind: 'err-crit',
      severity: 'critical',
      area: 'errors',
      params: { count: crit.reduce((n, s) => n + s.count, 0), kinds: crit.length, sig: top.sig.slice(0, 140) },
      commands: [tailOf(top.sig, top.srcs)]
    })
  }
  const fresh = unknown.filter((s) => s.prev === 0 && s.level === 'error' && s.count >= R.errNewMin)
  if (fresh.length > 0) {
    const top = fresh[0]!
    out.push({
      id: 'err-new',
      kind: 'err-new',
      severity: 'warning',
      area: 'errors',
      params: { count: top.count, first: logKeyLabel(top.first), sig: top.sig.slice(0, 140), more: fresh.length - 1 },
      commands: [tailOf(top.sig, top.srcs)]
    })
  }
  const nowErr = r.byLevel.crit + r.byLevel.error
  const prevErr = r.prevByLevel.crit + r.prevByLevel.error
  if (nowErr >= R.errSurgeMin && nowErr >= Math.max(1, prevErr) * R.errSurgeRatio) {
    out.push({ id: 'err-surge', kind: 'err-surge', severity: 'warning', area: 'errors', params: { now: nowErr, prev: prevErr }, commands: [{ label: 'errorTail', command: `tail -n 100 ${p}` }] })
  }
  return out
}

const SEV_RANK: Record<LogSeverity, number> = { critical: 0, warning: 1, info: 2 }

/** Mọi bất thường của một báo cáo, nặng nhất trước. */
export function analyzeLogReport(dto: Pick<LogReportDto, 'access' | 'error' | 'accessPaths' | 'errorPaths'>): LogFinding[] {
  const list: LogFinding[] = []
  if (dto.access?.ok && dto.accessPaths.length > 0) list.push(...analyzeAccess(dto.access.report, dto.accessPaths))
  if (dto.error?.ok && dto.errorPaths.length > 0) list.push(...analyzeErrors(dto.error.report, dto.errorPaths))
  return list.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity])
}

/**
 * Lệnh thứ `index` của phát hiện `findingId`, dựng LẠI từ chính báo cáo. Nút "Chạy" đi qua hàm
 * này ở main: renderer chỉ gửi mã báo cáo + mã phát hiện, nên một lỗi phía renderer (output từ
 * server, câu trả lời AI…) không biến được nút đó thành đường chạy lệnh tuỳ ý trên server.
 */
export function logFindingCommand(
  dto: Pick<LogReportDto, 'access' | 'error' | 'accessPaths' | 'errorPaths'>,
  findingId: string,
  index: number
): LogCommand | null {
  if (!Number.isInteger(index) || index < 0) return null
  return analyzeLogReport(dto).find((f) => f.id === findingId)?.commands[index] ?? null
}

/** Mức chung của cả báo cáo — ô "Trạng thái tổng thể". */
export function overallSeverity(findings: readonly LogFinding[]): LogSeverity | 'ok' {
  if (findings.some((f) => f.severity === 'critical')) return 'critical'
  if (findings.some((f) => f.severity === 'warning')) return 'warning'
  return 'ok'
}

// --- Bản tóm tắt gửi AI -----------------------------------------------------------------------

/**
 * Bản tóm tắt bằng chữ để gửi AI khi user BẤM nút: chỉ số đã cộng và top-N, không có dòng log
 * thô (trừ một dòng ví dụ ngắn cho mỗi loại lỗi). Đầu ra cố ý gọn (< ~6 KB) để rẻ và nhanh.
 */
export function logReportBrief(dto: Pick<LogReportDto, 'access' | 'error' | 'accessPaths' | 'errorPaths' | 'range'>, findings: readonly LogFinding[]): string {
  const L: string[] = []
  L.push(`Range: last ${dto.range} (server local time).`)
  if (dto.access?.ok) {
    const a = dto.access.report
    const fileOf = (src: number): string => (a.sources.length > 1 ? ` [${logSourceLabel(dto.accessPaths[src] ?? '')}]` : '')
    L.push('', `## Access log (${dto.accessPaths.length} source${dto.accessPaths.length > 1 ? 's, merged' : ''})`)
    L.push(`Window ${logKeyLabel(a.window.from)} → ${logKeyLabel(a.window.now)}, bucket ${a.window.stepMin} min.`)
    for (const s of a.sources) L.push(`- ${s.path}${isTomcatLog(s.path) ? ' (Tomcat)' : ''}: ${s.found === 0 ? 'not found' : `${s.total} requests (prev ${s.prevTotal}), 4xx ${s.c4}, 5xx ${s.c5} (prev 5xx ${s.prevC5})`}`)
    L.push(`Requests ${a.total} (previous period ${a.prev.total}); unique IPs ${a.uniqueIps} (prev ${a.prev.uniqueIps}).`)
    L.push(`4xx ${a.c4} (${pct(a.c4, a.total)}%), 5xx ${a.c5} (${pct(a.c5, a.total)}%); prev 4xx ${a.prev.c4}, 5xx ${a.prev.c5}.`)
    L.push(`Bytes ${a.bytes}; static ${pct(a.staticHits, a.total)}%; bots ${pct(a.botHits, a.total - a.noUaField)}% of lines with a user agent; empty UA ${a.noUaHits}; lines without a UA field ${a.noUaField}.`)
    if (a.peakMinute) L.push(`Busiest minute ${logKeyLabel(a.peakMinute.key)}: ${a.peakMinute.count} requests.`)
    const busy = [...a.buckets].sort((x, y) => y.total - x.total).slice(0, 5)
    L.push(`Busiest buckets: ${busy.map((b) => `${logKeyLabel(b.key)}=${b.total} (5xx ${b.c5})`).join('; ')}`)
    L.push(`Status codes: ${a.statusCodes.slice(0, 10).map((c) => `${c.code}=${c.count}`).join(', ')}`)
    L.push(`Top IPs: ${a.topIps.slice(0, 10).map((i) => `${i.ip}=${i.count} (4xx ${i.c4}, 5xx ${i.c5})`).join('; ')}`)
    L.push(`Top /24 networks: ${a.topNets.slice(0, 6).map((n) => `${n.net}=${n.count} from ${n.ips} IPs`).join('; ')}`)
    L.push(`Top paths: ${a.topPaths.slice(0, 12).map((p) => `${p.path}${fileOf(p.src)}=${p.count} (5xx ${p.c5})`).join('; ')}`)
    if (a.errorPaths.length) L.push(`Paths with most 5xx: ${a.errorPaths.slice(0, 8).map((p) => `${p.path}${fileOf(p.src)}=${p.c5}/${p.count}`).join('; ')}`)
    L.push(`Top user agents: ${a.topAgents.slice(0, 8).map((u) => `"${u.agent.slice(0, 80)}"=${u.count}${u.bot ? ' (bot)' : ''}`).join('; ')}`)
    if (a.sensitive.length) L.push(`Sensitive-path requests ${a.sensitiveHits}: ${a.sensitive.slice(0, 8).map((s) => `${s.path}=${s.count} (2xx ${s.ok})`).join('; ')}`)
    if (a.loginIps.length) L.push(`Login POSTs by IP: ${a.loginIps.slice(0, 5).map((l) => `${l.ip}=${l.count} (401/403/429 ${l.fail})`).join('; ')}`)
  }
  if (dto.error?.ok) {
    const e = dto.error.report
    const filesOfSig = (srcs: readonly number[]): string => (e.sources.length > 1 ? ` [${srcs.map((i) => logSourceLabel(dto.errorPaths[i] ?? '')).join(', ')}]` : '')
    L.push('', `## Error log (${dto.errorPaths.length} source${dto.errorPaths.length > 1 ? 's, merged' : ''})`)
    for (const s of e.sources) L.push(`- ${s.path}: ${s.found === 0 ? 'not found' : `crit ${s.crit}, error ${s.error}, warn ${s.warn} (prev crit+error ${s.prevBad})`}`)
    L.push(`Events ${e.total}: crit ${e.byLevel.crit}, error ${e.byLevel.error}, warn ${e.byLevel.warn} (prev crit ${e.prevByLevel.crit}, error ${e.prevByLevel.error}).`)
    for (const s of e.signatures.filter((x) => x.level !== 'info').slice(0, 12)) {
      L.push(`- [${s.level}] x${s.count} (prev ${s.prev}, ${logKeyLabel(s.first)}–${logKeyLabel(s.last)})${filesOfSig(s.srcs)}: ${s.sig.slice(0, 160)}`)
    }
    if (e.exceptions.length) L.push(`Java exceptions (stack trace heads): ${e.exceptions.slice(0, 10).map((x) => `${x.cls}=${x.count} (prev ${x.prev})`).join('; ')}`)
  }
  if (findings.length) {
    L.push('', '## Rule-based findings')
    for (const f of findings) L.push(`- ${f.severity} ${f.kind}: ${Object.entries(f.params).map(([k, v]) => `${k}=${v}`).join(', ')}`)
  }
  return L.join('\n').slice(0, 9000)
}
