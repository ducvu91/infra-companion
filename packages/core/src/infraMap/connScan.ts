import type { ConnScanDto, ConnState, ScanConn, ScanListen } from '@infra/shared'
import { isIpLiteral, isLoopbackIp } from '@infra/shared'
import { splitSections } from '../inventory/facts'

/**
 * Sơ đồ hạ tầng — lệnh quét kết nối TCP của MỘT host và parser của nó.
 *
 * Mọi thứ ở đây là ĐỌC: `hostname -I`, `ss`/`netstat`, rồi lọc bằng grep/tr/cut. Ràng buộc của
 * lệnh (xem docs/infra-map.md mục 2):
 *
 * - Không `awk`, không `$`, không `$(...)`, không heredoc: host vào bằng login script bọc thêm một
 *   lớp quote mỗi hop và bóc mất chúng. Chỉ dùng nháy kép, giống lệnh đo của Monitoring.
 * - Kết nối vào cổng 80/443 KHÔNG đi về từng dòng: máy web bận có hàng nghìn dòng mỗi lần quét.
 *   Chúng bị lọc khỏi danh sách chính ngay trên server, thay bằng bảng "bao nhiêu kết nối từ mỗi
 *   IP" (top 60) cộng một con số tổng.
 * - TIME-WAIT bị bỏ ngay trên server (máy web có hàng chục nghìn), không mang thông tin phụ thuộc.
 * - `ss` đời cũ (CentOS 7) không có `-H` → parser tự bỏ dòng tiêu đề. Không có `ss` thì `netstat`.
 */

export const CONN_SCAN_MAX_LINES = 4000
export const CONN_SCAN_WEB_TOP = 60
/** Trần byte output cho `execOnce`: 4000 dòng `ss -p` dài nhất cũng dưới mức này nhiều. */
export const CONN_SCAN_MAX_BYTES = 1_500_000

const SS_P = '(ss -tanp 2>/dev/null || netstat -tan 2>/dev/null)'
const SS = '(ss -tan 2>/dev/null || netstat -tan 2>/dev/null)'
/** Dòng có cổng local 80/443 và đầu kia có cổng số = kết nối VÀO web (dòng LISTEN có đầu kia `*:*`). */
const WEB_IN = '"[^ ]:(80|443) [^ ]*:[0-9]"'

export const CONN_SCAN_COMMAND: string = [
  'echo @@ip',
  'hostname -I 2>/dev/null',
  'echo @@ss',
  `${SS_P} | tr -s " " | grep -v -E "TIME.WAIT" | grep -v -E ${WEB_IN} | head -n ${CONN_SCAN_MAX_LINES}`,
  'echo @@web',
  // local + peer → bỏ cổng của peer (rev | cut | rev) → đếm theo cặp
  `${SS} | tr -s " " | grep -E "ESTAB" | grep -E ${WEB_IN} | cut -d " " -f 4,5 | rev | cut -d ":" -f 2- | rev | sort | uniq -c | sort -rn | head -n ${CONN_SCAN_WEB_TOP}`,
  'echo @@webtotal',
  `${SS} | tr -s " " | grep -E "ESTAB" | grep -c -E ${WEB_IN}`,
  'echo @@end'
].join('; ')

/** Địa chỉ dạng `10.20.30.40`, `[::ffff:10.20.30.40]`, `::ffff:10.20.30.40`, `fe80::1%eth0`, `*` → dạng chuẩn ('*' = mọi địa chỉ). */
export function normalizeIp(raw: string): string {
  let ip = raw.trim()
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1)
  const pct = ip.indexOf('%')
  if (pct >= 0) ip = ip.slice(0, pct)
  if (/^::ffff:/i.test(ip) && /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip)) ip = ip.slice(7)
  if (ip === '' || ip === '*' || ip === '0.0.0.0' || ip === '::' || ip === '[::]') return '*'
  return ip.toLowerCase()
}

/** Tách `địa-chỉ:cổng` (cổng `*` → null). */
export function splitHostPort(raw: string): { ip: string; port: number | null } | null {
  const s = raw.trim()
  let host: string
  let port: string
  if (s.startsWith('[')) {
    const end = s.indexOf(']')
    if (end < 0 || s[end + 1] !== ':') return null
    host = s.slice(0, end + 1)
    port = s.slice(end + 2)
  } else {
    const i = s.lastIndexOf(':')
    if (i < 0) return null
    host = s.slice(0, i)
    port = s.slice(i + 1)
  }
  const n = port === '*' ? null : Number(port)
  if (n !== null && (!Number.isInteger(n) || n < 0 || n > 65_535)) return null
  return { ip: normalizeIp(host), port: n }
}

const STATES: Record<string, ConnState | 'listen'> = {
  LISTEN: 'listen',
  ESTAB: 'estab',
  ESTABLISHED: 'estab',
  'SYN-SENT': 'syn-sent',
  SYN_SENT: 'syn-sent',
  'CLOSE-WAIT': 'close-wait',
  CLOSE_WAIT: 'close-wait'
}
const ANY_STATE = /^(LISTEN|ESTAB|ESTABLISHED|SYN-SENT|SYN_SENT|SYN-RECV|SYN_RECV|FIN-WAIT-1|FIN-WAIT-2|FIN_WAIT1|FIN_WAIT2|CLOSE-WAIT|CLOSE_WAIT|LAST-ACK|LAST_ACK|CLOSING|CLOSE|TIME-WAIT|TIME_WAIT|UNCONN)$/

interface RawLine {
  state: ConnState | 'listen'
  local: { ip: string; port: number | null }
  peer: { ip: string; port: number | null }
  process: string | null
}

/** Một dòng `ss -tanp` (có/không cột Netid) hoặc `netstat -tan(p)`. Dòng tiêu đề / không nhận ra → null. */
export function parseSocketLine(line: string): RawLine | null {
  let t = line.trim().split(/\s+/)
  if (t.length < 5) return null
  let stateRaw: string
  let localRaw: string
  let peerRaw: string
  let rest: string
  if (/^tcp[46]?$/.test(t[0]!) && !ANY_STATE.test(t[1]!)) {
    // netstat: Proto Recv-Q Send-Q Local Foreign State [PID/Program]
    if (t.length < 6) return null
    localRaw = t[3]!
    peerRaw = t[4]!
    stateRaw = t[5]!
    const prog = t[6] ?? ''
    const slash = prog.indexOf('/')
    rest = slash >= 0 ? prog.slice(slash + 1) : ''
    const state = STATES[stateRaw]
    if (!state) return null
    const local = splitHostPort(localRaw)
    const peer = splitHostPort(peerRaw)
    if (!local || !peer) return null
    return { state, local, peer, process: rest && rest !== '-' ? rest.slice(0, 32) : null }
  }
  if (/^tcp[46]?$/.test(t[0]!)) t = t.slice(1) // ss có cột Netid
  if (t.length < 5) return null
  stateRaw = t[0]!
  localRaw = t[3]!
  peerRaw = t[4]!
  rest = t.slice(5).join(' ')
  const state = STATES[stateRaw]
  if (!state) return null
  const local = splitHostPort(localRaw)
  const peer = splitHostPort(peerRaw)
  if (!local || !peer) return null
  const m = /users:\(\("([^"]{1,32})"/.exec(rest)
  return { state, local, peer, process: m ? m[1]! : null }
}

/**
 * Output của `CONN_SCAN_COMMAND` → bảng đã gộp. Không giữ dòng thô nào: cùng (hướng, đầu kia,
 * cổng, trạng thái, tiến trình) gộp thành một mục có `count`.
 */
export function parseConnScan(stdout: string): ConnScanDto {
  const sec = splitSections(stdout)

  const ips = [
    ...new Set(
      (sec.ip ?? '')
        .split(/\s+/)
        .map(normalizeIp)
        .filter((ip) => ip !== '*' && isIpLiteral(ip))
    )
  ]

  const ssLines = (sec.ss ?? '').split('\n').filter((l) => l.trim().length > 0)
  const truncated = ssLines.length >= CONN_SCAN_MAX_LINES

  const parsed = ssLines.map(parseSocketLine).filter((x): x is RawLine => x !== null)

  // Cổng đang nghe: loopbackOnly chỉ khi MỌI địa chỉ nghe của cổng đó là loopback
  const listenMap = new Map<number, { loopbackOnly: boolean; process: string | null }>()
  for (const p of parsed) {
    if (p.state !== 'listen' || p.local.port === null) continue
    const lo = p.local.ip !== '*' && isLoopbackIp(p.local.ip)
    const cur = listenMap.get(p.local.port)
    if (cur) {
      cur.loopbackOnly = cur.loopbackOnly && lo
      cur.process ??= p.process
    } else listenMap.set(p.local.port, { loopbackOnly: lo, process: p.process })
  }
  const listens: ScanListen[] = [...listenMap.entries()]
    .map(([port, v]) => ({ port, loopbackOnly: v.loopbackOnly, process: v.process }))
    .sort((a, b) => a.port - b.port)

  const agg = new Map<string, ScanConn>()
  const add = (c: Omit<ScanConn, 'count'>, count: number): void => {
    const key = `${c.dir}|${c.localPort}|${c.peerIp}|${c.peerPort}|${c.state}|${c.process ?? ''}`
    const cur = agg.get(key)
    if (cur) cur.count += count
    else agg.set(key, { ...c, count })
  }
  for (const p of parsed) {
    if (p.state === 'listen' || p.local.port === null || p.peer.port === null || p.peer.ip === '*') continue
    if (listenMap.has(p.local.port)) {
      add({ dir: 'in', localPort: p.local.port, peerIp: p.peer.ip, peerPort: 0, state: p.state, process: p.process }, 1)
    } else {
      add({ dir: 'out', localPort: 0, peerIp: p.peer.ip, peerPort: p.peer.port, state: p.state, process: p.process }, 1)
    }
  }

  // Bảng gộp kết nối vào web: "  12 10.20.30.40:443 203.0.113.10"
  for (const line of (sec.web ?? '').split('\n')) {
    const m = /^\s*(\d+)\s+(\S+)\s+(\S+)\s*$/.exec(line)
    if (!m) continue
    const local = splitHostPort(m[2]!)
    const peerIp = normalizeIp(m[3]!)
    const count = Number(m[1])
    if (!local || local.port === null || peerIp === '*' || !Number.isFinite(count) || count <= 0) continue
    add({ dir: 'in', localPort: local.port, peerIp, peerPort: 0, state: 'estab', process: null }, count)
  }

  const totalRaw = (sec.webtotal ?? '').trim().split('\n').pop()?.trim() ?? ''
  const webTotal = /^\d+$/.test(totalRaw) ? Number(totalRaw) : null

  const conns = [...agg.values()].sort(
    (a, b) => b.count - a.count || a.dir.localeCompare(b.dir) || a.peerIp.localeCompare(b.peerIp) || a.localPort - b.localPort || a.peerPort - b.peerPort
  )
  return { ips, listens, conns, webTotal, truncated }
}
