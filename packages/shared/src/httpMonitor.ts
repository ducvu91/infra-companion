import type {
  HttpCheckBucketDto,
  HttpCheckDetailDto,
  HttpCheckDto,
  HttpCheckEventDto,
  HttpCheckRangeDto,
  HttpCheckResultDto
} from './types'

/**
 * Trang URL Monitor — phần tính toán thuần: trạng thái từng URL, sự kiện chuyển trạng thái, chia ô
 * cho biểu đồ, gom nhóm, số tổng. Phần đo ở `packages/core/httpcheck`, lịch chạy ở main.
 */

export type HttpCheckState = 'paused' | 'pending' | 'down' | 'warn' | 'up'
/** Vì sao một URL đang vàng. */
export type HttpCheckWarn = 'flaky' | 'slow' | 'cert'

/** Cert còn ít hơn chừng này ngày thì vàng. Dưới 14 ngày core đã coi là fail (đỏ). */
export const HTTP_CERT_WARN_DAYS = 30

export const HTTP_RANGES = {
  '24h': 24 * 3_600_000,
  '7d': 7 * 24 * 3_600_000,
  '30d': 30 * 24 * 3_600_000
} as const
export type HttpRange = keyof typeof HTTP_RANGES

/** Ngưỡng chậm hợp lệ: 0 (tắt) hoặc trong khoảng này. */
export const HTTP_SLOW_LIMITS = { min: 50, max: 60_000 } as const

type Last = Pick<HttpCheckResultDto, 'ok' | 'latencyMs' | 'certDaysLeft'>

export function isSlow(slowMs: number, latencyMs: number | null): boolean {
  return slowMs > 0 && latencyMs !== null && latencyMs > slowMs
}

/**
 * Trạng thái hiện tại của một URL:
 *  · `down` (đỏ) — đã fail đủ số lần liên tiếp để báo (`alerting` của main).
 *  · `warn` (vàng) — lần đo cuối fail nhưng chưa tới ngưỡng báo (chập chờn), hoặc ok mà chậm hơn
 *    ngưỡng, hoặc cert còn dưới 30 ngày.
 *  · `pending` — đang bật mà chưa đo lần nào; `paused` — đã tắt.
 */
export function httpCheckState(
  check: Pick<HttpCheckDto, 'enabled' | 'slowMs'>,
  summary: { alerting: boolean; last: Last | null } | undefined
): { state: HttpCheckState; warn: HttpCheckWarn | null } {
  if (!check.enabled) return { state: 'paused', warn: null }
  const last = summary?.last ?? null
  if (!last) return { state: 'pending', warn: null }
  if (summary?.alerting) return { state: 'down', warn: null }
  if (!last.ok) return { state: 'warn', warn: 'flaky' }
  if (isSlow(check.slowMs, last.latencyMs)) return { state: 'warn', warn: 'slow' }
  if (last.certDaysLeft !== null && last.certDaysLeft < HTTP_CERT_WARN_DAYS) return { state: 'warn', warn: 'cert' }
  return { state: 'up', warn: null }
}

type Row = Pick<HttpCheckResultDto, 'ts' | 'ok' | 'status' | 'latencyMs' | 'error'>

/**
 * Sự kiện chuyển trạng thái trong chuỗi kết quả (cũ → mới), trả về MỚI NHẤT TRƯỚC:
 * sập (ok/chậm → fail), lên lại (fail → ok), chậm (ok → chậm), bình thường lại (chậm → ok).
 * Lần đo đầu của khoảng mà đang fail/chậm thì cũng thành sự kiện — không biết nó bắt đầu từ bao
 * giờ, nhưng im lặng thì trông như khoảng đó không có chuyện gì.
 */
export function httpCheckEvents(rows: readonly Row[], slowMs: number, limit = 50): HttpCheckEventDto[] {
  const out: HttpCheckEventDto[] = []
  let prev: 'up' | 'slow' | 'down' | null = null
  for (const r of rows) {
    const state = !r.ok ? 'down' : isSlow(slowMs, r.latencyMs) ? 'slow' : 'up'
    let kind: HttpCheckEventDto['kind'] | null = null
    if (prev === null) kind = state === 'down' ? 'down' : state === 'slow' ? 'slow' : null
    else if (state === 'down' && prev !== 'down') kind = 'down'
    else if (state !== 'down' && prev === 'down') kind = 'recover'
    else if (state === 'slow' && prev === 'up') kind = 'slow'
    else if (state === 'up' && prev === 'slow') kind = 'normal'
    if (kind) out.push({ ts: r.ts, kind, status: r.status, latencyMs: r.latencyMs, error: r.ok ? null : r.error })
    prev = state
  }
  return out.reverse().slice(0, Math.max(0, limit))
}

/**
 * % sẵn sàng, 2 chữ số thập phân, làm tròn XUỐNG: 1 lần fail trong 30 nghìn lần đo vẫn phải ra
 * 99,99% chứ không được tròn lên thành 100%.
 */
export function uptimePercent(okCount: number, total: number): number | null {
  if (total <= 0) return null
  return Math.floor((okCount / total) * 10_000) / 100
}

/** Chi tiết một check trong [from, to]: chia `buckets` ô bằng nhau, p95, sự kiện. */
export function httpCheckDetail(
  checkId: string,
  rows: readonly HttpCheckResultDto[],
  opts: { from: number; to: number; buckets: number; slowMs: number; eventLimit?: number; lastFailTs: number | null; firstTs: number | null }
): HttpCheckDetailDto {
  const n = Math.max(1, Math.floor(opts.buckets))
  const span = Math.max(1, opts.to - opts.from)
  const width = span / n
  const acc = Array.from({ length: n }, () => ({ total: 0, fails: 0, sum: 0, count: 0, max: null as number | null }))
  const inRange = rows.filter((r) => r.ts >= opts.from && r.ts <= opts.to)
  const okLatencies: number[] = []
  let okCount = 0
  for (const r of inRange) {
    const i = Math.min(n - 1, Math.floor((r.ts - opts.from) / width))
    const b = acc[i]!
    b.total += 1
    if (!r.ok) {
      b.fails += 1
      continue
    }
    okCount += 1
    if (r.latencyMs !== null) {
      b.sum += r.latencyMs
      b.count += 1
      b.max = b.max === null ? r.latencyMs : Math.max(b.max, r.latencyMs)
      okLatencies.push(r.latencyMs)
    }
  }
  const buckets: HttpCheckBucketDto[] = acc.map((b, i) => ({
    from: Math.round(opts.from + i * width),
    to: Math.round(opts.from + (i + 1) * width),
    total: b.total,
    fails: b.fails,
    avgMs: b.count > 0 ? Math.round(b.sum / b.count) : null,
    maxMs: b.max
  }))
  const sorted = [...okLatencies].sort((a, b) => a - b)
  return {
    checkId,
    from: opts.from,
    to: opts.to,
    total: inRange.length,
    okCount,
    uptimePct: uptimePercent(okCount, inRange.length),
    avgLatencyMs: sorted.length > 0 ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length) : null,
    p95LatencyMs: sorted.length > 0 ? sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]! : null,
    buckets,
    events: httpCheckEvents(inRange, opts.slowMs, opts.eventLimit ?? 50),
    lastFailTs: opts.lastFailTs,
    firstTs: opts.firstTs
  }
}

/** Lần đo cuối so với trung bình của khoảng, theo % (âm = nhanh hơn). null khi thiếu số. */
export function latencyDelta(lastMs: number | null | undefined, avgMs: number | null | undefined): number | null {
  if (lastMs == null || avgMs == null || avgMs <= 0) return null
  return Math.round(((lastMs - avgMs) / avgMs) * 100)
}

/** Số trên dải ô đầu trang: đếm theo trạng thái, % sẵn sàng + thời gian phản hồi gộp cả danh sách. */
export function httpFleetTotals(
  checks: readonly Pick<HttpCheckDto, 'id' | 'enabled' | 'slowMs'>[],
  summaries: Record<string, { alerting: boolean; last: Last | null } | undefined>,
  ranges: Record<string, HttpCheckRangeDto | undefined>
): { total: number; up: number; warn: number; down: number; paused: number; pending: number; uptimePct: number | null; avgLatencyMs: number | null } {
  const out = { total: checks.length, up: 0, warn: 0, down: 0, paused: 0, pending: 0 }
  let ok = 0
  let all = 0
  let latSum = 0
  let latN = 0
  for (const c of checks) {
    out[httpCheckState(c, summaries[c.id]).state] += 1
    const r = ranges[c.id]
    if (!c.enabled || !r) continue
    ok += r.okCount
    all += r.total
    if (r.avgLatencyMs !== null && r.okCount > 0) {
      latSum += r.avgLatencyMs * r.okCount
      latN += r.okCount
    }
  }
  return { ...out, uptimePct: uptimePercent(ok, all), avgLatencyMs: latN > 0 ? Math.round(latSum / latN) : null }
}

export type HttpCheckFilter = 'all' | 'up' | 'warn' | 'down' | 'paused'

export interface HttpCheckGroup<C> {
  /** '' = chưa phân nhóm. */
  name: string
  checks: C[]
}

/**
 * Gom theo nhóm cho cột danh sách. Ô tìm khớp tên, URL và tên nhóm. Lọc `warn` gồm cả `pending`
 * không — chưa đo không phải cảnh báo; nó chỉ hiện ở `all`. Nhóm xếp A→Z, chưa phân nhóm xuống
 * cuối; trong nhóm xếp theo tên (so số tự nhiên). Không xếp theo trạng thái: dòng đang chọn mà
 * nhảy chỗ mỗi lần đo thì không bấm trúng được.
 */
export function httpCheckGroups<C extends Pick<HttpCheckDto, 'id' | 'label' | 'url' | 'group' | 'enabled' | 'slowMs'>>(
  checks: readonly C[],
  summaries: Record<string, { alerting: boolean; last: Last | null } | undefined>,
  query: string,
  filter: HttpCheckFilter
): HttpCheckGroup<C>[] {
  const q = query.trim().toLowerCase()
  const byName = new Map<string, C[]>()
  for (const c of checks) {
    const group = c.group.trim()
    if (q && !c.label.toLowerCase().includes(q) && !c.url.toLowerCase().includes(q) && !group.toLowerCase().includes(q)) continue
    if (filter !== 'all' && httpCheckState(c, summaries[c.id]).state !== filter) continue
    const list = byName.get(group) ?? []
    list.push(c)
    byName.set(group, list)
  }
  const cmp = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  return [...byName.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : cmp(a, b)))
    .map(([name, list]) => ({ name, checks: [...list].sort((a, b) => cmp(a.label, b.label)) }))
}

/** Thời gian "hoạt động liên tục": từ lần fail gần nhất, chưa fail bao giờ thì từ lần đo đầu. */
export function upStreakSince(detail: Pick<HttpCheckDetailDto, 'lastFailTs' | 'firstTs'>, lastOk: boolean | null): number | null {
  if (lastOk !== true) return null
  return detail.lastFailTs ?? detail.firstTs
}

