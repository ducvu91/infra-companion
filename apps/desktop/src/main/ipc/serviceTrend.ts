import { app } from 'electron'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appendServiceTrend, SERVICE_TREND_WINDOW_MS, type ServiceTrendPointDto } from '@infra/shared'

/**
 * Xu hướng 24 giờ của trang Services: mỗi lần quét được thì ghi một điểm (số service theo 4 nhóm +
 * load/RAM). Nằm ở `service-trend.json` (userData), không trong vault: chỉ là số đếm, không có tên
 * service hay địa chỉ. Ghi trễ 5 giây để bấm làm mới liên tục không ghi đĩa liên tục.
 */
const WRITE_DELAY_MS = 5_000

let cache: Record<string, ServiceTrendPointDto[]> | null = null
let timer: ReturnType<typeof setTimeout> | null = null

function filePath(): string {
  return join(app.getPath('userData'), 'service-trend.json')
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const numOrNull = (v: unknown): number | null => (isNum(v) ? v : null)

/** File hỏng hay bị sửa tay thì bỏ phần sai, giữ phần đọc được: đây là số liệu phụ, không đáng làm hỏng trang. */
function sanitize(raw: unknown, now: number): Record<string, ServiceTrendPointDto[]> {
  const out: Record<string, ServiceTrendPointDto[]> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [hostId, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue
    const points: ServiceTrendPointDto[] = []
    for (const p of list as Record<string, unknown>[]) {
      if (!p || !isNum(p.ts) || p.ts < now - SERVICE_TREND_WINDOW_MS) continue
      if (![p.running, p.active, p.stopped, p.failed].every(isNum)) continue
      points.push({
        ts: p.ts,
        running: p.running as number,
        active: p.active as number,
        stopped: p.stopped as number,
        failed: p.failed as number,
        loadPct: numOrNull(p.loadPct),
        memPct: numOrNull(p.memPct)
      })
    }
    if (points.length) out[hostId] = points.sort((a, b) => a.ts - b.ts)
  }
  return out
}

function load(): Record<string, ServiceTrendPointDto[]> {
  if (cache) return cache
  try {
    cache = sanitize(JSON.parse(readFileSync(filePath(), 'utf8')) as unknown, Date.now())
  } catch {
    cache = {}
  }
  return cache
}

function write(): void {
  timer = null
  if (!cache) return
  const now = Date.now()
  // Host đã lâu không quét: bỏ hẳn, để file không phình theo số host từng mở.
  for (const [hostId, points] of Object.entries(cache)) {
    const last = points[points.length - 1]
    if (!last || last.ts < now - SERVICE_TREND_WINDOW_MS) delete cache[hostId]
  }
  try {
    const tmp = `${filePath()}.tmp`
    writeFileSync(tmp, JSON.stringify(cache), 'utf8')
    renameSync(tmp, filePath())
  } catch (error) {
    console.error('[service-trend] cannot write:', error instanceof Error ? error.message : error)
  }
}

export function recordServiceTrend(hostId: string, point: ServiceTrendPointDto): ServiceTrendPointDto[] {
  const all = load()
  const next = appendServiceTrend(all[hostId] ?? [], point)
  all[hostId] = next
  timer ??= setTimeout(write, WRITE_DELAY_MS)
  return next
}

export function serviceTrendOf(hostId: string): ServiceTrendPointDto[] {
  const cutoff = Date.now() - SERVICE_TREND_WINDOW_MS
  return (load()[hostId] ?? []).filter((p) => p.ts >= cutoff)
}

/** Gọi lúc thoát app: ghi nốt điểm đang chờ. */
export function flushServiceTrend(): void {
  if (!timer) return
  clearTimeout(timer)
  write()
}
