import type { ErrorLevel, LogCommandLabel, LogFinding, LogReportProblem, LogSeverity } from '@infra/shared'
import type { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'

/** Định dạng + màu dùng chung cho mọi phần của trang Phân tích log. */

export type Translate = ReturnType<typeof useT>

export const SEV_COLOR: Record<LogSeverity | 'ok', string> = {
  critical: 'var(--c-danger)',
  warning: 'var(--c-warning)',
  info: 'var(--tone-blue)',
  ok: 'var(--c-success)'
}

export const SEV_KEY: Record<LogSeverity | 'ok', I18nKey> = {
  critical: 'la.sev.critical',
  warning: 'la.sev.warning',
  info: 'la.sev.info',
  ok: 'la.sev.ok'
}

export const LEVEL_COLOR: Record<ErrorLevel, string> = {
  crit: 'var(--c-danger)',
  error: 'color-mix(in srgb, var(--c-danger) 55%, var(--c-warning))',
  warn: 'var(--c-warning)',
  info: 'var(--c-subtle)'
}

export const LEVEL_KEY: Record<ErrorLevel, I18nKey> = {
  crit: 'la.level.crit',
  error: 'la.level.error',
  warn: 'la.level.warn',
  info: 'la.level.info'
}

export const CMD_LABEL_KEY: Record<LogCommandLabel, I18nKey> = {
  recent: 'la.cmd.recent',
  agents: 'la.cmd.agents',
  config: 'la.cmd.config',
  kernel: 'la.cmd.kernel',
  coredump: 'la.cmd.coredump',
  resources: 'la.cmd.resources',
  errorTail: 'la.cmd.errorTail',
  db: 'la.cmd.db',
  listen: 'la.cmd.listen'
}

export const PROBLEM_KEY: Record<LogReportProblem | 'exec', I18nKey> = {
  date: 'la.problem.date',
  nofile: 'la.problem.nofile',
  unreadable: 'la.problem.unreadable',
  incomplete: 'la.problem.incomplete',
  'empty-output': 'la.problem.empty',
  exec: 'la.problem.exec'
}

const nf = new Intl.NumberFormat()
const nfCompact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 })

export const fmtN = (n: number): string => nf.format(n)
/** 12,46 Tr / 12.46M — chỉ cho ô số lớn; bảng dùng số đầy đủ. */
export const fmtCompact = (n: number): string => (Math.abs(n) < 100_000 ? nf.format(n) : nfCompact.format(n))
export const fmtPct = (part: number, whole: number, digits = 2): string => (whole > 0 ? `${((part / whole) * 100).toFixed(digits)}%` : '—')

/** Chênh lệch so với kỳ trước: null khi kỳ trước không có số (không bịa "+∞%"). */
export function deltaPct(now: number, prev: number): number | null {
  if (prev <= 0) return null
  return ((now - prev) / prev) * 100
}

export function fmtDelta(d: number | null): string {
  if (d === null) return '—'
  const s = Math.abs(d) >= 100 ? d.toFixed(0) : d.toFixed(1)
  return `${d >= 0 ? '+' : ''}${s}%`
}

/** Tham số của phát hiện → chuỗi đã định dạng số theo locale. */
function fmtParams(f: LogFinding): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(f.params)) out[k] = typeof v === 'number' ? fmtN(v) : v
  return out
}

export const findingTitle = (t: Translate, f: LogFinding): string => t(`la.f.${f.kind}` as I18nKey, fmtParams(f))
export const findingDetail = (t: Translate, f: LogFinding): string => t(`la.f.${f.kind}.d` as I18nKey, fmtParams(f))
export const findingRec = (t: Translate, f: LogFinding): string => t(`la.rec.${f.kind}` as I18nKey, fmtParams(f))
