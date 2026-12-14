import type { ConnScanDto, LostConnDto, MapScanEvent } from '@infra/shared'
import { MAP_CLOSE_WAIT_WARN, MAP_IGNORED_PORTS, isPrivateIp } from '@infra/shared'

/**
 * Lịch sử kết nối của MỘT host qua các lần quét sơ đồ — để phát hiện kết nối bị MẤT (docs/infra-map.md,
 * đợt 3). Một lần quét chỉ cho biết "đang có gì"; "lẽ ra phải có mà không còn" cần nhớ những lần trước.
 *
 * Chống báo nhầm (kết nối HTTP ngắn hạn lúc có lúc không là chuyện thường):
 *  - chỉ kết nối RA (bên gọi) mới được coi là mất — đó là phụ thuộc của máy này;
 *  - phải ỔN ĐỊNH trước đã: thấy ở ≥ 3 lần quét VÀ ≥ 60% số lần quét kể từ lần đầu thấy;
 *  - phải vắng 2 lần quét LIÊN TIẾP (một lần vắng có thể là pool vừa đóng mở lại);
 *  - lần quét bị cắt (trần dòng) không tính là "vắng" — có thể dòng đó nằm ở phần bị cắt.
 *
 * Cũng ghi SYN-SENT kéo dài (bên kia không trả lời — tường lửa, máy chết, service chết) và CLOSE-WAIT
 * dồn (app không đóng socket — rò kết nối) khi chúng kéo dài 2 lần quét, mỗi đợt báo MỘT lần.
 */

export interface ConnHistoryEntry {
  dir: 'in' | 'out'
  peerIp: string
  /** out: cổng bên kia; in: cổng của máy này. */
  port: number
  process: string | null
  firstSeen: number
  /** Lần cuối còn thấy ESTAB (null = chưa từng). */
  lastSeen: number | null
  /** Số lần quét có ESTAB. */
  seen: number
  /** Số lần quét (không bị cắt) kể từ lần đầu thấy. */
  scans: number
  /** Số lần quét liên tiếp gần nhất không có ESTAB. */
  miss: number
  lostAt: number | null
  lastCount: number
  synStreak: number
  synAlerted: boolean
  cwStreak: number
  cwAlerted: boolean
}

export type ConnHistory = Record<string, ConnHistoryEntry>

export const LOST_MIN_SEEN = 3
export const LOST_MIN_RATIO = 0.6
export const LOST_MISSES = 2
export const PROBLEM_STREAK = 2
/** Kết nối mất mà không nối lại: thôi nhắc sau 24 giờ (máy kia có thể đã bị bỏ hẳn). */
export const LOST_FORGET_MS = 24 * 3600_000
/** Mục không thấy lại trong 7 ngày thì quên. */
export const HISTORY_FORGET_MS = 7 * 24 * 3600_000
export const HISTORY_MAX_ENTRIES = 400

const isStable = (e: ConnHistoryEntry): boolean => e.seen >= LOST_MIN_SEEN && e.seen / Math.max(1, e.scans - e.miss) >= LOST_MIN_RATIO

interface Agg {
  dir: 'in' | 'out'
  peerIp: string
  port: number
  process: string | null
  estab: number
  syn: number
  cw: number
}

/**
 * Cập nhật lịch sử bằng một lần quét THÀNH CÔNG. Trả lịch sử mới (không sửa bản cũ) và các sự kiện
 * cần báo: kết nối mất / nối lại, SYN-SENT kéo dài, CLOSE-WAIT dồn.
 */
export function updateConnHistory(
  prev: ConnHistory,
  scan: ConnScanDto,
  hostId: string,
  now: number
): { history: ConnHistory; events: MapScanEvent[] } {
  const history: ConnHistory = {}
  for (const [k, e] of Object.entries(prev)) history[k] = { ...e }
  const events: MapScanEvent[] = []
  const event = (kind: MapScanEvent['kind'], e: { dir: 'in' | 'out'; peerIp: string; port: number; process: string | null }, count: number): void => {
    events.push({ kind, hostId, dir: e.dir, peerIp: e.peerIp, port: e.port, process: e.process, count, at: now })
  }

  // Gộp theo (chiều, đầu kia, cổng) — bỏ qua tiến trình/trạng thái
  const agg = new Map<string, Agg>()
  for (const c of scan.conns) {
    const port = c.dir === 'out' ? c.peerPort : c.localPort
    if (MAP_IGNORED_PORTS.has(port)) continue
    // Kết nối vào: chỉ theo dõi CLOSE-WAIT từ máy nội bộ (client internet ra vào liên tục, không phải phụ thuộc)
    if (c.dir === 'in' && !isPrivateIp(c.peerIp)) continue
    const key = `${c.dir}|${c.peerIp}|${port}`
    const a = agg.get(key) ?? { dir: c.dir, peerIp: c.peerIp, port, process: null, estab: 0, syn: 0, cw: 0 }
    a.process ??= c.process
    if (c.state === 'estab') a.estab += c.count
    else if (c.state === 'syn-sent') a.syn += c.count
    else a.cw += c.count
    agg.set(key, a)
  }

  for (const [key, a] of agg) {
    let e = history[key]
    if (!e) {
      // Kết nối vào chỉ đáng nhớ khi có CLOSE-WAIT; kết nối ra thì nhớ hết (để biết khi nó mất)
      if (a.dir === 'in' && a.cw < MAP_CLOSE_WAIT_WARN) continue
      e = {
        dir: a.dir,
        peerIp: a.peerIp,
        port: a.port,
        process: a.process,
        firstSeen: now,
        lastSeen: null,
        seen: 0,
        scans: 0,
        miss: 0,
        lostAt: null,
        lastCount: 0,
        synStreak: 0,
        synAlerted: false,
        cwStreak: 0,
        cwAlerted: false
      }
      history[key] = e
    }
    e.scans += 1
    if (a.process) e.process = a.process
    if (a.estab > 0) {
      e.seen += 1
      e.lastSeen = now
      e.miss = 0
      e.lastCount = a.estab
      if (e.lostAt !== null) {
        event('recovered', e, a.estab)
        e.lostAt = null
      }
    } else e.miss += 1

    if (a.dir === 'out' && a.syn > 0) {
      e.synStreak += 1
      if (e.synStreak >= PROBLEM_STREAK && !e.synAlerted) {
        event('syn', e, a.syn)
        e.synAlerted = true
      }
    } else {
      e.synStreak = 0
      e.synAlerted = false
    }
    if (a.cw >= MAP_CLOSE_WAIT_WARN) {
      e.cwStreak += 1
      if (e.cwStreak >= PROBLEM_STREAK && !e.cwAlerted) {
        event('closewait', e, a.cw)
        e.cwAlerted = true
      }
    } else {
      e.cwStreak = 0
      e.cwAlerted = false
    }
  }

  for (const [key, e] of Object.entries(history)) {
    if (agg.has(key)) continue
    e.synStreak = 0
    e.synAlerted = false
    e.cwStreak = 0
    e.cwAlerted = false
    if (scan.truncated) continue // có thể nằm ở phần bị cắt
    e.scans += 1
    e.miss += 1
  }

  for (const e of Object.values(history)) {
    if (e.dir !== 'out' || e.lostAt !== null || e.miss < LOST_MISSES || e.lastSeen === null) continue
    if (!isStable(e)) continue
    e.lostAt = now
    event('lost', e, e.lastCount)
  }

  // Quên: mất quá 24 giờ; không thấy lại trong 7 ngày; rồi cắt theo trần (bỏ mục cũ nhất, giữ mục đang mất)
  for (const [key, e] of Object.entries(history)) {
    if (e.lostAt !== null && now - e.lostAt > LOST_FORGET_MS) delete history[key]
    else if (e.lostAt === null && now - (e.lastSeen ?? e.firstSeen) > HISTORY_FORGET_MS) delete history[key]
  }
  const keys = Object.keys(history)
  if (keys.length > HISTORY_MAX_ENTRIES) {
    const order = keys.sort((a, b) => {
      const ea = history[a]!
      const eb = history[b]!
      if ((ea.lostAt !== null) !== (eb.lostAt !== null)) return ea.lostAt !== null ? 1 : -1
      return (ea.lastSeen ?? ea.firstSeen) - (eb.lastSeen ?? eb.firstSeen)
    })
    for (const key of order.slice(0, keys.length - HISTORY_MAX_ENTRIES)) delete history[key]
  }

  return { history, events }
}

/** Kết nối ra đang ở trạng thái mất → cho DTO / sơ đồ. */
export function lostFromHistory(history: ConnHistory): LostConnDto[] {
  return Object.values(history)
    .filter((e) => e.dir === 'out' && e.lostAt !== null)
    .map((e) => ({ peerIp: e.peerIp, peerPort: e.port, process: e.process, lostAt: e.lostAt!, lastCount: e.lastCount }))
    .sort((a, b) => b.lostAt - a.lostAt || a.peerIp.localeCompare(b.peerIp))
}

/** Lịch sử đọc từ file (ai cũng sửa tay được): giữ mục đúng hình. */
export function cleanConnHistory(raw: unknown): ConnHistory {
  const out: ConnHistory = {}
  if (!raw || typeof raw !== 'object') return out
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  let n = 0
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (n >= HISTORY_MAX_ENTRIES) break
    if (!v || typeof v !== 'object' || key.length > 200) continue
    const o = v as Record<string, unknown>
    const dir = o.dir === 'in' || o.dir === 'out' ? o.dir : null
    const peerIp = typeof o.peerIp === 'string' ? o.peerIp.slice(0, 64) : null
    const port = num(o.port)
    const firstSeen = num(o.firstSeen)
    if (!dir || !peerIp || port === null || firstSeen === null) continue
    out[key] = {
      dir,
      peerIp,
      port,
      process: typeof o.process === 'string' ? o.process.slice(0, 32) : null,
      firstSeen,
      lastSeen: num(o.lastSeen),
      seen: num(o.seen) ?? 0,
      scans: num(o.scans) ?? 0,
      miss: num(o.miss) ?? 0,
      lostAt: num(o.lostAt),
      lastCount: num(o.lastCount) ?? 0,
      synStreak: num(o.synStreak) ?? 0,
      synAlerted: o.synAlerted === true,
      cwStreak: num(o.cwStreak) ?? 0,
      cwAlerted: o.cwAlerted === true
    }
    n += 1
  }
  return out
}
