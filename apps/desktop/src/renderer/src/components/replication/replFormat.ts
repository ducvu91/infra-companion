import { replicaHeadline, type ReplBucket, type ReplOverall, type ReplSampleDto, type ReplTone } from '@infra/shared'
import type { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'

/** Định dạng + màu dùng chung cho mọi phần của trang Replication. */

export type Translate = ReturnType<typeof useT>

/** Màu theo tình trạng — biến theme, nên Tối / Sáng / Neon tự đổi. */
export const TONE_COLOR: Record<ReplTone | 'none', string> = {
  ok: 'var(--c-success)',
  lag: 'var(--c-warning)',
  unknown: 'var(--c-accent)',
  broken: 'var(--c-danger)',
  none: 'var(--c-edge-strong)'
}

export const BUCKET_COLOR: Record<ReplBucket, string> = {
  ok: 'var(--c-success)',
  warn: 'var(--c-warning)',
  error: 'var(--c-danger)',
  none: 'var(--c-edge-strong)'
}

export const OVERALL_COLOR: Record<ReplOverall, string> = {
  ok: 'var(--c-success)',
  warn: 'var(--c-warning)',
  broken: 'var(--c-danger)',
  unmeasured: 'var(--c-subtle)'
}

export const OVERALL_KEY: Record<ReplOverall, I18nKey> = {
  ok: 'rp.overall.ok',
  warn: 'rp.overall.warn',
  broken: 'rp.overall.broken',
  unmeasured: 'rp.overall.unmeasured'
}

/**
 * Màu từng replica trên biểu đồ trễ: 5 màu theo đúng thứ tự đã kiểm bằng bộ kiểm bảng màu (tách
 * được cả với người mù màu khi đứng cạnh nhau). Nhiều hơn 5 thì biểu đồ chỉ vẽ 5 con trễ nhất.
 * Khai bằng biến CSS `--rp-s1..5` vì nền sáng cần bậc màu khác nền tối.
 */
export const SERIES_COLORS = ['var(--rp-s1)', 'var(--rp-s2)', 'var(--rp-s3)', 'var(--rp-s4)', 'var(--rp-s5)'] as const

export function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m${sec % 60 ? ` ${sec % 60}s` : ''}`
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return `${h}h${m ? ` ${m}m` : ''}`
}

export function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let i = 0
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024
    i += 1
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[i]}`
}

export function fmtRate(bps: number): string {
  return `${fmtBytes(bps)}/s`
}

/** Khác file binlog thì KHÔNG suy ra được số byte — hiện số file thay vì bịa một con số. */
export function fmtGap(bytes: number | null, filesBehind: number | null, t: Translate): string {
  if (bytes !== null) return fmtBytes(bytes)
  if (filesBehind !== null && filesBehind > 0) return t('repl.filesBehind', { n: filesBehind })
  return '—'
}

export function posText(file: string | null | undefined, pos: number | null | undefined): string {
  if (!file) return '—'
  return `${file}:${pos ?? '?'}`
}

export function boolText(value: boolean | null | undefined, t: Translate): string {
  if (value === true) return 'ON'
  if (value === false) return 'OFF'
  return t('repl.unknown')
}

export function headlineText(sample: ReplSampleDto, t: Translate): string {
  const h = replicaHeadline(sample)
  switch (h.kind) {
    case 'unreadable':
      return t('repl.head.unreadable')
    case 'notReplica':
      return t('repl.head.notReplica')
    case 'broken':
      return t('repl.head.broken')
    case 'unknownLag':
      return t('repl.head.runningUnknownLag')
    case 'inSync':
      return t('repl.head.inSync')
    case 'behind':
      return t('repl.head.behind', { lag: fmtDuration(h.lagSec ?? 0) })
  }
}

/** Chữ trên đường nối của sơ đồ: độ trễ khi đo được, ký hiệu khi không. */
export function lagBadge(sample: ReplSampleDto): string {
  const h = replicaHeadline(sample)
  if (h.kind === 'unreadable' || h.kind === 'notReplica' || h.kind === 'broken') return '✕'
  return h.lagSec === null ? '?' : fmtDuration(h.lagSec)
}

/** "12 giây trước" — đủ để biết số liệu còn tươi không, không cần giờ phút giây. */
export function ago(ts: number, now: number, t: Translate): string {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 60) return t('rp.agoSec', { n: s })
  if (s < 3600) return t('rp.agoMin', { n: Math.floor(s / 60) })
  return t('rp.agoHour', { n: Math.floor(s / 3600) })
}

export function readLs<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  const v = localStorage.getItem(key) as T | null
  return v && allowed.includes(v) ? v : fallback
}

export function writeLs(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* chỉ mất phần ghi nhớ */
  }
}
