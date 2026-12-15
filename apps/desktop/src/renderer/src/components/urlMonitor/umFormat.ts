import type { HttpCheckDto, HttpCheckInput, HttpCheckState, HttpCheckWarn, HttpRange } from '@infra/shared'
import type { I18nKey } from '../../i18n/dict'

/** Định dạng dùng chung của trang Theo dõi URL. */

export const LOCALES = { vi: 'vi-VN', en: 'en-US', ja: 'ja-JP' } as const

type T = (key: I18nKey, vars?: Record<string, string | number>) => string

/** Màu theo trạng thái: biến theme, không phải mã màu (3 theme tự đổi). */
export const STATE_TONE: Record<HttpCheckState, string> = {
  up: 'var(--c-success)',
  warn: 'var(--c-warning)',
  down: 'var(--c-danger)',
  paused: 'var(--c-subtle)',
  pending: 'var(--c-muted)'
}

export const STATE_LABEL: Record<HttpCheckState, I18nKey> = {
  up: 'um.sUp',
  warn: 'um.sWarn',
  down: 'um.sDown',
  paused: 'um.sPaused',
  pending: 'um.sPending'
}

export const WARN_LABEL: Record<HttpCheckWarn, I18nKey> = {
  flaky: 'um.wFlaky',
  slow: 'um.wSlow',
  cert: 'um.wCert'
}

export const RANGE_LABEL: Record<HttpRange, I18nKey> = {
  '24h': 'um.range24h',
  '7d': 'um.range7d',
  '30d': 'um.range30d'
}

/** Cụm từ chuẩn của mã HTTP hay gặp — không dịch, đây là tên trong RFC. */
const HTTP_REASON: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout'
}

export function httpReason(status: number | null): string {
  return status === null ? '' : (HTTP_REASON[status] ?? '')
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  return ms >= 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`
}

/** 100 → "100%", 99.9 → "99.90%": số lẻ luôn đủ 2 chữ số để các dòng thẳng cột. */
export function fmtPct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined) return '—'
  return Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(2)}%`
}

/** Màu chữ của % sẵn sàng: ≥ 99,9 xanh, ≥ 95 vàng, còn lại đỏ. */
export function uptimeTone(pct: number | null | undefined): HttpCheckState {
  if (pct === null || pct === undefined) return 'pending'
  return pct >= 99.9 ? 'up' : pct >= 95 ? 'warn' : 'down'
}

export function fmtDuration(ms: number, t: T): string {
  const min = Math.max(0, Math.floor(ms / 60_000))
  const d = Math.floor(min / 1440)
  const h = Math.floor((min % 1440) / 60)
  const m = min % 60
  if (d > 0) return t('um.dDays', { d, h })
  if (h > 0) return t('um.dHours', { h, m })
  return t('um.dMins', { m })
}

export function fmtInterval(sec: number, t: T): string {
  if (sec % 3600 === 0) return t('um.everyH', { n: sec / 3600 })
  if (sec % 60 === 0) return t('um.everyM', { n: sec / 60 })
  return t('um.everyS', { n: sec })
}

/** "3 phút trước" theo ngôn ngữ app — Intl lo phần dịch. */
export function fmtAgo(ts: number, now: number, locale: string): string {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const sec = Math.round((ts - now) / 1000)
  const abs = Math.abs(sec)
  if (abs < 60) return rtf.format(sec, 'second')
  if (abs < 3600) return rtf.format(Math.round(sec / 60), 'minute')
  if (abs < 86_400) return rtf.format(Math.round(sec / 3600), 'hour')
  return rtf.format(Math.round(sec / 86_400), 'day')
}

/** Mốc thời gian: khoảng 24h chỉ cần giờ, khoảng dài hơn phải có ngày. */
export function fmtStamp(ts: number, locale: string, withDate: boolean): string {
  const d = new Date(ts)
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
  return withDate ? `${d.toLocaleDateString(locale, { day: '2-digit', month: '2-digit' })} ${time}` : time
}

export function fmtFull(ts: number, locale: string): string {
  return new Date(ts).toLocaleString(locale, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** DTO → input của `save` (bỏ `createdAt`, main tự giữ). */
export function toInput(check: HttpCheckDto): HttpCheckInput {
  return {
    id: check.id,
    label: check.label,
    url: check.url,
    method: check.method,
    expectStatus: check.expectStatus,
    keyword: check.keyword,
    intervalSec: check.intervalSec,
    timeoutMs: check.timeoutMs,
    resolveIp: check.resolveIp,
    failsBeforeAlert: check.failsBeforeAlert,
    hostId: check.hostId,
    enabled: check.enabled,
    group: check.group,
    slowMs: check.slowMs
  }
}
