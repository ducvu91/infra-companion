/**
 * Xuất một báo cáo Phân tích log ra file `.md` hoặc `.html` để gửi người khác hay lưu hồ sơ.
 *
 * Hai bước: `buildLogReportDoc` chọn nội dung (cùng số, cùng câu chữ với trang trong app — hàm dịch
 * và hàm định dạng số do renderer đưa vào), rồi `logReportDocToMarkdown` / `logReportDocToHtml` vẽ
 * ra từng định dạng. Hàm thuần, test ở `packages/core/src/logReport/logReportExport.test.ts`.
 *
 * ⚠️ Nội dung đến từ LOG của server: ai gửi request cũng viết được đường dẫn và User-Agent vào đó, và
 * câu trả lời AI có thể chép lại. Nên mọi chữ đều coi là không tin cậy: HTML escape hết, không có
 * script, có CSP chặn mọi tải ngoài; Markdown để giá trị trong khối code và vô hiệu ảnh/thẻ HTML —
 * mở file ở đâu cũng không gọi ra ngoài.
 */
import { splitLogAiAnswer } from './logAi'
import { logSourceLabel, overallSeverity, type LogFinding, type LogSeverity } from './logFindings'
import { isTomcatLog, logKeyLabel, type ErrorLevel, type LogReportDto } from './logReport'
import { parseMarkdownTable } from './markdownTable'
import { redactOutput } from './mcp'
import { setupReportFolderName } from './setupReport'

export type LogReportFormat = 'md' | 'html'

/** Báo cáo đã dựng xong, gửi sang main để lưu. */
export interface LogReportFile {
  format: LogReportFormat
  /** Tên gợi ý trong hộp lưu file. */
  name: string
  content: string
}

export interface LogReportSaveResult {
  ok: boolean
  path?: string
  reason?: 'canceled' | 'invalid' | 'io'
  /** Câu lỗi của hệ điều hành khi `reason` = 'io'. */
  message?: string
}

/** Trần cỡ file main chịu ghi — báo cáo thật chỉ cỡ vài chục KB. */
export const LOG_REPORT_FILE_MAX = 8 * 1024 * 1024

export interface LogReportExportInput {
  dto: LogReportDto
  findings: readonly LogFinding[]
  /** Câu trả lời AI đã lưu kèm lần chạy này (null = chưa hỏi). */
  ai: string | null
  hostLabel: string
  appVersion: string
  /** Mã ngôn ngữ cho `<html lang>`. */
  lang: string
  t: (key: string, params?: Record<string, string | number>) => string
  fmt: {
    n: (value: number) => string
    pct: (part: number, whole: number, digits?: number) => string
    /** Chênh lệch so với kỳ trước, đã thành chữ ("+12.0%", "—"). */
    delta: (now: number, prev: number) => string
    bytes: (value: number) => string
    /** Giờ của MÁY NÀY (lúc chạy xong). */
    time: (ms: number) => string
  }
}

// --- Mô hình tài liệu -------------------------------------------------------------------------

type Tone = 'danger' | 'warning' | 'ok' | 'info'

interface Cell {
  text: string
  /** Giá trị lấy từ log (đường dẫn, IP, lệnh…) → in dạng code. */
  code?: boolean
  /** Nhãn phụ đứng sau (tên file nguồn, "mới"…). */
  tag?: string
  tone?: Tone
  /** 0–1: vẽ thanh tỉ lệ (chỉ HTML). */
  share?: number
}

interface Col {
  label: string
  num?: boolean
}

interface Series {
  label: string
  color: string
  values: number[]
}

export type LogReportBlock =
  | { kind: 'text'; text: string; tone?: Tone }
  | { kind: 'facts'; rows: { label: string; value: Cell | Cell[] }[] }
  | { kind: 'stats'; items: { label: string; value: string; sub?: string; tone?: Tone }[] }
  | { kind: 'heading'; text: string }
  | { kind: 'table'; cols: Col[]; rows: Cell[][] }
  | { kind: 'chart'; keys: string[]; series: Series[]; note: string; busiest: string; timeLabel: string; totalLabel: string; dataLabel: string }
  | { kind: 'finding'; severity: LogSeverity; badge: string; title: string; detail: string; recLabel: string; rec: string; commands: { label: string; command: string }[] }
  | { kind: 'examples'; summary: string; items: { title: string; meta: string; text: string }[] }
  | { kind: 'markdown'; text: string }

export interface LogReportDoc {
  lang: string
  title: string
  subtitle: string
  sections: { title: string | null; blocks: LogReportBlock[] }[]
  footer: string
}

/**
 * Màu trên nền trắng, đã kiểm bằng validate_palette (mù màu + khoảng cách thường). Vàng dưới 3:1 so
 * với nền nên biểu đồ luôn kèm chú giải có số và bảng số liệu.
 */
const COLOR = { ok: '#3b6fd4', warn: '#eda100', bad: '#c9302c', crit: '#6b2fa0' } as const

const LEVEL_TONE: Record<ErrorLevel, Tone> = { crit: 'danger', error: 'danger', warn: 'warning', info: 'info' }
const LEVELS = ['crit', 'error', 'warn'] as const
/** Bảng nào cũng cắt ở đây: báo cáo để đọc, không phải để thay file log. */
const TOP_ROWS = 15
const SIGNATURE_ROWS = 25
const EXAMPLE_ROWS = 10

const MYSQL_PASSWORD_FLAG = /\(using password: (YES|NO)\)/g

/**
 * Che bí mật lẫn trong chữ lấy từ log trước khi ra file. Giữ nguyên `(using password: YES)` của
 * MySQL: bộ che coi đó là mật khẩu, trong khi nó chính là manh mối của lỗi đăng nhập DB.
 */
function hide(text: string): string {
  const kept: string[] = []
  const guarded = text.replace(MYSQL_PASSWORD_FLAG, (m) => `\u0002${kept.push(m) - 1}\u0002`)
  return redactOutput(guarded).text.replace(/\u0002(\d+)\u0002/g, (_m, i: string) => kept[Number(i)] ?? '')
}

/** Ô lấy từ log (đường dẫn có thể mang `?token=…`) che ở MỘT chỗ, sau khi dựng xong mọi bảng. */
function hideCells(b: LogReportBlock): LogReportBlock {
  const cell = (c: Cell): Cell => (c.code ? { ...c, text: hide(c.text) } : c)
  if (b.kind === 'table') return { ...b, rows: b.rows.map((r) => r.map(cell)) }
  if (b.kind === 'facts') return { ...b, rows: b.rows.map((r) => ({ ...r, value: Array.isArray(r.value) ? r.value.map(cell) : cell(r.value) })) }
  return b
}

export function buildLogReportDoc(input: LogReportExportInput): LogReportDoc {
  const { dto, findings, t, fmt } = input
  const a = dto.access?.ok ? dto.access.report : null
  const e = dto.error?.ok ? dto.error.report : null
  const win = a?.window ?? e?.window ?? null
  const sections: LogReportDoc['sections'] = []

  // ── Thông tin chung
  const facts: Extract<LogReportBlock, { kind: 'facts' }>['rows'] = [{ label: t('la.host'), value: { text: input.hostLabel } }]
  if (win) {
    facts.push({ label: t('la.x.window'), value: { text: t('la.window', { range: t(`la.range.${dto.range}`), from: logKeyLabel(win.from), to: logKeyLabel(win.now) }) } })
    facts.push({ label: t('la.x.compare'), value: { text: `${logKeyLabel(win.prevFrom)} → ${logKeyLabel(win.from)}` } })
  } else {
    facts.push({ label: t('la.x.window'), value: { text: t(`la.range.${dto.range}`) } })
  }
  facts.push({ label: t('la.x.ranAt'), value: { text: fmt.time(dto.finishedAt) } })
  const sourceCells = (paths: readonly string[], sources: readonly { path: string; found: number }[] | undefined): Cell[] =>
    paths.map((path, i) => ({ text: path, code: true, tag: sources?.[i] && sources[i].found === 0 ? t('la.src.notFound') : isTomcatLog(path) ? 'Tomcat' : undefined }))
  if (dto.accessPaths.length) facts.push({ label: t('la.accessLog'), value: sourceCells(dto.accessPaths, a?.sources) })
  if (dto.errorPaths.length) facts.push({ label: t('la.errorLog'), value: sourceCells(dto.errorPaths, e?.sources) })
  const general: LogReportBlock[] = [{ kind: 'facts', rows: facts }]
  const problems: Array<[string, LogReportDto['access'] | LogReportDto['error']]> = [
    [t('la.accessLog'), dto.access],
    [t('la.errorLog'), dto.error]
  ]
  for (const [label, part] of problems) {
    if (!part || part.ok) continue
    const problem = t(`la.problem.${part.problem === 'empty-output' ? 'empty' : part.problem}`)
    general.push({ kind: 'text', tone: 'warning', text: `${label}: ${problem}${part.detail ? ` (${hide(part.detail)})` : ''}` })
  }
  for (const [label, report] of [[t('la.accessLog'), a], [t('la.errorLog'), e]] as const) {
    const denied = report?.files.filter((f) => f.lines === -1) ?? []
    if (denied.length) general.push({ kind: 'text', tone: 'warning', text: `${label}: ${t('la.filesDenied', { n: denied.length })} — ${denied.map((f) => f.path).join(', ')}` })
  }
  sections.push({ title: null, blocks: general })

  // ── Tóm tắt
  const overall = overallSeverity(findings)
  const count = (s: LogSeverity): number => findings.filter((f) => f.severity === s).length
  const stats: Extract<LogReportBlock, { kind: 'stats' }>['items'] = [
    {
      label: t('la.k.overall'),
      value: t(`la.sev.${overall}`),
      sub: findings.length ? t('la.k.overallSub', { c: count('critical'), w: count('warning'), i: count('info') }) : t('la.k.overallNone'),
      tone: overall === 'critical' ? 'danger' : overall
    }
  ]
  const prev = (now: number, before: number): string => t('la.k.vsPrev', { d: fmt.delta(now, before) })
  if (a) {
    const perSec = (n: number, sec: number): string => t('la.k.rateV', { v: fmt.n(Math.round((n / Math.max(1, sec)) * 10) / 10) })
    stats.push(
      { label: t('la.k.requests'), value: fmt.n(a.total), sub: prev(a.total, a.prev.total) },
      { label: t('la.k.ips'), value: fmt.n(a.uniqueIps), sub: prev(a.uniqueIps, a.prev.uniqueIps) },
      {
        label: t('la.k.errors'),
        value: fmt.pct(a.c4 + a.c5, a.total),
        sub: t('la.k.errorsSub', { c4: fmt.pct(a.c4, a.total), c5: fmt.pct(a.c5, a.total) }),
        tone: a.total > 0 && a.c5 / a.total >= 0.05 ? 'danger' : a.total > 0 && a.c5 / a.total >= 0.01 ? 'warning' : undefined
      },
      {
        label: t('la.k.rate'),
        value: perSec(a.total, a.buckets.length * a.window.stepMin * 60),
        sub: a.peakMinute ? `${t('la.k.rateSub', { v: fmt.n(Math.round((a.peakMinute.count / 60) * 10) / 10) })} · ${logKeyLabel(a.peakMinute.key)}` : undefined
      },
      { label: t('la.k.bytes'), value: fmt.bytes(a.bytes), sub: prev(a.bytes, a.prev.bytes) }
    )
  }
  if (e) {
    for (const lv of LEVELS) {
      stats.push({ label: `${t('la.errorLog')} · ${t(`la.level.${lv}`)}`, value: fmt.n(e.byLevel[lv]), sub: t('la.k.prevN', { n: fmt.n(e.prevByLevel[lv]) }), tone: e.byLevel[lv] > 0 && lv === 'crit' ? 'danger' : undefined })
    }
  }
  if (a || e) sections.push({ title: t('la.x.summary'), blocks: [{ kind: 'stats', items: stats }] })

  // ── Bất thường
  if (a || e) {
    const params = (f: LogFinding): Record<string, string> =>
      Object.fromEntries(Object.entries(f.params).map(([k, v]) => [k, typeof v === 'number' ? fmt.n(v) : hide(v)]))
    sections.push({
      title: `${t('la.c.findings')} (${findings.length})`,
      blocks: findings.length
        ? findings.map((f): LogReportBlock => ({
            kind: 'finding',
            severity: f.severity,
            badge: t(`la.sev.${f.severity}`),
            title: t(`la.f.${f.kind}`, params(f)),
            detail: t(`la.f.${f.kind}.d`, params(f)),
            recLabel: t('la.recLabel'),
            rec: t(`la.rec.${f.kind}`, params(f)),
            commands: f.commands.map((c) => ({ label: t(`la.cmd.${c.label}`), command: hide(c.command) }))
          }))
        : [{ kind: 'text', text: t('la.noFindings') }]
    })
  }

  // ── AI (chỉ khi đã hỏi)
  if (input.ai?.trim()) {
    const parts = splitLogAiAnswer(hide(input.ai))
    const blocks: LogReportBlock[] = [{ kind: 'text', text: t('la.x.aiNote') }]
    if (parts.analysis) blocks.push({ kind: 'markdown', text: parts.analysis })
    if (parts.fix) blocks.push({ kind: 'heading', text: t('la.ai.fixTitle') }, { kind: 'markdown', text: parts.fix })
    sections.push({ title: t('la.c.ai'), blocks })
  }

  const chart = (keys: string[], series: Series[], stepMin: number): LogReportBlock => ({
    kind: 'chart',
    keys,
    series,
    note: t('la.c.bucket', { n: stepMin }),
    busiest: t('la.x.busiest'),
    timeLabel: t('la.x.time'),
    totalLabel: t('la.x.total'),
    dataLabel: t('la.x.data')
  })

  // ── Access log
  if (a) {
    const multi = a.sources.length > 1
    const fileOf = (src: number): string | undefined => (multi ? logSourceLabel(dto.accessPaths[src] ?? '') : undefined)
    const num = (n: number, tone?: Tone): Cell => ({ text: fmt.n(n), tone })
    const blocks: LogReportBlock[] = [
      { kind: 'heading', text: t('la.c.traffic') },
      chart(
        a.buckets.map((b) => b.key),
        [
          { label: t('la.chart.ok'), color: COLOR.ok, values: a.buckets.map((b) => Math.max(0, b.total - b.c4 - b.c5)) },
          { label: '4xx', color: COLOR.warn, values: a.buckets.map((b) => b.c4) },
          { label: '5xx', color: COLOR.bad, values: a.buckets.map((b) => b.c5) }
        ],
        a.window.stepMin
      )
    ]
    if (multi) {
      blocks.push(
        { kind: 'heading', text: t('la.c.sources') },
        {
          kind: 'table',
          cols: [{ label: t('la.col.file') }, { label: t('la.col.requests'), num: true }, { label: t('la.col.vsPrev'), num: true }, { label: '4xx', num: true }, { label: '5xx', num: true }, { label: t('la.col.bytes'), num: true }],
          rows: a.sources.map((s) =>
            s.found === 0
              ? [{ text: s.path, code: true }, { text: t('la.src.notFound'), tone: 'warning' }, { text: '' }, { text: '' }, { text: '' }, { text: '' }]
              : [{ text: s.path, code: true }, num(s.total), { text: fmt.delta(s.total, s.prevTotal) }, { text: fmt.pct(s.c4, s.total, 1) }, { text: fmt.pct(s.c5, s.total), tone: s.total > 0 && s.c5 / s.total >= 0.01 ? 'danger' : undefined }, { text: fmt.bytes(s.bytes) }]
          )
        }
      )
    }
    const shareOf = (n: number, whole: number): Cell => ({ text: fmt.pct(n, whole, 1), share: whole > 0 ? n / whole : 0 })
    blocks.push(
      { kind: 'heading', text: t('la.c.status') },
      {
        kind: 'table',
        cols: [{ label: t('la.x.code') }, { label: t('la.col.count'), num: true }, { label: '%', num: true }],
        rows: a.statusCodes.slice(0, TOP_ROWS).map((c) => [{ text: c.code, tone: c.code.startsWith('5') ? 'danger' : c.code.startsWith('4') ? 'warning' : undefined }, num(c.count), shareOf(c.count, a.total)])
      },
      { kind: 'heading', text: t('la.c.topPaths') },
      {
        kind: 'table',
        cols: [{ label: t('la.col.path') }, { label: t('la.col.count'), num: true }, { label: '%', num: true }, { label: '4xx', num: true }, { label: '5xx', num: true }],
        rows: a.topPaths.slice(0, TOP_ROWS).map((p) => [{ text: p.path, code: true, tag: fileOf(p.src) }, num(p.count), shareOf(p.count, a.total), num(p.c4), num(p.c5, p.c5 > 0 ? 'danger' : undefined)])
      }
    )
    if (a.errorPaths.length) {
      blocks.push(
        { kind: 'heading', text: t('la.c.errorPaths') },
        {
          kind: 'table',
          cols: [{ label: t('la.col.path') }, { label: '5xx', num: true }, { label: t('la.col.of'), num: true }, { label: '%', num: true }],
          rows: a.errorPaths.slice(0, TOP_ROWS).map((p) => [{ text: p.path, code: true, tag: fileOf(p.src) }, num(p.c5, 'danger'), num(p.count), shareOf(p.c5, p.count)])
        }
      )
    }
    blocks.push(
      { kind: 'heading', text: t('la.c.topIps') },
      {
        kind: 'table',
        cols: [{ label: 'IP' }, { label: t('la.col.count'), num: true }, { label: '%', num: true }, { label: '4xx', num: true }, { label: '5xx', num: true }],
        rows: a.topIps.slice(0, TOP_ROWS).map((p) => [{ text: p.ip, code: true }, num(p.count), shareOf(p.count, a.total), num(p.c4), num(p.c5, p.c5 > 0 ? 'danger' : undefined)])
      }
    )
    if (a.topAgents.length) {
      blocks.push(
        { kind: 'heading', text: t('la.c.agents') },
        {
          kind: 'table',
          cols: [{ label: 'User-Agent' }, { label: t('la.col.count'), num: true }, { label: '%', num: true }],
          rows: a.topAgents.slice(0, TOP_ROWS).map((u) => [{ text: u.agent || '—', code: !!u.agent, tag: u.bot ? 'bot' : undefined }, num(u.count), shareOf(u.count, a.total)])
        }
      )
    }
    sections.push({ title: t('la.accessLog'), blocks })

    // ── Bảo mật: chỉ khi có gì để nói
    const sec: LogReportBlock[] = []
    if (a.sensitive.length) {
      sec.push(
        { kind: 'heading', text: t('la.s.paths') },
        {
          kind: 'table',
          cols: [{ label: t('la.col.path') }, { label: t('la.col.kind') }, { label: t('la.col.count'), num: true }, { label: '2xx', num: true }],
          rows: a.sensitive.slice(0, TOP_ROWS).map((r) => [{ text: r.path, code: true }, { text: t(r.kind === 'secret' ? 'la.s.kSecret' : 'la.s.kProbe') }, num(r.count), num(r.ok, r.ok > 0 && r.kind === 'secret' ? 'danger' : undefined)])
        }
      )
    }
    if (a.sensitiveIps.length) {
      sec.push(
        { kind: 'heading', text: t('la.s.ips') },
        { kind: 'table', cols: [{ label: 'IP' }, { label: t('la.col.count'), num: true }], rows: a.sensitiveIps.slice(0, TOP_ROWS).map((r) => [{ text: r.ip, code: true }, num(r.count)]) }
      )
    }
    if (a.loginIps.length) {
      sec.push(
        { kind: 'heading', text: t('la.s.loginIps') },
        {
          kind: 'table',
          cols: [{ label: 'IP' }, { label: 'POST', num: true }, { label: '401/403/429', num: true }],
          rows: a.loginIps.slice(0, TOP_ROWS).map((r) => [{ text: r.ip, code: true }, num(r.count), num(r.fail, r.fail >= 20 ? 'warning' : undefined)])
        }
      )
    }
    if (sec.length) sections.push({ title: t('la.tab.security'), blocks: sec })
  }

  // ── Error log
  if (e) {
    const multi = e.sources.length > 1
    const filesOf = (srcs: readonly number[]): string | undefined => (multi ? srcs.map((i) => logSourceLabel(dto.errorPaths[i] ?? '')).join(', ') : undefined)
    const num = (n: number, tone?: Tone): Cell => ({ text: fmt.n(n), tone })
    const blocks: LogReportBlock[] = [
      { kind: 'heading', text: t('la.e.chart') },
      chart(
        e.buckets.map((b) => b.key),
        [
          { label: t('la.level.warn'), color: COLOR.warn, values: e.buckets.map((b) => b.warn) },
          { label: t('la.level.error'), color: COLOR.bad, values: e.buckets.map((b) => b.error) },
          { label: t('la.level.crit'), color: COLOR.crit, values: e.buckets.map((b) => b.crit) }
        ],
        e.window.stepMin
      )
    ]
    if (multi) {
      blocks.push(
        { kind: 'heading', text: t('la.c.sources') },
        {
          kind: 'table',
          cols: [{ label: t('la.col.file') }, ...LEVELS.map((lv) => ({ label: t(`la.level.${lv}`), num: true })), { label: t('la.col.prevBad'), num: true }],
          rows: e.sources.map((s) =>
            s.found === 0
              ? [{ text: s.path, code: true }, { text: t('la.src.notFound'), tone: 'warning' }, { text: '' }, { text: '' }, { text: '' }]
              : [{ text: s.path, code: true }, num(s.crit, s.crit > 0 ? 'danger' : undefined), num(s.error), num(s.warn), num(s.prevBad)]
          )
        }
      )
    }
    const sigs = e.signatures.filter((s) => s.level !== 'info').slice(0, SIGNATURE_ROWS)
    blocks.push({ kind: 'heading', text: t('la.e.sigs') })
    if (sigs.length === 0) blocks.push({ kind: 'text', text: t('la.noErrors') })
    else {
      const tagOf = (isNew: boolean, files: string | undefined): string | undefined => [isNew ? t('la.new') : '', files ?? ''].filter(Boolean).join(' · ') || undefined
      blocks.push(
        {
          kind: 'table',
          cols: [{ label: t('la.x.level') }, { label: t('la.x.message') }, { label: t('la.e.times'), num: true }, { label: t('la.e.prevH'), num: true }, { label: t('la.e.lastH'), num: true }],
          rows: sigs.map((s) => [{ text: t(`la.level.${s.level}`), tone: LEVEL_TONE[s.level] }, { text: s.sig, code: true, tag: tagOf(s.prev === 0, filesOf(s.srcs)) }, num(s.count), num(s.prev), { text: logKeyLabel(s.last) }])
        },
        { kind: 'text', text: t('la.e.note') },
        {
          kind: 'examples',
          summary: t('la.x.examples'),
          items: sigs.slice(0, EXAMPLE_ROWS).map((s) => ({ title: `${t(`la.level.${s.level}`)} × ${fmt.n(s.count)}`, meta: t('la.e.span', { first: logKeyLabel(s.first), last: logKeyLabel(s.last) }), text: hide(s.example) }))
        }
      )
    }
    if (e.exceptions.length) {
      blocks.push(
        { kind: 'heading', text: t('la.e.exceptions') },
        {
          kind: 'table',
          cols: [{ label: 'Exception' }, { label: t('la.e.times'), num: true }, { label: t('la.e.prevH'), num: true }, { label: t('la.e.lastH'), num: true }],
          rows: e.exceptions.slice(0, TOP_ROWS).map((x) => [{ text: x.cls, code: true, tag: [x.prev === 0 ? t('la.new') : '', filesOf(x.srcs) ?? ''].filter(Boolean).join(' · ') || undefined }, num(x.count), num(x.prev), { text: x.last ? logKeyLabel(x.last) : '—' }])
        }
      )
    }
    if (e.clients.length) {
      blocks.push(
        { kind: 'heading', text: t('la.e.clients') },
        { kind: 'table', cols: [{ label: 'IP' }, { label: t('la.e.times'), num: true }], rows: e.clients.slice(0, TOP_ROWS).map((c) => [{ text: c.ip, code: true }, num(c.count)]) }
      )
    }
    sections.push({ title: t('la.errorLog'), blocks })
  }

  return {
    lang: input.lang,
    title: t('la.x.title', { host: input.hostLabel }),
    subtitle: win ? `${t(`la.range.${dto.range}`)} · ${logKeyLabel(win.from)} → ${logKeyLabel(win.now)}` : t(`la.range.${dto.range}`),
    sections: sections.map((s) => ({ ...s, blocks: s.blocks.map(hideCells) })),
    footer: t('la.x.footer', { version: input.appVersion })
  }
}

// --- Dọn chữ ----------------------------------------------------------------------------------

/** Ký tự điều khiển và ký tự đảo chiều chữ (dùng để giả mạo nội dung hiển thị) → bỏ. */
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f‎‏‪-‮⁦-⁩]/g

const clean = (s: string): string => s.replace(/\r\n?/g, '\n').replace(INVISIBLE, '')
const oneLine = (s: string): string => clean(s).replace(/\s*\n\s*/g, ' ').replace(/\t/g, ' ').trim()

/** Các ô đông nhất, xếp lại theo thời gian — phần thay cho biểu đồ ở bản Markdown. */
function busiest(keys: readonly string[], series: readonly Series[], n: number): number[] {
  const total = (i: number): number => series.reduce((s, se) => s + (se.values[i] ?? 0), 0)
  return keys
    .map((_, i) => i)
    .filter((i) => total(i) > 0)
    .sort((x, y) => total(y) - total(x))
    .slice(0, n)
    .sort((x, y) => x - y)
}

// --- Markdown ---------------------------------------------------------------------------------

/**
 * Chữ thường trong Markdown: chặn ký tự làm hỏng trình bày hoặc chèn được ảnh/liên kết/thẻ HTML.
 * `_` giữa từ (`pm.max_children`) không có tác dụng trong GFM nên để nguyên cho dễ đọc.
 */
export function mdText(s: string): string {
  return oneLine(s)
    .replace(/[\\`*[\]<|]/g, '\\$&')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/&(?=#?\w+;)/g, '&amp;')
    .replace(/^([#>+-]|\d+[.)])(?=\s)/, '\\$1')
}

/** Giá trị lấy từ log → code span, rào dài hơn mọi dãy backtick bên trong. `|` phải escape khi nằm trong bảng. */
export function mdCode(s: string, inTable = false): string {
  const text = oneLine(s)
  if (!text) return '—'
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
  const bar = '`'.repeat(longest + 1)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${bar}${pad}${inTable ? text.replace(/\|/g, '\\|') : text}${pad}${bar}`
}

function mdFence(text: string, lang = ''): string {
  const body = clean(text)
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((m) => m[0].length))
  const bar = '`'.repeat(Math.max(3, longest + 1))
  return `${bar}${lang}\n${body}\n${bar}`
}

function mdCell(c: Cell): string {
  const body = c.code ? mdCode(c.text, true) : mdText(c.text)
  return c.tag ? `${body} (${mdText(c.tag)})` : body
}

const FENCE = /^\s*(`{3,}|~{3,})/

/**
 * Nhúng câu trả lời AI vào báo cáo Markdown: hạ bậc tiêu đề để nằm dưới mục của nó, vô hiệu ảnh và
 * thẻ HTML (chữ trong đó có thể chép từ log), và đóng khối code còn bỏ dở để không nuốt phần sau.
 */
export function embedMarkdown(text: string, level: number): string {
  const lines = clean(text).split('\n')
  let fence: string | null = null
  let shift: number | null = null
  const out = lines.map((line) => {
    const f = FENCE.exec(line)
    if (f) {
      const bar = f[1]!
      if (fence === null) fence = bar
      else if (bar[0] === fence[0] && bar.length >= fence.length) fence = null
      return line
    }
    if (fence !== null) return line
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    if (h) {
      shift ??= level - h[1]!.length
      const depth = Math.min(6, Math.max(level, h[1]!.length + shift))
      return `${'#'.repeat(depth)} ${defuse(h[2]!)}`
    }
    return defuse(line)
  })
  if (fence !== null) out.push(fence)
  return out.join('\n').trim()
}

/** Ngoài code span: `![` thành chữ, `<thẻ` thành `&lt;thẻ`. */
function defuse(line: string): string {
  return line
    .split(/(`+[^`]*`+)/)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/!\[/g, '\\!\\[').replace(/<(?=[a-z/!?])/gi, '&lt;')))
    .join('')
}

const SEV_ICON: Record<LogSeverity, string> = { critical: '⛔', warning: '⚠️', info: 'ℹ️' }

export function logReportDocToMarkdown(doc: LogReportDoc): string {
  const out: string[] = [`# ${mdText(doc.title)}`, '']
  for (const s of doc.sections) {
    if (s.title) out.push(`## ${mdText(s.title)}`, '')
    for (const b of s.blocks) out.push(...mdBlock(b), '')
  }
  out.push('---', '', `_${mdText(doc.footer)}_`, '')
  return out.join('\n').replace(/\n{3,}/g, '\n\n')
}

function mdTable(cols: readonly Col[], rows: readonly (readonly string[])[]): string[] {
  return [`| ${cols.map((c) => mdText(c.label) || ' ').join(' | ')} |`, `|${cols.map((c) => (c.num ? '---:' : '---')).join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)]
}

function mdBlock(b: LogReportBlock): string[] {
  switch (b.kind) {
    case 'text':
      return [b.tone === 'warning' || b.tone === 'danger' ? `> ⚠️ ${mdText(b.text)}` : mdText(b.text)]
    case 'heading':
      return [`### ${mdText(b.text)}`]
    case 'facts':
      return mdTable(
        [{ label: '' }, { label: '' }],
        b.rows.map((r) => [`**${mdText(r.label)}**`, (Array.isArray(r.value) ? r.value : [r.value]).map(mdCell).join('<br>')])
      )
    case 'stats':
      return mdTable(
        [{ label: '' }, { label: '' }, { label: '' }],
        b.items.map((i) => [`**${mdText(i.label)}**`, mdText(i.value), i.sub ? mdText(i.sub) : ''])
      )
    case 'table':
      return mdTable(b.cols, b.rows.map((r) => r.map(mdCell)))
    case 'chart': {
      const top = busiest(b.keys, b.series, 5)
      if (top.length === 0) return [mdText(b.note)]
      return [
        `${mdText(b.busiest)} (${mdText(b.note)}):`,
        '',
        ...mdTable(
          [{ label: b.timeLabel }, { label: b.totalLabel, num: true }, ...b.series.map((s) => ({ label: s.label, num: true }))],
          top.map((i) => [logKeyLabel(b.keys[i]!), ...[b.series.reduce((s, se) => s + (se.values[i] ?? 0), 0), ...b.series.map((se) => se.values[i] ?? 0)].map(grouped)])
        )
      ]
    }
    case 'finding': {
      const out = [`### ${SEV_ICON[b.severity]} ${mdText(b.badge)}: ${mdText(b.title)}`, '', mdText(b.detail), '', `**${mdText(b.recLabel)}** ${mdText(b.rec)}`]
      for (const c of b.commands) out.push('', `${mdText(c.label)}:`, '', mdFence(c.command, 'bash'))
      return out
    }
    case 'examples':
      return [`**${mdText(b.summary)}**`, ...b.items.flatMap((x) => ['', `${mdText(x.title)} · ${mdText(x.meta)}`, '', mdFence(x.text)])]
    case 'markdown':
      return [embedMarkdown(b.text, 3)]
  }
}

// --- HTML -------------------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return clean(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const h = escapeHtml

function htmlCell(c: Cell): string {
  const body = c.code ? `<code>${h(c.text)}</code>` : h(c.text)
  const tone = c.tone ? `<span class="t-${c.tone}">${body}</span>` : body
  const tag = c.tag ? ` <span class="tag">${h(c.tag)}</span>` : ''
  const bar = c.share === undefined ? '' : `<span class="bar"><i style="width:${(Math.min(1, Math.max(0, c.share)) * 100).toFixed(1)}%"></i></span>`
  return `${tone}${tag}${bar}`
}

function niceMax(v: number): number {
  if (v <= 0) return 1
  const exp = 10 ** Math.floor(Math.log10(v))
  for (const step of [1, 2, 2.5, 5, 10]) if (v <= step * exp) return step * exp
  return 10 * exp
}

const CHART = { w: 960, h: 230, left: 52, right: 8, top: 10, bottom: 24 }
const r1 = (v: number): string => String(Math.round(v * 10) / 10)
/** Số đếm trong biểu đồ, cùng kiểu với `fmt.n`. Ghim en-US để báo cáo không đổi theo máy xuất. */
const grouped = (v: number): string => v.toLocaleString('en-US')

/** Cột chồng dạng SVG tĩnh. Không script: rê chuột hiện số nhờ `<title>` của từng ô thời gian. */
function htmlChart(b: Extract<LogReportBlock, { kind: 'chart' }>): string {
  const { keys, series } = b
  const n = Math.max(1, keys.length)
  const totals = keys.map((_, i) => series.reduce((s, se) => s + (se.values[i] ?? 0), 0))
  const max = niceMax(Math.max(1, ...totals))
  const plotW = CHART.w - CHART.left - CHART.right
  const plotH = CHART.h - CHART.top - CHART.bottom
  const slot = plotW / n
  const gap = slot >= 6 ? 2 : slot >= 3 ? 1 : 0
  const y = (v: number): number => CHART.top + plotH - (v / max) * plotH
  const axis = (v: number): string => (v >= 10_000 ? `${Math.round(v / 1000)}k` : v >= 1000 ? `${(v / 1000).toFixed(1)}k` : String(Math.round(v * 10) / 10))
  const sameDay = keys.length > 0 && keys[0]!.slice(0, 8) === keys[keys.length - 1]!.slice(0, 8)
  const grid = [0, max / 2, max].map((v) => `<line x1="${CHART.left}" x2="${CHART.w - CHART.right}" y1="${r1(y(v))}" y2="${r1(y(v))}" class="grid"/><text x="${CHART.left - 8}" y="${r1(y(v) + 4)}" text-anchor="end">${axis(v)}</text>`)
  const cols = keys.map((k, i) => {
    const x = CHART.left + i * slot
    let acc = 0
    const rects = series.map((se) => {
      const v = se.values[i] ?? 0
      if (v <= 0) return ''
      const y0 = y(acc)
      acc += v
      const y1 = y(acc)
      return `<rect x="${r1(x + gap / 2)}" y="${r1(y1)}" width="${r1(Math.max(1, slot - gap))}" height="${r1(Math.max(0.5, y0 - y1))}" fill="${se.color}"/>`
    })
    const tip = `${logKeyLabel(k)} — ${series.map((se) => `${se.label}: ${grouped(se.values[i] ?? 0)}`).join(' · ')}`
    return `<g><title>${h(tip)}</title><rect x="${r1(x)}" y="${CHART.top}" width="${r1(slot)}" height="${plotH}" class="hit"/>${rects.join('')}</g>`
  })
  const ticks = [...new Set(n <= 1 ? [0] : [0, 0.25, 0.5, 0.75, 1].map((p) => Math.round((n - 1) * p)))].filter((i) => keys[i])
  const labels = ticks.map((i) => `<text x="${r1(Math.min(Math.max(CHART.left + i * slot + slot / 2, CHART.left + 30), CHART.w - CHART.right - 34))}" y="${CHART.h - 6}" text-anchor="middle">${h(logKeyLabel(keys[i]!, !sameDay))}</text>`)
  const legend = series.map((se) => `<span><i style="background:${se.color}"></i>${h(se.label)} <b>${grouped(se.values.reduce((s, v) => s + v, 0))}</b></span>`).join('')
  const rows = keys
    .map((k, i) => (totals[i]! > 0 ? `<tr><td>${h(logKeyLabel(k))}</td><td class="num">${grouped(totals[i]!)}</td>${series.map((se) => `<td class="num">${grouped(se.values[i] ?? 0)}</td>`).join('')}</tr>` : ''))
    .join('')
  return (
    `<figure><svg viewBox="0 0 ${CHART.w} ${CHART.h}" role="img" aria-label="${h(b.note)}">${grid.join('')}${cols.join('')}${labels.join('')}</svg>` +
    `<figcaption>${legend}<span class="muted">${h(b.note)}</span></figcaption></figure>` +
    `<details><summary>${h(b.dataLabel)}</summary><div class="scroll"><table><thead><tr><th>${h(b.timeLabel)}</th><th class="num">${h(b.totalLabel)}</th>${series.map((s) => `<th class="num">${h(s.label)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div></details>`
  )
}

function htmlBlock(b: LogReportBlock): string {
  switch (b.kind) {
    case 'text':
      return b.tone ? `<p class="note ${b.tone}">${h(b.text)}</p>` : `<p class="muted">${h(b.text)}</p>`
    case 'heading':
      return `<h3>${h(b.text)}</h3>`
    case 'facts':
      return `<dl>${b.rows.map((r) => `<dt>${h(r.label)}</dt><dd>${(Array.isArray(r.value) ? r.value : [r.value]).map((c) => `<div>${htmlCell(c)}</div>`).join('')}</dd>`).join('')}</dl>`
    case 'stats':
      return `<div class="stats">${b.items.map((i) => `<div class="stat${i.tone ? ` ${i.tone}` : ''}"><span>${h(i.label)}</span><strong>${h(i.value)}</strong>${i.sub ? `<small>${h(i.sub)}</small>` : ''}</div>`).join('')}</div>`
    case 'table':
      return `<div class="scroll"><table><thead><tr>${b.cols.map((c) => `<th${c.num ? ' class="num"' : ''}>${h(c.label)}</th>`).join('')}</tr></thead><tbody>${b.rows
        .map((r) => `<tr>${r.map((c, i) => `<td${b.cols[i]?.num ? ' class="num"' : ''}>${htmlCell(c)}</td>`).join('')}</tr>`)
        .join('')}</tbody></table></div>`
    case 'chart':
      return htmlChart(b)
    case 'finding':
      return (
        `<article class="finding ${b.severity}"><h3><span class="badge">${SEV_ICON[b.severity]} ${h(b.badge)}</span> ${h(b.title)}</h3><p>${h(b.detail)}</p>` +
        `<p><b>${h(b.recLabel)}</b> ${h(b.rec)}</p>${b.commands.map((c) => `<div class="cmd"><span>${h(c.label)}</span><pre>${h(c.command)}</pre></div>`).join('')}</article>`
      )
    case 'examples':
      return `<details><summary>${h(b.summary)}</summary>${b.items.map((x) => `<p class="muted"><b>${h(x.title)}</b> · ${h(x.meta)}</p><pre>${h(x.text)}</pre>`).join('')}</details>`
    case 'markdown':
      return `<div class="md">${markdownToHtml(b.text, 4)}</div>`
  }
}

/** Trong dòng: **đậm**, *nghiêng*, `code`, liên kết http(s). Chữ nào cũng escape trước khi ghép. */
const INLINE = /(`+)([^`]+)\1|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*/g

function inlineHtml(text: string): string {
  let out = ''
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    out += h(text.slice(last, m.index))
    if (m[2] !== undefined) out += `<code>${h(m[2])}</code>`
    else if (m[4] !== undefined) out += `<a href="${h(m[4])}" rel="noopener noreferrer">${h(m[3]!)}</a>`
    else if (m[5] !== undefined) out += `<strong>${inlineHtml(m[5])}</strong>`
    else out += `<em>${h(m[6]!)}</em>`
    last = m.index + m[0].length
  }
  return out + h(text.slice(last))
}

const BULLET = /^\s*[-*+]\s+/
const ORDERED = /^\s*(\d+)[.)]\s+/
const HEADING = /^(#{1,6})\s+(.*)$/
const TABLE_ROW = /^\s*\|/

/**
 * Câu trả lời AI → HTML, cùng phần Markdown mà app hiện (tiêu đề, danh sách, bảng, khối code, đậm,
 * nghiêng, liên kết). Cú pháp lạ, ảnh và thẻ HTML ra nguyên dạng chữ.
 */
export function markdownToHtml(source: string, level: number): string {
  const lines = clean(source).split('\n')
  const out: string[] = []
  let shift: number | null = null
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const fence = FENCE.exec(line)
    if (fence) {
      const code: string[] = []
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!); i++) code.push(lines[i]!)
      i++
      out.push(`<pre>${h(code.join('\n'))}</pre>`)
      continue
    }
    const head = HEADING.exec(line)
    if (head) {
      shift ??= level - head[1]!.length
      const depth = Math.min(6, Math.max(level, head[1]!.length + shift))
      out.push(`<h${depth}>${inlineHtml(head[2]!)}</h${depth}>`)
      i++
      continue
    }
    if (TABLE_ROW.test(line)) {
      const rows: string[] = []
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) rows.push(lines[i++]!.trim())
      const table = parseMarkdownTable(rows)
      if (!table) out.push(`<pre>${h(rows.join('\n'))}</pre>`)
      else {
        const row = (cells: readonly string[], tag: string): string => `<tr>${cells.map((c, k) => `<${tag}${table.align[k] === 'right' ? ' class="num"' : ''}>${inlineHtml(c)}</${tag}>`).join('')}</tr>`
        out.push(`<div class="scroll"><table><thead>${row(table.header, 'th')}</thead><tbody>${table.rows.map((r) => row(r, 'td')).join('')}</tbody></table></div>`)
      }
      continue
    }
    const ordered = ORDERED.exec(line)
    if (ordered || BULLET.test(line)) {
      const re = ordered ? ORDERED : BULLET
      const items: string[] = []
      while (i < lines.length && re.test(lines[i]!)) items.push(`<li>${inlineHtml(lines[i++]!.replace(re, ''))}</li>`)
      // Số bắt đầu giữ nguyên: AI hay chèn khối lệnh giữa các bước, danh sách bị cắt ra làm nhiều đoạn
      out.push(ordered ? `<ol start="${Number(ordered[1])}">${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`)
      continue
    }
    if (line.trim() === '') {
      i++
      continue
    }
    const para: string[] = []
    while (i < lines.length && lines[i]!.trim() !== '' && !FENCE.test(lines[i]!) && !HEADING.test(lines[i]!) && !BULLET.test(lines[i]!) && !ORDERED.test(lines[i]!) && !TABLE_ROW.test(lines[i]!)) para.push(lines[i++]!.trim())
    out.push(`<p>${inlineHtml(para.join(' '))}</p>`)
  }
  return out.join('\n')
}

const CSS = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f4f5f8;color:#1d2330;font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans","Noto Sans JP",sans-serif}
main{max-width:1080px;margin:0 auto;padding:32px 20px 48px}
header{margin-bottom:20px}
h1{margin:0;font-size:25px;line-height:1.3}
header p{margin:4px 0 0;color:#5b6475}
section{margin:0 0 18px;padding:20px 22px;background:#fff;border:1px solid #dfe3eb;border-radius:12px}
h2{margin:0 0 14px;font-size:19px}
h3{margin:22px 0 8px;font-size:15.5px}
h2+h3,section>h3:first-child{margin-top:0}
h4,h5,h6{margin:16px 0 6px;font-size:15px}
p{margin:8px 0}
.muted,small{color:#5b6475}
p.muted{font-size:13.5px}
code,pre{font-family:ui-monospace,"Cascadia Mono",Consolas,Menlo,monospace;font-size:12.8px}
code{overflow-wrap:anywhere}
pre{margin:6px 0;padding:10px 12px;background:#f4f5f8;border:1px solid #e3e6ee;border-radius:8px;white-space:pre-wrap;overflow-wrap:anywhere}
dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:6px 18px;margin:0}
dt{color:#5b6475}
dd{margin:0;min-width:0}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
.stat{display:flex;flex-direction:column;padding:12px 14px;border:1px solid #dfe3eb;border-left:4px solid #c6ccd9;border-radius:10px}
.stat span{font-size:12.5px;color:#5b6475}
.stat strong{font-size:21px;line-height:1.35}
.stat small{font-size:12.5px}
.stat.danger{border-left-color:#c9302c}.stat.warning{border-left-color:#eda100}.stat.ok{border-left-color:#0aac23}.stat.info{border-left-color:#3b6fd4}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th,td{padding:6px 10px;text-align:left;vertical-align:top;border-bottom:1px solid #e7eaf1}
th{font-size:12.5px;font-weight:600;color:#5b6475;white-space:nowrap}
tr:last-child td{border-bottom:0}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.bar{display:block;height:4px;margin-top:3px;min-width:64px;background:#e7eaf1;border-radius:2px;overflow:hidden}
.bar i{display:block;height:100%;background:#3b6fd4}
.tag{display:inline-block;padding:0 6px;border-radius:5px;background:#e9edf6;color:#44506a;font-size:11.5px}
.t-danger{color:#b3261e;font-weight:600}.t-warning{color:#8a5a00;font-weight:600}
.note{padding:9px 12px;border-radius:8px;background:#fff6e0;border:1px solid #f0d48a}
.finding{margin:0 0 12px;padding:13px 16px;border:1px solid #dfe3eb;border-left:4px solid #3b6fd4;border-radius:10px}
.finding.critical{border-left-color:#c9302c}.finding.warning{border-left-color:#eda100}
.finding h3{margin:0}
.badge{display:inline-block;margin-right:4px;padding:1px 8px;border-radius:999px;background:#e9edf6;font-size:12.5px}
.critical .badge{background:#fbe4e2;color:#8f1d16}.warning .badge{background:#fff0c9;color:#6f4800}
.cmd{margin-top:8px}.cmd span{font-size:12.5px;color:#5b6475}
figure{margin:0}
svg{display:block;width:100%;height:auto}
svg text{font-size:11px;fill:#5b6475}
.grid{stroke:#dfe3eb}
.hit{fill:transparent}
g:hover>.hit{fill:#1d233010}
figcaption{display:flex;flex-wrap:wrap;gap:4px 18px;margin-top:6px;font-size:13px}
figcaption i{display:inline-block;width:10px;height:10px;margin-right:6px;border-radius:2px}
details{margin:10px 0}
summary{cursor:pointer;color:#2f5cb8;font-size:13.5px}
footer{color:#5b6475;font-size:13px}
@media (max-width:640px){dl{grid-template-columns:minmax(0,1fr);gap:0}dd{margin-bottom:8px}section{padding:16px 14px}}
@media print{body{background:#fff;font-size:12px}main{max-width:none;padding:0}section{border:0;padding:0 0 12px}.finding,.stat,figure,tr{break-inside:avoid}}
`

/** Một file HTML tự đủ: CSS nằm trong file, không script, CSP chặn mọi thứ tải từ ngoài. */
export function logReportDocToHtml(doc: LogReportDoc): string {
  const body = doc.sections.map((s) => `<section>${s.title ? `<h2>${h(s.title)}</h2>` : ''}${s.blocks.map(htmlBlock).join('\n')}</section>`).join('\n')
  return `<!DOCTYPE html>
<html lang="${h(doc.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>${h(doc.title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
<header><h1>${h(doc.title)}</h1><p>${h(doc.subtitle)}</p></header>
${body}
<footer><p>${h(doc.footer)}</p></footer>
</main>
</body>
</html>
`
}

/** `log-report_app-01_2026-12-17_10-05.html` — theo giờ máy này, nhãn host bỏ ký tự Windows cấm. */
export function logReportFileName(hostLabel: string, finishedAt: number, format: LogReportFormat): string {
  const d = new Date(finishedAt)
  const p = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`
  return `log-report_${setupReportFolderName(hostLabel).replace(/\s+/g, '-')}_${stamp}.${format}`
}

export function buildLogReportFile(input: LogReportExportInput, format: LogReportFormat): LogReportFile {
  const doc = buildLogReportDoc(input)
  return {
    format,
    name: logReportFileName(input.hostLabel, input.dto.finishedAt, format),
    content: format === 'html' ? logReportDocToHtml(doc) : logReportDocToMarkdown(doc)
  }
}
