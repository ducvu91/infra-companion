/**
 * Xuất một báo cáo Phân tích log ra file `.md` hoặc `.html` để gửi người khác hay lưu hồ sơ.
 *
 * Hai bước: `buildLogReportDoc` chọn nội dung (cùng số, cùng câu chữ với trang trong app — hàm dịch
 * và hàm định dạng số do renderer đưa vào), rồi `logReportDocToMarkdown` / `logReportDocToHtml`
 * (`logReportHtml.ts`) vẽ ra từng định dạng. Hàm thuần, test ở
 * `packages/core/src/logReport/logReportExport.test.ts`.
 *
 * ⚠️ Nội dung đến từ LOG của server: ai gửi request cũng viết được đường dẫn và User-Agent vào đó, và
 * câu trả lời AI có thể chép lại. Nên mọi chữ đều coi là không tin cậy: HTML escape hết, CSP chặn
 * mọi tải ngoài và chỉ cho chạy đúng một script cố định của báo cáo; Markdown để giá trị trong khối
 * code và vô hiệu ảnh/thẻ HTML — mở file ở đâu cũng không gọi ra ngoài.
 */
import { splitLogAiAnswer } from './logAi'
import { logSourceLabel, overallSeverity, type LogFinding, type LogSeverity } from './logFindings'
import { cleanReportText, groupedNumber, logReportDocToHtml, MD_FENCE, splitFixSteps } from './logReportHtml'
import { isTomcatLog, logKeyLabel, type ErrorLevel, type LogReportDto } from './logReport'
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

export type LogReportTone = 'danger' | 'warning' | 'ok' | 'info'

/** Chênh lệch so với kỳ trước. `up`/`down` là xấu đi/tốt lên; `flat` là không chê khen (lưu lượng…). */
export interface LogReportDelta {
  text: string
  kind: 'up' | 'down' | 'flat' | 'new'
}

/** Trường ghi "HTML" là phần bản `.html` vẽ thêm; bản Markdown bỏ qua. */
export interface LogReportCell {
  text: string
  /** Giá trị lấy từ log (đường dẫn, IP, lệnh…) → in dạng code. */
  code?: boolean
  /** Nhãn phụ đứng sau (tên file nguồn…). */
  tag?: string
  /** "mới" — Markdown ghi cạnh `tag`; HTML đã có nhãn ở ô chênh lệch nên không lặp lại. */
  mark?: string
  tone?: LogReportTone
  /** HTML: mức lỗi → nhãn có chấm màu, đồng thời là khoá lọc của hàng. */
  level?: ErrorLevel
  strong?: boolean
  muted?: boolean
  /** HTML, 0–1: thanh tỉ lệ dưới số. Tỉ lệ THẲNG: thanh dài gấp đôi là số gấp đôi. */
  share?: number
  barLevel?: ErrorLevel
  /** HTML, 0–1: cả ô là một thanh. */
  gauge?: number
  delta?: LogReportDelta
}

interface Col {
  label: string
  num?: boolean
  /** Cột chỉ để nhìn (số thứ tự, thanh tỉ lệ): Markdown bỏ cả cột. */
  htmlOnly?: boolean
}

interface Series {
  label: string
  tone: 'ok' | 'warn' | 'err' | 'crit'
  values: number[]
}

interface Stat {
  label: string
  value: string
  sub?: string
  /** HTML: thay cho `sub` khi chênh lệch đã có nhãn riêng. */
  foot?: string
  delta?: LogReportDelta
  tone?: LogReportTone
  /** Số của access log — HTML xếp thành nhóm riêng. */
  access?: boolean
}

export type LogReportBlock =
  | { kind: 'text'; text: string; tone?: LogReportTone }
  | { kind: 'facts'; rows: { label: string; value: LogReportCell | LogReportCell[]; host?: boolean }[] }
  /** `accessEmpty`: access log không có request nào → HTML thu nhóm đó thành một dải mờ kèm câu này. */
  | { kind: 'stats'; items: Stat[]; accessLabel: string; accessEmpty?: string }
  | { kind: 'heading'; text: string }
  /** `filter`: HTML có nút lọc theo mức + ô tìm; giá trị là tên từng mức. */
  | { kind: 'table'; cols: Col[]; rows: LogReportCell[][]; filter?: Record<(typeof LEVELS)[number], string> }
  /** HTML đặt cạnh nhau, Markdown xếp nối tiếp. `wide` = cột nào cần rộng hơn. */
  | { kind: 'columns'; columns: LogReportBlock[][]; wide: 'left' | 'right' | 'even' }
  | { kind: 'chart'; keys: string[]; series: Series[]; note: string; busiest: string; timeLabel: string; totalLabel: string; dataLabel: string }
  | {
      kind: 'finding'
      severity: LogSeverity
      badge: string
      title: string
      detail: string
      /** HTML: `detail` tách làm hai — câu số liệu và dòng log mẫu — khi câu kết thúc bằng dòng log. */
      lead?: string
      quote?: string
      recLabel: string
      rec: string
      commands: { label: string; command: string }[]
    }
  | { kind: 'examples'; summary: string; items: { title: string; meta: string; text: string }[] }
  | { kind: 'ai'; note: string; analysis: string; fix: string | null; fixTitle: string; /** HTML: thêm số bước. */ fixHeading: string }

export interface LogReportSection {
  id: 'general' | 'summary' | 'findings' | 'ai' | 'errors' | 'access' | 'security'
  title: string | null
  /** HTML: tên ngắn trên thanh điều hướng (mặc định lấy `title`), số đi kèm, và câu phụ cạnh tiêu đề. */
  nav?: string
  count?: number
  sub?: string
  blocks: LogReportBlock[]
}

export interface LogReportDoc {
  lang: string
  title: string
  host: string
  eyebrow: string
  status: { severity: LogSeverity | 'ok'; label: string; detail: string } | null
  sections: LogReportSection[]
  footer: string
  /** Chữ trên nút và nhãn của bản HTML. */
  ui: Record<(typeof UI_TEXTS)[number], string>
}

const UI_TEXTS = ['dark', 'light', 'print', 'copy', 'copied', 'more', 'less', 'all', 'search', 'noMatch', 'hover', 'command', 'diagnosis', 'stepCheck', 'stepChange'] as const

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
  const cell = (c: LogReportCell): LogReportCell => (c.code ? { ...c, text: hide(c.text) } : c)
  if (b.kind === 'table') return { ...b, rows: b.rows.map((r) => r.map(cell)) }
  if (b.kind === 'columns') return { ...b, columns: b.columns.map((col) => col.map(hideCells)) }
  if (b.kind === 'facts') return { ...b, rows: b.rows.map((r) => ({ ...r, value: Array.isArray(r.value) ? r.value.map(cell) : cell(r.value) })) }
  return b
}

export function buildLogReportDoc(input: LogReportExportInput): LogReportDoc {
  const { dto, findings, t, fmt } = input
  const a = dto.access?.ok ? dto.access.report : null
  const e = dto.error?.ok ? dto.error.report : null
  const win = a?.window ?? e?.window ?? null
  const sections: LogReportSection[] = []

  // ── Thông tin chung
  const facts: Extract<LogReportBlock, { kind: 'facts' }>['rows'] = [{ label: t('la.host'), value: { text: input.hostLabel }, host: true }]
  if (win) {
    facts.push({ label: t('la.x.window'), value: { text: t('la.window', { range: t(`la.range.${dto.range}`), from: logKeyLabel(win.from), to: logKeyLabel(win.now) }) } })
    facts.push({ label: t('la.x.compare'), value: { text: `${logKeyLabel(win.prevFrom)} → ${logKeyLabel(win.from)}` } })
  } else {
    facts.push({ label: t('la.x.window'), value: { text: t(`la.range.${dto.range}`) } })
  }
  facts.push({ label: t('la.x.ranAt'), value: { text: fmt.time(dto.finishedAt) } })
  const sourceCells = (paths: readonly string[], sources: readonly { path: string; found: number }[] | undefined): LogReportCell[] =>
    paths.map((path, i) => ({ text: path, code: true, tag: sources?.[i] && sources[i].found === 0 ? t('la.src.notFound') : isTomcatLog(path) ? 'Tomcat' : undefined }))
  if (dto.errorPaths.length) facts.push({ label: t('la.errorLog'), value: sourceCells(dto.errorPaths, e?.sources) })
  if (dto.accessPaths.length) facts.push({ label: t('la.accessLog'), value: sourceCells(dto.accessPaths, a?.sources) })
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
  sections.push({ id: 'general', title: null, blocks: general })

  // ── Tóm tắt
  const overall = overallSeverity(findings)
  const count = (s: LogSeverity): number => findings.filter((f) => f.severity === s).length
  const severities = t('la.k.overallSub', { c: count('critical'), w: count('warning'), i: count('info') })
  const stats: Stat[] = [
    {
      label: t('la.k.overall'),
      value: t(`la.sev.${overall}`),
      sub: findings.length ? severities : t('la.k.overallNone'),
      tone: overall === 'critical' ? 'danger' : overall
    }
  ]
  /** `bad`: tăng là xấu (số lỗi). Lưu lượng tăng hay giảm thì không tự nói lên điều gì. */
  const deltaOf = (now: number, before: number, bad: boolean): LogReportDelta | undefined => {
    if (before <= 0) return undefined
    if (now === before) return { text: '0%', kind: 'flat' }
    return { text: `${now > before ? '↑' : '↓'} ${fmt.delta(now, before)}`, kind: !bad ? 'flat' : now > before ? 'up' : 'down' }
  }
  const deltaOrNew = (now: number, before: number): LogReportDelta | undefined => (before <= 0 ? { text: t('la.new'), kind: 'new' } : deltaOf(now, before, true))
  if (e) {
    for (const lv of LEVELS) {
      const n = e.byLevel[lv]
      stats.push({
        label: `${t('la.errorLog')} · ${t(`la.level.${lv}`)}`,
        value: fmt.n(n),
        sub: t('la.k.prevN', { n: fmt.n(e.prevByLevel[lv]) }),
        delta: deltaOf(n, e.prevByLevel[lv], true),
        tone: n > 0 && lv === 'crit' ? 'danger' : undefined
      })
    }
  }
  if (a) {
    const perSec = (n: number, sec: number): string => t('la.k.rateV', { v: fmt.n(Math.round((n / Math.max(1, sec)) * 10) / 10) })
    const compared = (label: string, now: number, before: number, show: (v: number) => string): Stat => ({
      label,
      value: show(now),
      sub: t('la.k.vsPrev', { d: fmt.delta(now, before) }),
      foot: t('la.k.prevN', { n: show(before) }),
      delta: deltaOf(now, before, false),
      access: true
    })
    stats.push(
      compared(t('la.k.requests'), a.total, a.prev.total, fmt.n),
      compared(t('la.k.ips'), a.uniqueIps, a.prev.uniqueIps, fmt.n),
      {
        label: t('la.k.errors'),
        value: fmt.pct(a.c4 + a.c5, a.total),
        sub: t('la.k.errorsSub', { c4: fmt.pct(a.c4, a.total), c5: fmt.pct(a.c5, a.total) }),
        tone: a.total > 0 && a.c5 / a.total >= 0.05 ? 'danger' : a.total > 0 && a.c5 / a.total >= 0.01 ? 'warning' : undefined,
        access: true
      },
      {
        label: t('la.k.rate'),
        value: perSec(a.total, a.buckets.length * a.window.stepMin * 60),
        sub: a.peakMinute ? `${t('la.k.rateSub', { v: fmt.n(Math.round((a.peakMinute.count / 60) * 10) / 10) })} · ${logKeyLabel(a.peakMinute.key)}` : undefined,
        access: true
      },
      compared(t('la.k.bytes'), a.bytes, a.prev.bytes, fmt.bytes)
    )
  }
  if (a || e) {
    sections.push({
      id: 'summary',
      title: t('la.x.summary'),
      sub: win ? `${t('la.x.compare')}: ${logKeyLabel(win.prevFrom)} → ${logKeyLabel(win.from)}` : undefined,
      blocks: [{ kind: 'stats', items: stats, accessLabel: t('la.accessLog'), accessEmpty: a && a.total === 0 ? t('la.x.noRequests') : undefined }]
    })
  }

  // ── Bất thường
  if (a || e) {
    const params = (f: LogFinding): Record<string, string> =>
      Object.fromEntries(Object.entries(f.params).map(([k, v]) => [k, typeof v === 'number' ? fmt.n(v) : hide(v)]))
    /** "11 lần, gần nhất …: <dòng log>" → câu số liệu + dòng log. Câu nào không kết thúc bằng dòng log thì để nguyên. */
    const split = (f: LogFinding): { lead?: string; quote?: string } => {
      const p = params(f)
      if (!p.sig) return {}
      const text = t(`la.f.${f.kind}.d`, { ...p, sig: '\u0001' })
      return text.endsWith('\u0001') ? { lead: text.slice(0, -1).replace(/\s*[:：、,]\s*$/, ''), quote: p.sig } : {}
    }
    sections.push({
      id: 'findings',
      title: `${t('la.c.findings')} (${findings.length})`,
      nav: t('la.tab.findings'),
      count: findings.length,
      sub: findings.length ? severities : undefined,
      blocks: findings.length
        ? findings.map((f): LogReportBlock => ({
            kind: 'finding',
            ...split(f),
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
    const fixTitle = t('la.ai.fixTitle')
    const steps = splitFixSteps(parts.fix ?? '').filter((p) => p.kind === 'step').length
    sections.push({
      id: 'ai',
      title: t('la.c.ai'),
      nav: t('la.x.navAi'),
      sub: t('la.x.aiNote'),
      blocks: [{ kind: 'ai', note: t('la.x.aiNote'), analysis: parts.analysis, fix: parts.fix, fixTitle, fixHeading: steps ? `${fixTitle} (${t('la.x.steps', { n: steps })})` : fixTitle }]
    })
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

  /** Cột số thứ tự và cột thanh — chỉ bản HTML — quanh một bảng "đứng đầu theo số lần". */
  const ranked = (label: string, rows: readonly { key: string; n: number }[], countLabel: string): Extract<LogReportBlock, { kind: 'table' }> => {
    const top = Math.max(1, ...rows.map((r) => r.n))
    return {
      kind: 'table',
      cols: [{ label: '#', num: true, htmlOnly: true }, { label }, { label: t('la.x.vsTop'), htmlOnly: true }, { label: countLabel, num: true }],
      rows: rows.map((r, i) => [{ text: String(i + 1), muted: true }, { text: r.key, code: true }, { text: '', gauge: r.n / top }, { text: fmt.n(r.n), strong: true }])
    }
  }

  // ── Access log
  const accessSections: LogReportSection[] = []
  if (a) {
    const multi = a.sources.length > 1
    const fileOf = (src: number): string | undefined => (multi ? logSourceLabel(dto.accessPaths[src] ?? '') : undefined)
    const num = (n: number, tone?: LogReportTone): LogReportCell => ({ text: fmt.n(n), tone })
    const empty = a.total === 0
    const blocks: LogReportBlock[] = empty
      ? [{ kind: 'text', tone: 'warning', text: t('la.x.noAccess') }]
      : [
          { kind: 'heading', text: t('la.c.traffic') },
          chart(
            a.buckets.map((b) => b.key),
            [
              { label: t('la.chart.ok'), tone: 'ok', values: a.buckets.map((b) => Math.max(0, b.total - b.c4 - b.c5)) },
              { label: '4xx', tone: 'warn', values: a.buckets.map((b) => b.c4) },
              { label: '5xx', tone: 'err', values: a.buckets.map((b) => b.c5) }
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
    const shareOf = (n: number, whole: number): LogReportCell => ({ text: fmt.pct(n, whole, 1), share: whole > 0 ? n / whole : 0 })
    const status: LogReportBlock[] = [
      { kind: 'heading', text: t('la.c.status') },
      {
        kind: 'table',
        cols: [{ label: t('la.x.code') }, { label: t('la.col.count'), num: true }, { label: '%', num: true }],
        rows: a.statusCodes.slice(0, TOP_ROWS).map((c) => [{ text: c.code, tone: c.code.startsWith('5') ? 'danger' : c.code.startsWith('4') ? 'warning' : undefined }, num(c.count), shareOf(c.count, a.total)])
      }
    ]
    const ips: LogReportBlock[] = [
      { kind: 'heading', text: t('la.c.topIps') },
      {
        kind: 'table',
        cols: [{ label: 'IP' }, { label: t('la.col.count'), num: true }, { label: '%', num: true }, { label: '4xx', num: true }, { label: '5xx', num: true }],
        rows: a.topIps.slice(0, TOP_ROWS).map((p) => [{ text: p.ip, code: true }, num(p.count), shareOf(p.count, a.total), num(p.c4), num(p.c5, p.c5 > 0 ? 'danger' : undefined)])
      }
    ]
    if (!empty) blocks.push(
      { kind: 'columns', columns: [status, ips], wide: 'right' },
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
    accessSections.push({ id: 'access', title: t('la.accessLog'), sub: `${t('la.k.requests')}: ${fmt.n(a.total)}`, blocks })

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
    const sensitiveIps: LogReportBlock[] = a.sensitiveIps.length
      ? [{ kind: 'heading', text: t('la.s.ips') }, ranked('IP', a.sensitiveIps.slice(0, TOP_ROWS).map((r) => ({ key: r.ip, n: r.count })), t('la.col.count'))]
      : []
    const loginIps: LogReportBlock[] = a.loginIps.length
      ? [
          { kind: 'heading', text: t('la.s.loginIps') },
          {
            kind: 'table',
            cols: [{ label: 'IP' }, { label: 'POST', num: true }, { label: '401/403/429', num: true }],
            rows: a.loginIps.slice(0, TOP_ROWS).map((r) => [{ text: r.ip, code: true }, num(r.count), num(r.fail, r.fail >= 20 ? 'warning' : undefined)])
          }
        ]
      : []
    if (sensitiveIps.length && loginIps.length) sec.push({ kind: 'columns', columns: [sensitiveIps, loginIps], wide: 'even' })
    else sec.push(...sensitiveIps, ...loginIps)
    if (sec.length) accessSections.push({ id: 'security', title: t('la.tab.security'), blocks: sec })
  }

  // ── Error log
  if (e) {
    const multi = e.sources.length > 1
    const filesOf = (srcs: readonly number[]): string | undefined => (multi ? srcs.map((i) => logSourceLabel(dto.errorPaths[i] ?? '')).join(', ') : undefined)
    const num = (n: number, tone?: LogReportTone): LogReportCell => ({ text: fmt.n(n), tone })
    const blocks: LogReportBlock[] = []
    if (e.buckets.some((b) => b.warn + b.error + b.crit > 0)) {
      blocks.push(
        { kind: 'heading', text: t('la.e.chart') },
        chart(
          e.buckets.map((b) => b.key),
          [
            { label: t('la.level.warn'), tone: 'warn', values: e.buckets.map((b) => b.warn) },
            { label: t('la.level.error'), tone: 'err', values: e.buckets.map((b) => b.error) },
            { label: t('la.level.crit'), tone: 'crit', values: e.buckets.map((b) => b.crit) }
          ],
          e.window.stepMin
        )
      )
    }
    const files: LogReportBlock[] = []
    if (multi) {
      files.push(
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
    const clients: LogReportBlock[] = e.clients.length
      ? [{ kind: 'heading', text: t('la.e.clients') }, ranked('IP', e.clients.slice(0, TOP_ROWS).map((c) => ({ key: c.ip, n: c.count })), t('la.e.times'))]
      : []
    if (files.length && clients.length) blocks.push({ kind: 'columns', columns: [files, clients], wide: 'left' })
    else blocks.push(...files, ...clients)
    const sigs = e.signatures.filter((s) => s.level !== 'info').slice(0, SIGNATURE_ROWS)
    blocks.push({ kind: 'heading', text: t('la.e.sigs') })
    if (sigs.length === 0) blocks.push({ kind: 'text', text: t('la.noErrors') })
    else {
      const top = Math.max(1, ...sigs.map((s) => s.count))
      blocks.push(
        {
          kind: 'table',
          filter: { crit: t('la.level.crit'), error: t('la.level.error'), warn: t('la.level.warn') },
          cols: [{ label: t('la.x.level') }, { label: t('la.x.message') }, { label: t('la.e.times'), num: true }, { label: t('la.e.prevH'), num: true }, { label: t('la.e.lastH'), num: true }],
          rows: sigs.map((s) => [
            { text: t(`la.level.${s.level}`), level: s.level },
            { text: s.sig, code: true, tag: filesOf(s.srcs), mark: s.prev === 0 ? t('la.new') : undefined },
            { text: fmt.n(s.count), strong: true, share: s.count / top, barLevel: s.level },
            { text: fmt.n(s.prev), muted: true, delta: deltaOrNew(s.count, s.prev) },
            { text: logKeyLabel(s.last), muted: true }
          ])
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
          rows: e.exceptions.slice(0, TOP_ROWS).map((x) => [
            { text: x.cls, code: true, tag: filesOf(x.srcs), mark: x.prev === 0 ? t('la.new') : undefined },
            num(x.count),
            { text: fmt.n(x.prev), muted: true, delta: deltaOrNew(x.count, x.prev) },
            { text: x.last ? logKeyLabel(x.last) : '—', muted: true }
          ])
        }
      )
    }
    sections.push({ id: 'errors', title: t('la.errorLog'), sub: LEVELS.map((lv) => `${t(`la.level.${lv}`)}: ${fmt.n(e.byLevel[lv])}`).join(' · '), blocks })
  }
  // Lỗi phía server trước, lưu lượng sau: người mở báo cáo đang tìm cái gì hỏng
  sections.push(...accessSections)

  return {
    lang: input.lang,
    title: t('la.x.title', { host: input.hostLabel }),
    host: input.hostLabel,
    eyebrow: t('la.x.eyebrow', { version: input.appVersion }),
    status: a || e ? { severity: overall, label: t(`la.sev.${overall}`), detail: findings.length ? severities : t('la.k.overallNone') } : null,
    sections: sections.map((s) => ({ ...s, blocks: s.blocks.map(hideCells) })),
    footer: t('la.x.footer', { version: input.appVersion }),
    ui: Object.fromEntries(UI_TEXTS.map((k) => [k, t(`la.x.${k}`)])) as LogReportDoc['ui']
  }
}

// --- Dọn chữ ----------------------------------------------------------------------------------

const oneLine = (s: string): string => cleanReportText(s).replace(/\s*\n\s*/g, ' ').replace(/\t/g, ' ').trim()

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
  const body = cleanReportText(text)
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map((m) => m[0].length))
  const bar = '`'.repeat(Math.max(3, longest + 1))
  return `${bar}${lang}\n${body}\n${bar}`
}

function mdCell(c: LogReportCell): string {
  const body = c.code ? mdCode(c.text, true) : mdText(c.text)
  const notes = [c.mark, c.tag].filter((s): s is string => !!s)
  return notes.length ? `${body} (${notes.map(mdText).join(' · ')})` : body
}

/**
 * Nhúng câu trả lời AI vào báo cáo Markdown: hạ bậc tiêu đề để nằm dưới mục của nó, vô hiệu ảnh và
 * thẻ HTML (chữ trong đó có thể chép từ log), và đóng khối code còn bỏ dở để không nuốt phần sau.
 */
export function embedMarkdown(text: string, level: number): string {
  const lines = cleanReportText(text).split('\n')
  let fence: string | null = null
  let shift: number | null = null
  const out = lines.map((line) => {
    const f = MD_FENCE.exec(line)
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
    case 'table': {
      const shown = (_: unknown, i: number): boolean => !b.cols[i]?.htmlOnly
      return mdTable(b.cols.filter(shown), b.rows.map((r) => r.filter(shown).map(mdCell)))
    }
    case 'columns':
      return b.columns.flat().flatMap((x) => [...mdBlock(x), ''])
    case 'chart': {
      const top = busiest(b.keys, b.series, 5)
      if (top.length === 0) return [mdText(b.note)]
      return [
        `${mdText(b.busiest)} (${mdText(b.note)}):`,
        '',
        ...mdTable(
          [{ label: b.timeLabel }, { label: b.totalLabel, num: true }, ...b.series.map((s) => ({ label: s.label, num: true }))],
          top.map((i) => [logKeyLabel(b.keys[i]!), ...[b.series.reduce((s, se) => s + (se.values[i] ?? 0), 0), ...b.series.map((se) => se.values[i] ?? 0)].map(groupedNumber)])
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
    case 'ai':
      return [mdText(b.note), ...(b.analysis ? ['', embedMarkdown(b.analysis, 3)] : []), ...(b.fix ? ['', `### ${mdText(b.fixTitle)}`, '', embedMarkdown(b.fix, 3)] : [])]
  }
}

// --- File ----------------------------------------------------------------------------------------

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
