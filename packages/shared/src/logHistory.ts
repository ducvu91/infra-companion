/**
 * Lịch sử Phân tích log — các lần chạy được lưu lại để mở trang ra vẫn thấy kết quả lần trước.
 *
 * Báo cáo có IP khách truy cập, đường dẫn và nội dung dòng lỗi (đôi khi kèm tham số request) nên
 * nằm trong vault, MÃ HOÁ như lịch sử chẩn đoán AI; cột để trần chỉ có số đếm (`LogHistorySummary`).
 * Hàm ở đây thuần: tóm tắt, kiểm bản ghi đọc lại, quyết định có lưu hay không.
 */
import { analyzeLogReport, overallSeverity, type LogSeverity } from './logFindings'
import { LOG_RANGES, type LogRange, type LogReportDto } from './logReport'

/**
 * Đổi hình dữ liệu của báo cáo (thêm/bớt trường mà view đọc) thì TĂNG số này: bản lưu khác số bị
 * bỏ qua thay vì làm sập trang vì thiếu một trường.
 */
export const LOG_REPORT_SCHEMA = 1

/** Số lần chạy giữ lại cho MỖI máy, và tổng cả vault. */
export const LOG_HISTORY_PER_HOST = 10
export const LOG_HISTORY_TOTAL = 100

/** Chỉ số đếm — được để trần trong vault (không IP, không đường dẫn, không nội dung log). */
export interface LogHistorySummary {
  severity: LogSeverity | 'ok'
  findings: number
  requests: number | null
  c5: number | null
  errors: number | null
  accessFiles: number
  errorFiles: number
  failed: boolean
}

export interface LogHistoryItem {
  id: string
  hostId: string
  range: LogRange
  startedAt: number
  finishedAt: number
  summary: LogHistorySummary
  /** Câu trả lời AI đã được lưu kèm. */
  hasAi: boolean
}

export interface StoredLogReport {
  dto: LogReportDto
  ai: string | null
}

/** Bấm Dừng hoặc không phần nào đọc được thì không có gì đáng lưu. */
export function shouldStoreLogReport(dto: LogReportDto): boolean {
  return !dto.cancelled && (dto.access?.ok === true || dto.error?.ok === true)
}

export function logHistorySummary(dto: LogReportDto): LogHistorySummary {
  let findings: ReturnType<typeof analyzeLogReport> = []
  try {
    findings = analyzeLogReport(dto)
  } catch {
    // Tóm tắt chỉ là phụ — không được chặn việc lưu báo cáo
  }
  const a = dto.access?.ok ? dto.access.report : null
  const e = dto.error?.ok ? dto.error.report : null
  return {
    severity: overallSeverity(findings),
    findings: findings.length,
    requests: a ? a.total : null,
    c5: a ? a.c5 : null,
    errors: e ? e.byLevel.crit + e.byLevel.error : null,
    accessFiles: dto.accessPaths.length,
    errorFiles: dto.errorPaths.length,
    failed: (dto.access !== null && !dto.access.ok) || (dto.error !== null && !dto.error.ok)
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const isStrArr = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const isPart = (v: unknown): boolean => v === null || (isObj(v) && typeof v.ok === 'boolean' && (v.ok ? isObj(v.report) : typeof v.problem === 'string'))

/**
 * Đọc lại một bản đã lưu. Sai schema hoặc thiếu trường thì trả về null — trang coi như không có
 * bản lưu, không cố vẽ một báo cáo nửa vời.
 */
export function parseStoredLogReport(json: string, schema: number): StoredLogReport | null {
  if (schema !== LOG_REPORT_SCHEMA) return null
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return null
  }
  if (!isObj(raw) || !isObj(raw.dto)) return null
  const d = raw.dto
  if (typeof d.runId !== 'string' || typeof d.hostId !== 'string' || !(LOG_RANGES as readonly unknown[]).includes(d.range)) return null
  if (!isStrArr(d.accessPaths) || !isStrArr(d.errorPaths) || !isPart(d.access) || !isPart(d.error)) return null
  if (typeof d.startedAt !== 'number' || typeof d.finishedAt !== 'number') return null
  return { dto: d as unknown as LogReportDto, ai: typeof raw.ai === 'string' && raw.ai.trim() ? raw.ai : null }
}

/** Cột `summary` đọc lại — hỏng thì về bản rỗng, danh sách vẫn hiện được. */
export function parseLogHistorySummary(json: string): LogHistorySummary {
  const empty: LogHistorySummary = { severity: 'ok', findings: 0, requests: null, c5: null, errors: null, accessFiles: 0, errorFiles: 0, failed: false }
  try {
    const s = JSON.parse(json) as Partial<LogHistorySummary>
    if (!isObj(s)) return empty
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
    return {
      severity: s.severity === 'critical' || s.severity === 'warning' || s.severity === 'info' || s.severity === 'ok' ? s.severity : 'ok',
      findings: num(s.findings) ?? 0,
      requests: num(s.requests),
      c5: num(s.c5),
      errors: num(s.errors),
      accessFiles: num(s.accessFiles) ?? 0,
      errorFiles: num(s.errorFiles) ?? 0,
      failed: s.failed === true
    }
  } catch {
    return empty
  }
}
