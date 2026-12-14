import type { ScanListen, TrafficGroup } from '@infra/shared'
import { splitSections } from '../inventory/facts'
import { CONN_SCAN_TI_MAX_LINES, normalizeIp, splitHostPort } from './connScan'

/**
 * Lưu lượng theo từng đường của sơ đồ hạ tầng (docs/infra-map.md, đợt 4).
 *
 * `ss -ti` cho mỗi socket hai con số CỘNG DỒN từ lúc socket mở: `bytes_acked` (đã gửi và bên kia
 * xác nhận) và `bytes_received`. Một lần quét chỉ là một mốc; lưu lượng = chênh lệch giữa hai lần
 * quét chia cho khoảng thời gian. Mốc trước chỉ nằm trong BỘ NHỚ của main (không ghi file): khởi
 * động lại app thì lần quét đầu chỉ "lấy mốc".
 *
 * Quy ước khi so hai mốc:
 *  - socket có ở cả hai mốc: lấy chênh lệch (số nhỏ đi = cổng bị dùng lại cho socket mới → lấy cả số mới);
 *  - socket mới: mở SAU mốc trước → toàn bộ byte của nó nằm trong khoảng này. Trừ khi mốc trước bị
 *    cắt (trần dòng): khi đó không biết nó mới hay cũ → bỏ, thà thiếu còn hơn cộng cả đời socket;
 *  - socket đóng giữa hai mốc: mất phần byte cuối của nó (thiếu chút, không bao giờ thừa).
 */

export interface TrafficSocket {
  /** `local|peer` — định danh socket giữa hai lần quét. */
  key: string
  dir: 'in' | 'out'
  localPort: number
  peerIp: string
  peerPort: number
  sent: number
  recv: number
}

export interface ParsedTraffic {
  sockets: TrafficSocket[]
  /** Có thấy ít nhất một trường `bytes_*`? Không thấy = `ss` của máy không in byte. */
  sawBytes: boolean
  truncated: boolean
}

export interface TrafficSnapshot {
  at: number
  /** Mốc đủ (không bị cắt): socket mới ở mốc sau chắc chắn mở sau mốc này. */
  complete: boolean
  sockets: Map<string, { sent: number; recv: number }>
}

/** Hai mốc gần hơn mức này thì chia ra số ảo (vài byte / vài ms). */
export const TRAFFIC_MIN_WINDOW_MS = 10_000
/** Xa hơn mức này thì "trung bình" vô nghĩa (máy ngủ, app tắt lâu) → lấy mốc lại. */
export const TRAFFIC_MAX_WINDOW_MS = 15 * 60_000

const SOCKET_LINE = /^\s*(?:ESTAB\s+)?\d+\s+\d+\s+(\S+)\s+(\S+)\s*$/
const BYTES_LINE = /^\s*bytes_(acked|received):(\d+)\s*$/

/**
 * Đoạn `@@ti` (đã qua `grep -o` trên server: dòng địa chỉ, rồi 0–2 dòng `bytes_*` của CHÍNH socket
 * đó) → danh sách socket. `listens` để biết chiều: cổng local đang nghe = kết nối vào.
 */
export function parseTrafficSockets(section: string | undefined, listens: readonly ScanListen[], maxLines: number): ParsedTraffic {
  const listenPorts = new Set(listens.map((l) => l.port))
  const lines = (section ?? '').split('\n').filter((l) => l.trim().length > 0)
  const sockets: TrafficSocket[] = []
  let sawBytes = false
  let cur: TrafficSocket | null = null
  let gotSent = false
  let gotRecv = false
  for (const line of lines) {
    const sm = SOCKET_LINE.exec(line)
    if (sm) {
      cur = null
      const local = splitHostPort(sm[1]!)
      const peer = splitHostPort(sm[2]!)
      if (!local || !peer || local.port === null || peer.port === null || peer.ip === '*') continue
      const peerIp = normalizeIp(peer.ip)
      const inbound = listenPorts.has(local.port)
      cur = {
        key: `${local.ip}:${local.port}|${peerIp}:${peer.port}`,
        dir: inbound ? 'in' : 'out',
        localPort: inbound ? local.port : 0,
        peerIp,
        peerPort: inbound ? 0 : peer.port,
        sent: 0,
        recv: 0
      }
      gotSent = false
      gotRecv = false
      sockets.push(cur)
      continue
    }
    const bm = BYTES_LINE.exec(line)
    if (!bm) continue
    sawBytes = true
    if (!cur) continue
    const n = Number(bm[2])
    if (!Number.isFinite(n)) continue
    // Mỗi trường gán MỘT lần cho socket ngay trước nó; dòng thứ hai cùng loại không phải của nó
    if (bm[1] === 'acked' && !gotSent) {
      cur.sent = n
      gotSent = true
    } else if (bm[1] === 'received' && !gotRecv) {
      cur.recv = n
      gotRecv = true
    }
  }
  return { sockets, sawBytes, truncated: lines.length >= maxLines }
}

export interface TrafficResult {
  snapshot: TrafficSnapshot
  state: 'ok' | 'warming' | 'unsupported'
  windowMs: number | null
  groups: TrafficGroup[] | null
}

/** So mốc này với mốc trước → lưu lượng trung bình theo nhóm kết nối (cùng chiều, cùng đầu kia, cùng cổng). */
export function computeTraffic(prev: TrafficSnapshot | null, parsed: ParsedTraffic, now: number): TrafficResult {
  const snapshot: TrafficSnapshot = {
    at: now,
    complete: !parsed.truncated,
    sockets: new Map(parsed.sockets.map((s) => [s.key, { sent: s.sent, recv: s.recv }]))
  }
  if (!parsed.sawBytes) return { snapshot, state: 'unsupported', windowMs: null, groups: null }
  const dt = prev ? now - prev.at : 0
  if (!prev || dt < TRAFFIC_MIN_WINDOW_MS || dt > TRAFFIC_MAX_WINDOW_MS) {
    return { snapshot, state: 'warming', windowMs: null, groups: null }
  }
  const acc = new Map<string, TrafficGroup & { tx: number; rx: number }>()
  for (const s of parsed.sockets) {
    const before = prev.sockets.get(s.key)
    let dSent: number
    let dRecv: number
    if (before) {
      dSent = s.sent >= before.sent ? s.sent - before.sent : s.sent
      dRecv = s.recv >= before.recv ? s.recv - before.recv : s.recv
    } else if (prev.complete) {
      dSent = s.sent
      dRecv = s.recv
    } else continue
    const key = `${s.dir}|${s.localPort}|${s.peerIp}|${s.peerPort}`
    const g = acc.get(key) ?? { dir: s.dir, localPort: s.localPort, peerIp: s.peerIp, peerPort: s.peerPort, txBps: 0, rxBps: 0, tx: 0, rx: 0 }
    g.tx += dSent
    g.rx += dRecv
    acc.set(key, g)
  }
  const groups: TrafficGroup[] = [...acc.values()]
    .map(({ tx, rx, ...g }) => ({ ...g, txBps: Math.round((tx * 1000) / dt), rxBps: Math.round((rx * 1000) / dt) }))
    .sort((a, b) => b.txBps + b.rxBps - (a.txBps + a.rxBps) || a.peerIp.localeCompare(b.peerIp))
  return { snapshot, state: 'ok', windowMs: dt, groups }
}

/** Toàn bộ output của lệnh quét → các socket của đoạn `@@ti`. */
export function parseScanTraffic(stdout: string, listens: readonly ScanListen[]): ParsedTraffic {
  return parseTrafficSockets(splitSections(stdout).ti, listens, CONN_SCAN_TI_MAX_LINES)
}
