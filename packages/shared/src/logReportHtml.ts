/**
 * Bản `.html` của báo cáo Phân tích log: từ `LogReportDoc` (dựng ở `logReportExport.ts`) ra MỘT file
 * tự đủ — CSS và script nằm trong file, không tải gì từ ngoài, mở được khi không có mạng.
 *
 * ⚠️ Chữ trong báo cáo đến từ log của server nên không tin được (xem đầu `logReportExport.ts`):
 *  - mọi chữ đều qua `escapeHtml`;
 *  - trang có đúng MỘT script, là hằng số `REPORT_SCRIPT`, và CSP chỉ cho chạy script có mã băm
 *    `REPORT_SCRIPT_SHA256`. Lỡ có chỗ quên escape thì script chèn từ log vẫn không chạy được.
 *    Vì vậy script không được ghép dữ liệu hay câu chữ vào: nó đọc từ thuộc tính `data-*`;
 *  - sửa `REPORT_SCRIPT` thì phải sửa mã băm, test sẽ báo giá trị mới. Quên thì các nút biến mất.
 *
 * Không có script (trình xem của hộp thư, GitLab…) thì trang vẫn đọc được đủ: chỉ mất các nút.
 */
import { logKeyLabel, type ErrorLevel } from './logReport'
import type { LogSeverity } from './logFindings'
import { parseMarkdownTable } from './markdownTable'
import type { LogReportBlock, LogReportCell, LogReportDelta, LogReportDoc, LogReportSection, LogReportTone } from './logReportExport'

// --- Dọn chữ (dùng chung với bản Markdown) ------------------------------------------------------

/** Ký tự điều khiển và ký tự đảo chiều chữ (dùng để giả mạo nội dung hiển thị) → bỏ. */
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f‎‏‪-‮⁦-⁩]/g

export const cleanReportText = (s: string): string => s.replace(/\r\n?/g, '\n').replace(INVISIBLE, '')

/** Dòng mở/đóng khối code của Markdown. */
export const MD_FENCE = /^\s*(`{3,}|~{3,})/

/** Số đếm trong biểu đồ. Ghim en-US để báo cáo không đổi theo máy xuất. */
export const groupedNumber = (v: number): string => v.toLocaleString('en-US')

function escapeHtml(s: string): string {
  return cleanReportText(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const h = escapeHtml

// --- Markdown của AI → HTML ---------------------------------------------------------------------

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
 *
 * `fence` vẽ khối code; mặc định là `<pre>` trơn.
 */
export function markdownToHtml(source: string, level: number, fence: (code: string) => string = (code) => `<pre>${h(code)}</pre>`): string {
  const lines = cleanReportText(source).split('\n')
  const out: string[] = []
  let shift: number | null = null
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    const open = MD_FENCE.exec(line)
    if (open) {
      const code: string[] = []
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(open[1]!); i++) code.push(lines[i]!)
      i++
      out.push(fence(code.join('\n')))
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
    while (i < lines.length && lines[i]!.trim() !== '' && !MD_FENCE.test(lines[i]!) && !HEADING.test(lines[i]!) && !BULLET.test(lines[i]!) && !ORDERED.test(lines[i]!) && !TABLE_ROW.test(lines[i]!)) para.push(lines[i++]!.trim())
    out.push(`<p>${inlineHtml(para.join(' '))}</p>`)
  }
  return out.join('\n')
}

// --- Các bước khắc phục của AI ------------------------------------------------------------------

export type FixPart =
  | { kind: 'text'; text: string }
  | {
      kind: 'step'
      n: number
      text: string
      /** `change` = bước đổi server; `check` = có lệnh và không lệnh nào đổi server; null = không biết. */
      role: 'change' | 'check' | null
    }

/**
 * Lệnh đổi server. Prompt bắt AI đánh dấu ⚠️ ở bước có thay đổi nhưng model không phải lúc nào cũng
 * nghe, mà gắn nhãn "Kiểm tra" cho một bước restart dịch vụ là chỉ sai đường người đọc. Bắt nhầm
 * thì chỉ thừa một cảnh báo, nên mẫu này cố ý rộng.
 */
const CHANGES_SERVER =
  /\b(?:systemctl|service|apachectl|httpd|nginx|supervisorctl|docker|kubectl|initctl)\b[^\n;|&]*\b(?:restart|reload|stop|start|graceful|enable|disable|mask|rm|kill|delete|apply|scale|quit)\b|(?:^|[\s;|&(])(?:rm|mv|cp|ln|kill|pkill|killall|chmod|chown|setfacl|setsebool|setenforce|truncate|dd|tee|reboot|shutdown|iptables|ip6tables|nft|firewall-cmd|ufw|fail2ban-client|usermod|useradd|mkfs\S*|a2enmod|a2dismod|a2ensite|a2dissite|yum|dnf|apt|apt-get|apk|pecl|composer)\s|\bsysctl\s+-w|\bsed\s(?:[^\n|;&]*\s)?-\w*i\b|\bcrontab\s+-[er]|(?:^|[^<>\d&])>{1,2}(?!>)\s*(?!\/dev\/null)["']?[\w~$-]*[/.][\w/.$-]+|\b(?:drop|truncate|delete|update|alter|insert|grant|set\s+global|kill)\s+(?:\w|`)/im

const WARN_MARK = /⚠️?\s*/g

/** Cắt phần hướng dẫn khắc phục thành từng bước đánh số. Không có bước nào thì trả về nguyên khối. */
export function splitFixSteps(source: string): FixPart[] {
  const lines = cleanReportText(source).split('\n')
  const parts: { n: number | null; lines: string[] }[] = [{ n: null, lines: [] }]
  let fence: string | null = null
  let indent: number | null = null
  for (const line of lines) {
    const bar = MD_FENCE.exec(line)?.[1]
    if (bar) {
      if (fence === null) fence = bar
      else if (bar[0] === fence[0] && bar.length >= fence.length) fence = null
    }
    const ordered = fence === null && !bar ? /^(\s*)(?:\*\*)?(\d+)[.)]\s+/.exec(line) : null
    // Danh sách đánh số nằm TRONG một bước thì thụt vào hơn số của bước
    if (ordered && (indent === null || ordered[1]!.length <= indent)) {
      indent ??= ordered[1]!.length
      const bold = /^\s*\*\*\d/.test(line)
      parts.push({ n: Number(ordered[2]), lines: [(bold ? '**' : '') + line.slice(ordered[0].length)] })
      continue
    }
    if (fence === null && HEADING.test(line) && parts[parts.length - 1]!.n !== null) parts.push({ n: null, lines: [line] })
    else parts[parts.length - 1]!.lines.push(line)
  }
  const numbers = parts.flatMap((p) => (p.n === null ? [] : [p.n]))
  // Có model đánh "1." cho mọi bước: khi số không tăng dần thì tự đếm lại
  const keep = numbers.every((n, i) => i === 0 || n > numbers[i - 1]!)
  let count = 0
  return parts.flatMap((p): FixPart[] => {
    const text = dedent(p.lines).trim()
    if (p.n === null) return text ? [{ kind: 'text', text }] : []
    count++
    const commands = fenced(text)
    const role = /⚠/.test(text) || CHANGES_SERVER.test(commands) ? 'change' : commands.trim() ? 'check' : null
    return [{ kind: 'step', n: keep ? p.n : count, text: text.replace(WARN_MARK, '').trim(), role }]
  })
}

/** Dòng nối tiếp của một bước thụt theo số của bước; bỏ phần thụt chung, giữ dòng đầu như cũ. */
function dedent(lines: readonly string[]): string {
  const rest = lines.slice(1).filter((l) => l.trim())
  const common = rest.length ? Math.min(...rest.map((l) => /^\s*/.exec(l)![0].length)) : 0
  return [lines[0] ?? '', ...lines.slice(1).map((l) => l.slice(Math.min(common, /^\s*/.exec(l)![0].length)))].join('\n')
}

/** Nội dung các khối code trong một đoạn Markdown. */
function fenced(text: string): string {
  const out: string[] = []
  let fence: string | null = null
  for (const line of text.split('\n')) {
    const bar = MD_FENCE.exec(line)?.[1]
    if (bar && fence === null) fence = bar
    else if (bar && bar[0] === fence![0] && bar.length >= fence!.length) fence = null
    else if (fence !== null && !/^\s*#/.test(line)) out.push(line)
  }
  return out.join('\n')
}

// --- Từng khối ----------------------------------------------------------------------------------

type Ui = LogReportDoc['ui']

const LEVEL_CLASS: Record<ErrorLevel, string> = { crit: 'crit', error: 'err', warn: 'warn', info: 'info' }
const SEV_CLASS: Record<LogSeverity | 'ok', string> = { critical: 'crit', warning: 'warn', info: 'info', ok: 'ok' }

const pill = (cls: string, text: string): string => `<span class="sev-pill sev-${cls}"><i class="dot"></i>${h(text)}</span>`
const delta = (d: LogReportDelta | undefined): string => (d ? `<span class="delta delta-${d.kind}">${h(d.text)}</span>` : '')
const ratio = (v: number): string => (Math.min(1, Math.max(0, v)) * 100).toFixed(1)

function command(label: string, code: string, ui: Ui): string {
  return `<div class="cmd-block"><div class="cmd-bar"><span>${h(label)}</span>${copyButton(ui)}</div><pre>${h(code)}</pre></div>`
}
const copyButton = (ui: Ui): string => `<button type="button" class="copy-btn js-only" data-copy data-done="${h(ui.copied)}">${h(ui.copy)}</button>`

function htmlCell(c: LogReportCell): string {
  if (c.level) return pill(LEVEL_CLASS[c.level], c.text)
  if (c.gauge !== undefined) return `<span class="ip-bar"><i style="width:${ratio(c.gauge)}%"></i></span>`
  const text = c.code ? `<code>${h(c.text)}</code>` : h(c.text)
  const body = c.tone ? `<span class="t-${c.tone}">${text}</span>` : c.strong ? `<strong>${text}</strong>` : text
  const tag = c.tag ? ` <span class="tag">${h(c.tag)}</span>` : ''
  if (c.share !== undefined) return `<span class="num-wrap">${body}<span class="mini-bar"><i class="bar-${c.barLevel ? LEVEL_CLASS[c.barLevel] : 'ok'}" style="width:${ratio(c.share)}%"></i></span></span>${tag}`
  return `${body}${tag}${c.delta ? ` ${delta(c.delta)}` : ''}`
}

function htmlTable(b: Extract<LogReportBlock, { kind: 'table' }>, ui: Ui): string {
  const cls = (i: number, c?: LogReportCell): string => {
    const names = [b.cols[i]?.num ? 'num' : '', c?.muted ? 'muted-cell' : '', c?.gauge !== undefined ? 'bar-col' : '', c?.code ? 'code-cell' : ''].filter(Boolean)
    return names.length ? ` class="${names.join(' ')}"` : ''
  }
  const head = b.cols.map((c, i) => `<th${cls(i)}>${h(c.label)}</th>`).join('')
  const levels = b.filter ? b.rows.map((r) => r.find((c) => c.level)?.level ?? 'info') : []
  const rows = b.rows.map((r, k) => `<tr${b.filter ? ` data-level="${levels[k]}"` : ''}>${r.map((c, i) => `<td${cls(i, c)}>${htmlCell(c)}</td>`).join('')}</tr>`).join('')
  const table = `<div class="scroll"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`
  if (!b.filter) return table
  const button = (key: string, label: string, n: number, active: boolean): string =>
    `<button type="button" class="pill-btn${active ? ' active' : ''}" data-level="${key}" aria-pressed="${active}">${h(label)} (${n})</button>`
  const present = (['crit', 'error', 'warn'] as const).filter((lv) => levels.includes(lv))
  return (
    `<div data-filter><div class="table-toolbar js-only"><div class="filter-pills">${button('', ui.all, levels.length, true)}` +
    `${present.map((lv) => button(lv, b.filter![lv], levels.filter((l) => l === lv).length, false)).join('')}</div>` +
    `<input type="search" class="search-input" placeholder="${h(ui.search)}" aria-label="${h(ui.search)}"></div>${table}<p class="muted no-match" hidden>${h(ui.noMatch)}</p></div>`
  )
}

function niceMax(v: number): number {
  if (v <= 0) return 1
  const exp = 10 ** Math.floor(Math.log10(v))
  for (const step of [1, 2, 2.5, 5, 10]) if (v <= step * exp) return step * exp
  return 10 * exp
}

const CHART = { w: 960, h: 230, left: 52, right: 8, top: 10, bottom: 24 }
const r1 = (v: number): string => String(Math.round(v * 10) / 10)

/**
 * Cột chồng dạng SVG tĩnh. Số của từng cột nằm trong `<title>`: có script thì nó thành bảng chú giải
 * theo chuột, không thì trình duyệt tự hiện — và bảng số liệu bên dưới luôn có đủ.
 */
function htmlChart(b: Extract<LogReportBlock, { kind: 'chart' }>, ui: Ui): string {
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
      return `<rect x="${r1(x + gap / 2)}" y="${r1(y1)}" width="${r1(Math.max(1, slot - gap))}" height="${r1(Math.max(0.5, y0 - y1))}" class="bar-${se.tone}"/>`
    })
    const tip = `${logKeyLabel(k)}\n${series.map((se) => `${se.label}: ${groupedNumber(se.values[i] ?? 0)}`).join('\n')}`
    return `<g><title>${h(tip)}</title><rect x="${r1(x)}" y="${CHART.top}" width="${r1(slot)}" height="${plotH}" class="hit"/>${rects.join('')}</g>`
  })
  const ticks = [...new Set(n <= 1 ? [0] : [0, 0.25, 0.5, 0.75, 1].map((p) => Math.round((n - 1) * p)))].filter((i) => keys[i])
  const labels = ticks.map((i) => `<text x="${r1(Math.min(Math.max(CHART.left + i * slot + slot / 2, CHART.left + 30), CHART.w - CHART.right - 34))}" y="${CHART.h - 6}" text-anchor="middle">${h(logKeyLabel(keys[i]!, !sameDay))}</text>`)
  const legend = series.map((se) => `<span><i class="bar-${se.tone}"></i>${h(se.label)} <b>${groupedNumber(se.values.reduce((s, v) => s + v, 0))}</b></span>`).join('')
  const rows = keys
    .map((k, i) => (totals[i]! > 0 ? `<tr><td>${h(logKeyLabel(k))}</td><td class="num">${groupedNumber(totals[i]!)}</td>${series.map((se) => `<td class="num">${groupedNumber(se.values[i] ?? 0)}</td>`).join('')}</tr>` : ''))
    .join('')
  return (
    `<div class="chart-box"><figure><svg viewBox="0 0 ${CHART.w} ${CHART.h}" role="img" aria-label="${h(b.note)}">${grid.join('')}${cols.join('')}${labels.join('')}</svg>` +
    `<figcaption>${legend}<span class="muted">${h(b.note)} · ${h(ui.hover)}</span></figcaption></figure></div>` +
    details(
      b.dataLabel,
      `<div class="scroll tall"><table><thead><tr><th>${h(b.timeLabel)}</th><th class="num">${h(b.totalLabel)}</th>${series.map((s) => `<th class="num">${h(s.label)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`,
      ui
    )
  )
}

const details = (summary: string, body: string, ui: Ui): string => `<details><summary data-more="${h(ui.more)}" data-less="${h(ui.less)}">${h(summary)}</summary>${body}</details>`

const TONE_CLASS: Record<LogReportTone, string> = { danger: 'danger', warning: 'warn', ok: 'ok', info: 'info' }

function htmlStats(b: Extract<LogReportBlock, { kind: 'stats' }>): string {
  type Item = (typeof b.items)[number]
  const card = (i: Item): string =>
    `<div class="kpi-card${i.tone ? ` kpi-${TONE_CLASS[i.tone]}` : ''}"><div class="kpi-label"><span>${h(i.label)}</span>${delta(i.delta)}</div>` +
    `<div class="kpi-val">${h(i.value)}</div>${i.foot ?? i.sub ? `<div class="kpi-foot">${h((i.foot ?? i.sub)!)}</div>` : ''}</div>`
  const grid = (items: readonly Item[]): string => `<div class="kpi-grid kpi-${items.length % 3 === 0 && items.length % 4 !== 0 ? 3 : Math.min(5, items.length)}">${items.map(card).join('')}</div>`
  const main = b.items.filter((i) => !i.access)
  const access = b.items.filter((i) => i.access)
  if (b.accessEmpty) {
    const mini = access.map((i) => `<div class="kpi-mini"><span>${h(i.label)}:</span> <strong>${h(i.value)}</strong></div>`).join('')
    return `${grid(main)}<div class="kpi-secondary"><span class="kpi-sec-title">${h(b.accessLabel)}</span><div class="kpi-mini-list">${mini}</div><span class="empty-badge">${h(b.accessEmpty)}</span></div>`
  }
  // Chỉ có một trong hai loại log thì gộp chung một lưới, khỏi trơ một thẻ "Trạng thái" trên một hàng
  if (access.length === 0 || main.length <= 1) return grid([...main, ...access])
  return `${grid(main)}<div class="kpi-group">${h(b.accessLabel)}</div>${grid(access)}`
}

function htmlFinding(b: Extract<LogReportBlock, { kind: 'finding' }>, ui: Ui): string {
  const cls = SEV_CLASS[b.severity]
  // "11 lần, gần nhất 17/12 10:43" đủ ngắn để đứng ở đầu thẻ; dài hơn thì xuống dòng riêng
  const inHead = b.quote !== undefined && b.lead !== undefined && b.lead.length <= 44
  const lead = b.quote === undefined ? b.detail : inHead ? '' : b.lead
  return (
    `<article class="finding-card is-${cls}"><div class="finding-head"><h3 class="finding-title">${pill(cls, b.badge)}<span>${h(b.title)}</span></h3>${inHead ? `<span class="finding-meta">${h(b.lead!)}</span>` : ''}</div>` +
    `<div class="finding-body">${lead ? `<p>${h(lead)}</p>` : ''}${b.quote ? `<div class="finding-sig">${h(b.quote)}</div>` : ''}<p><b>${h(b.recLabel)}</b> ${h(b.rec)}</p>` +
    `${b.commands.map((c) => command(c.label, c.command, ui)).join('')}</div></article>`
  )
}

function htmlAi(b: Extract<LogReportBlock, { kind: 'ai' }>, ui: Ui): string {
  const fence = (code: string): string => command(ui.command, code, ui)
  const panels: string[] = []
  if (b.analysis) panels.push(`<div class="ai-panel"><h3>${h(ui.diagnosis)}</h3><div class="md">${markdownToHtml(b.analysis, 4, fence)}</div></div>`)
  if (b.fix) {
    const body = splitFixSteps(b.fix).map((p) => {
      if (p.kind === 'text') return `<div class="md">${markdownToHtml(p.text, 4, fence)}</div>`
      const tag = p.role === 'change' ? ui.stepChange : p.role === 'check' ? ui.stepCheck : ''
      return `<div class="step-item${p.role === 'change' ? ' step-change' : ''}"><div class="step-head"><span class="step-num">${p.n}</span>${tag ? `<span class="step-tag">${h(tag)}</span>` : ''}</div><div class="md">${markdownToHtml(p.text, 4, fence)}</div></div>`
    })
    panels.push(`<div class="ai-panel"><h3>${h(b.fixHeading)}</h3><div class="steps-list">${body.join('')}</div></div>`)
  }
  return `<div class="ai-grid${panels.length === 1 ? ' single' : ''}">${panels.join('')}</div>`
}

function htmlBlock(b: LogReportBlock, ui: Ui): string {
  switch (b.kind) {
    case 'text':
      return b.tone ? `<p class="callout callout-${TONE_CLASS[b.tone]}">${h(b.text)}</p>` : `<p class="muted">${h(b.text)}</p>`
    case 'heading':
      return `<h3>${h(b.text)}</h3>`
    case 'facts': // đã nằm ở đầu trang (`htmlMasthead`)
      return ''
    case 'stats':
      return htmlStats(b)
    case 'table':
      return htmlTable(b, ui)
    case 'columns':
      return `<div class="split-grid split-${b.wide}">${b.columns.map((col) => `<div>${col.map((x) => htmlBlock(x, ui)).join('')}</div>`).join('')}</div>`
    case 'chart':
      return htmlChart(b, ui)
    case 'finding':
      return htmlFinding(b, ui)
    case 'examples':
      return details(
        `${b.summary} (${b.items.length})`,
        `<div class="detail-body">${b.items
          .map((x) => `<div class="sample-item"><div class="sample-head"><span><b>${h(x.title)}</b> · ${h(x.meta)}</span>${copyButton(ui)}</div><pre>${h(x.text)}</pre></div>`)
          .join('')}</div>`,
        ui
      )
    case 'ai':
      return htmlAi(b, ui)
  }
}

function htmlSection(s: LogReportSection, ui: Ui): string {
  const findings = s.blocks.filter((b) => b.kind === 'finding')
  const body = findings.length
    ? `<div class="findings-grid${findings.length === 1 ? ' single' : ''}">${findings.map((b) => htmlBlock(b, ui)).join('')}</div>`
    : s.blocks.map((b) => htmlBlock(b, ui)).join('\n')
  const sub = s.sub ? `<span class="${s.id === 'ai' ? 'ai-disclaimer' : 'sec-sub'}">${h(s.sub)}</span>` : ''
  return `<section class="card" id="${s.id}"><div class="sec-head"><h2>${h(s.title ?? '')}</h2>${sub}</div>${body}</section>`
}

/** Đầu trang: máy nào, khoảng nào, đọc những file nào. Cảnh báo "không đọc được file" đứng ngay đó. */
function htmlMasthead(doc: LogReportDoc, general: LogReportSection | undefined): string {
  const facts = general?.blocks.flatMap((b) => (b.kind === 'facts' ? b.rows : [])) ?? []
  const lines = facts.flatMap((r) => (r.host || Array.isArray(r.value) ? [] : [`<span>${h(r.label)}: <strong>${h(r.value.text)}</strong></span>`]))
  const files = facts.flatMap((r) =>
    Array.isArray(r.value)
      ? [`<div><div class="meta-label">${h(r.label)} (${r.value.length})</div><div class="file-chips">${r.value.map((c) => `<span class="file-chip">${h(c.text)}${c.tag ? ` <em>${h(c.tag)}</em>` : ''}</span>`).join('')}</div></div>`]
      : []
  )
  const notes = general?.blocks.filter((b) => b.kind !== 'facts').map((b) => htmlBlock(b, doc.ui)).join('') ?? ''
  return (
    `<header class="masthead"><div class="masthead-top"><div><div class="eyebrow">${h(doc.eyebrow)}</div><h1>${h(doc.host)}</h1><div class="host-sub">${lines.join('')}</div></div>` +
    `${doc.status ? statusChip(doc.status, `${doc.status.label} · ${doc.status.detail}`) : ''}</div>${files.length ? `<div class="meta-grid">${files.join('')}</div>` : ''}${notes}</header>`
  )
}

const statusChip = (s: NonNullable<LogReportDoc['status']>, text: string): string => `<span class="status-chip chip-${SEV_CLASS[s.severity]}">${h(text)}</span>`

// --- CSS ----------------------------------------------------------------------------------------

/**
 * Màu cột biểu đồ đã kiểm bằng validate_palette trên đúng nền của từng giao diện (mù màu + khoảng
 * cách thường). Vàng ở nền sáng dưới 3:1 nên biểu đồ luôn kèm chú giải có số và bảng số liệu.
 *
 * Giao diện tối chỉ áp lên màn hình (`@media screen`): in ra giấy luôn là nền trắng.
 */
const CSS = `
:root{color-scheme:light;--bg:#f4f6f9;--surface:#fff;--subtle:#f8fafc;--hover:#f1f5f9;--code-bg:#f1f4f9;--border:#e2e7ef;--border-strong:#cbd3e0;
--ink:#0f172a;--ink2:#334155;--muted:#5b6a80;--accent:#2563eb;--accent-soft:#eff6ff;--accent-line:#bfd5fb;
--crit-ink:#991b1b;--crit-soft:#fef2f2;--crit-line:#fecaca;--err-ink:#9f1239;--err-soft:#fff1f2;
--warn-ink:#854d0e;--warn-soft:#fffbeb;--warn-line:#fde68a;--ok-ink:#166534;--ok-soft:#f0fdf4;--ok-line:#bbf7d0;
--c-ok:#2563eb;--c-warn:#f59e0b;--c-err:#ef4444;--c-crit:#7c3aed;--shadow:0 1px 2px rgba(15,23,42,.05);
--sans:"Segoe UI",system-ui,-apple-system,Roboto,"Noto Sans","Yu Gothic UI","Noto Sans JP",sans-serif;--mono:"Cascadia Code","Cascadia Mono",Consolas,ui-monospace,Menlo,monospace}
@media screen{html[data-theme=dark]{color-scheme:dark;--bg:#0b0f14;--surface:#121821;--subtle:#171f2b;--hover:#1d2736;--code-bg:#1d2737;--border:#253042;--border-strong:#3a4a62;
--ink:#eef2f7;--ink2:#cbd5e1;--muted:#94a3b8;--accent:#7db0fb;--accent-soft:rgba(59,130,246,.16);--accent-line:rgba(96,165,250,.35);
--crit-ink:#fca5a5;--crit-soft:rgba(220,38,38,.16);--crit-line:rgba(248,113,113,.34);--err-ink:#fda4af;--err-soft:rgba(225,29,72,.16);
--warn-ink:#fcd34d;--warn-soft:rgba(217,119,6,.16);--warn-line:rgba(251,191,36,.32);--ok-ink:#86efac;--ok-soft:rgba(34,197,94,.14);--ok-line:rgba(74,222,128,.3);
--c-ok:#3b82f6;--c-warn:#cc9200;--c-err:#dc2626;--c-crit:#8b5cf6;--shadow:0 1px 2px rgba(0,0,0,.3)}}
*,*::before,*::after{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--bg);color:var(--ink);font:14.5px/1.6 var(--sans)}
.js-only{display:none!important}
.js .js-only{display:inline-flex!important}
.js .table-toolbar.js-only{display:flex!important}
[hidden]{display:none!important}
button,input{font-family:var(--sans)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.topbar{position:sticky;top:0;z-index:40;background:color-mix(in srgb,var(--surface) 90%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--border)}
.topbar-inner{max-width:1180px;margin:0 auto;padding:0 24px;min-height:54px;display:flex;align-items:center;justify-content:space-between;gap:16px}
.brand{display:flex;align-items:center;gap:10px;min-width:0}
.pulse{width:9px;height:9px;border-radius:50%;flex-shrink:0;background:var(--c-ok)}
.pulse-crit{background:var(--c-err)}.pulse-warn{background:var(--c-warn)}.pulse-ok{background:#16a34a}
.brand-host{font:600 13px var(--mono);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.status-chip{display:inline-flex;align-items:center;padding:2px 10px;border-radius:999px;border:1px solid var(--accent-line);background:var(--accent-soft);color:var(--accent);font-size:12px;font-weight:700;white-space:nowrap}
.chip-crit{background:var(--crit-soft);color:var(--crit-ink);border-color:var(--crit-line)}
.chip-warn{background:var(--warn-soft);color:var(--warn-ink);border-color:var(--warn-line)}
.chip-ok{background:var(--ok-soft);color:var(--ok-ink);border-color:var(--ok-line)}
.topnav{display:flex;align-items:center;gap:2px}
.topnav a{text-decoration:none;color:var(--muted);font-size:13px;font-weight:500;padding:6px 10px;border-radius:7px;white-space:nowrap}
.topnav a:hover,.topnav a.active{color:var(--ink);background:var(--hover)}
.nav-count{margin-left:5px;padding:0 6px;border-radius:999px;background:var(--crit-soft);color:var(--crit-ink);font-size:11px;font-weight:600}
.top-actions{display:flex;gap:6px;flex-shrink:0}
.btn{align-items:center;padding:6px 11px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--ink2);font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap}
.btn:hover{background:var(--hover);border-color:var(--border-strong);color:var(--ink)}
main{max-width:1180px;margin:0 auto;padding:24px 24px 56px}
.masthead,.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:22px 24px;margin-bottom:18px;box-shadow:var(--shadow)}
.card{scroll-margin-top:70px}
.masthead-top{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:12px 16px}
.eyebrow,.meta-label{font-size:12px;font-weight:600;color:var(--muted)}
h1{margin:2px 0 0;font-size:22px;font-weight:700;line-height:1.25;letter-spacing:-.015em;overflow-wrap:anywhere}
.host-sub{margin-top:6px;display:flex;flex-wrap:wrap;gap:4px 18px;font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums}
.host-sub strong{color:var(--ink2);font-weight:600}
.meta-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 20px;margin-top:18px;padding-top:16px;border-top:1px solid var(--border)}
.file-chips{display:flex;flex-wrap:wrap;gap:5px;margin-top:5px}
.file-chip{font:11.5px/1.6 var(--mono);padding:1px 7px;border-radius:6px;background:var(--code-bg);color:var(--ink2);border:1px solid var(--border);overflow-wrap:anywhere}
.file-chip em{font-family:var(--sans);font-style:normal;color:var(--warn-ink)}
.sec-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:6px 16px;margin-bottom:16px}
h2{margin:0;font-size:17px;font-weight:700;letter-spacing:-.01em}
.sec-sub{font-size:12.5px;color:var(--muted);font-variant-numeric:tabular-nums}
h3{margin:24px 0 10px;font-size:14.5px;font-weight:600}
.sec-head+h3,.split-grid h3:first-child{margin-top:0}
p{margin:8px 0}
.muted{color:var(--muted);font-size:13px}
.kpi-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
.kpi-3{grid-template-columns:repeat(3,minmax(0,1fr))}.kpi-5{grid-template-columns:repeat(5,minmax(0,1fr))}
.kpi-group{margin:16px 0 8px;font-size:12.5px;font-weight:600;color:var(--muted)}
.kpi-card{display:flex;flex-direction:column;gap:4px;min-width:0;padding:14px 16px;border:1px solid var(--border);border-radius:10px;background:var(--subtle)}
.kpi-danger{background:var(--crit-soft);border-color:var(--crit-line)}.kpi-warn{background:var(--warn-soft);border-color:var(--warn-line)}.kpi-ok{background:var(--ok-soft);border-color:var(--ok-line)}
.kpi-label{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:2px 6px;font-size:12px;font-weight:600;color:var(--muted)}
.kpi-danger .kpi-label,.kpi-danger .kpi-val{color:var(--crit-ink)}.kpi-warn .kpi-label{color:var(--warn-ink)}.kpi-ok .kpi-label,.kpi-ok .kpi-val{color:var(--ok-ink)}
.kpi-val{font-size:25px;font-weight:700;line-height:1.2;letter-spacing:-.02em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.kpi-5 .kpi-val{font-size:21px}
.kpi-foot{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.kpi-secondary{display:flex;flex-wrap:wrap;align-items:center;gap:10px 20px;margin-top:12px;padding:11px 16px;border:1px dashed var(--border-strong);border-radius:10px;background:var(--subtle);font-size:12.5px}
.kpi-sec-title{font-weight:600;color:var(--muted);padding-right:14px;border-right:1px solid var(--border)}
.kpi-mini-list{display:flex;flex-wrap:wrap;gap:6px 22px;flex:1}
.kpi-mini span{color:var(--muted)}
.empty-badge{padding:2px 9px;border-radius:999px;background:var(--warn-soft);color:var(--warn-ink);border:1px solid var(--warn-line);font-size:12px;font-weight:500}
.delta{display:inline-block;padding:1px 6px;border-radius:5px;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.delta-up{background:var(--crit-soft);color:var(--crit-ink)}.delta-down{background:var(--ok-soft);color:var(--ok-ink)}.delta-new{background:var(--warn-soft);color:var(--warn-ink)}.delta-flat{background:var(--code-bg);color:var(--muted)}
.kpi-danger .delta-up,.kpi-warn .delta-up{background:var(--surface)}
.findings-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.findings-grid.single,.ai-grid.single{grid-template-columns:minmax(0,1fr)}
.finding-card{display:flex;flex-direction:column;border:1px solid var(--border);border-radius:10px;background:var(--subtle);overflow:hidden}
.finding-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 10px;padding:11px 16px;background:var(--surface);border-bottom:1px solid var(--border)}
.is-crit,.is-crit .finding-head{border-color:var(--crit-line)}.is-crit .finding-head{background:var(--crit-soft)}
.is-warn,.is-warn .finding-head{border-color:var(--warn-line)}.is-warn .finding-head{background:var(--warn-soft)}
.finding-title{display:flex;align-items:baseline;gap:8px;margin:0;font-size:14.5px;font-weight:700;min-width:0}
.finding-title>span:last-child{overflow-wrap:anywhere}
.finding-head .sev-pill{padding:0;background:none}
.finding-meta{font-size:12px;font-weight:600;color:var(--muted);font-variant-numeric:tabular-nums}
.finding-body{display:flex;flex-direction:column;gap:10px;padding:14px 16px 16px;font-size:13.5px;color:var(--ink2)}
.finding-body p{margin:0;overflow-wrap:anywhere}.finding-body b{color:var(--ink)}
.finding-sig{font:12px/1.55 var(--mono);padding:8px 10px;border-radius:7px;background:var(--surface);border:1px solid var(--border);overflow-wrap:anywhere}
.cmd-block{border-radius:8px;overflow:hidden;border:1px solid #1f2937;background:#111827}
.cmd-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:31px;padding:4px 10px;background:rgba(255,255,255,.04);border-bottom:1px solid rgba(255,255,255,.08);font-size:11.5px;color:#a3b1c6}
.cmd-block pre{margin:0;padding:9px 12px;border:0;background:none;color:#e5edf8;font:12.2px/1.55 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
.copy-btn{padding:2px 8px;border-radius:5px;border:1px solid rgba(148,163,184,.4);background:none;color:#cbd5e1;font-size:11px;font-weight:500;line-height:1.4;cursor:pointer;flex-shrink:0}
.copy-btn:hover{background:rgba(255,255,255,.1);color:#fff}
.copy-btn.copied{border-color:#4ade80;color:#4ade80}
code{font:12.3px var(--mono);padding:1px 5px;border-radius:5px;background:var(--code-bg);overflow-wrap:anywhere}
pre{margin:6px 0;padding:9px 12px;font:12px/1.5 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
a{color:var(--accent)}
.ai-disclaimer{padding:3px 10px;border-radius:999px;font-size:12px;background:var(--accent-soft);color:var(--accent);font-weight:500}
.ai-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px;align-items:start}
.ai-panel{padding:16px 18px;border:1px solid var(--border);border-radius:10px;background:var(--subtle);min-width:0}
.ai-panel>h3{margin:0 0 10px;font-size:13.5px;color:var(--muted)}
.md{font-size:13.5px;color:var(--ink2);overflow-wrap:anywhere}
.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}
.md strong,.md h4,.md h5,.md h6{color:var(--ink)}
.md h4,.md h5,.md h6{margin:14px 0 6px;font-size:14px}
.md ul,.md ol{margin:8px 0;padding-left:20px}
.ai-panel>.md>ul{padding:0;list-style:none;display:grid;gap:8px}
.ai-panel>.md>ul>li{padding:8px 11px;border-radius:8px;background:var(--surface);border:1px solid var(--border)}
.md .cmd-block{margin:8px 0}
.steps-list{display:grid;gap:10px}
.step-item{padding:12px 14px;border-radius:9px;background:var(--surface);border:1px solid var(--border);min-width:0}
.step-change{border-color:var(--warn-line);background:color-mix(in srgb,var(--warn-soft) 55%,var(--surface))}
.step-head{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.step-num{min-width:22px;height:22px;padding:0 5px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;background:var(--accent-soft);color:var(--accent)}
.step-tag{font-size:11.5px;font-weight:600;padding:1px 8px;border-radius:999px;background:var(--code-bg);color:var(--muted)}
.step-change .step-num,.step-change .step-tag{background:var(--warn-soft);color:var(--warn-ink)}
.step-change .step-num{border:1px solid var(--warn-line)}
.chart-box{padding:14px 14px 10px;border:1px solid var(--border);border-radius:10px;background:var(--subtle)}
figure{margin:0}
svg{display:block;width:100%;height:auto}
svg text{font:11px var(--sans);fill:var(--muted);font-variant-numeric:tabular-nums}
.grid{stroke:var(--border-strong);stroke-dasharray:3 3;stroke-width:.7}
.hit{fill:transparent}
g:hover>.hit{fill:color-mix(in srgb,var(--accent) 13%,transparent)}
.bar-ok{fill:var(--c-ok);background:var(--c-ok)}.bar-warn{fill:var(--c-warn);background:var(--c-warn)}.bar-err{fill:var(--c-err);background:var(--c-err)}.bar-crit{fill:var(--c-crit);background:var(--c-crit)}.bar-info{fill:var(--muted);background:var(--muted)}
figcaption{display:flex;flex-wrap:wrap;gap:4px 18px;margin-top:10px;padding-top:10px;border-top:1px solid var(--border);font-size:12.5px;color:var(--ink2);font-variant-numeric:tabular-nums}
figcaption i{display:inline-block;width:10px;height:10px;margin-right:6px;border-radius:3px;vertical-align:-1px}
figcaption .muted{font-size:12.5px}
#tip{position:fixed;left:0;top:0;z-index:100;pointer-events:none;max-width:320px;padding:8px 11px;border-radius:8px;background:#0f172a;color:#f8fafc;border:1px solid rgba(255,255,255,.14);font-size:12px;line-height:1.5;font-variant-numeric:tabular-nums;white-space:pre-line;box-shadow:0 8px 24px rgba(0,0,0,.28)}
#tip::first-line{font-weight:700;color:#93c5fd}
.table-toolbar{flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
.filter-pills{display:flex;flex-wrap:wrap;gap:6px}
.pill-btn{padding:5px 11px;border-radius:999px;border:1px solid var(--border);background:var(--subtle);color:var(--ink2);font-size:12.5px;font-weight:500;cursor:pointer}
.pill-btn:hover{border-color:var(--border-strong);color:var(--ink)}
.pill-btn.active{background:var(--ink);color:var(--surface);border-color:var(--ink)}
.search-input{min-width:240px;padding:6px 11px;border-radius:8px;border:1px solid var(--border);background:var(--subtle);color:var(--ink);font-size:13px}
.scroll{overflow-x:auto;border:1px solid var(--border);border-radius:10px}
.tall{max-height:420px;overflow:auto}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{padding:8px 12px;text-align:left;vertical-align:middle;border-bottom:1px solid var(--border)}
th{font-size:12px;font-weight:600;color:var(--muted);background:var(--subtle);white-space:nowrap}
.tall th{position:sticky;top:0}
tbody tr:last-child td{border-bottom:0}
tbody tr:hover{background:var(--hover)}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
td.muted-cell{color:var(--muted)}
td.code-cell{overflow-wrap:anywhere}
[data-filter] td.code-cell code{padding:0;background:none}
.tag{display:inline-block;padding:0 6px;border-radius:5px;background:var(--code-bg);color:var(--muted);border:1px solid var(--border);font-size:11px;white-space:nowrap}
.sev-pill{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:600;white-space:nowrap;background:var(--code-bg);color:var(--ink2)}
.dot{width:6px;height:6px;border-radius:50%;background:var(--accent)}
.sev-crit{background:var(--crit-soft);color:var(--crit-ink)}.sev-crit .dot{background:var(--c-crit)}
.sev-err{background:var(--err-soft);color:var(--err-ink)}.sev-err .dot{background:var(--c-err)}
.sev-warn{background:var(--warn-soft);color:var(--warn-ink)}.sev-warn .dot{background:var(--c-warn)}
.is-crit .dot{background:var(--c-err)}
.t-danger{color:var(--crit-ink);font-weight:700}.t-warning{color:var(--warn-ink);font-weight:700}
.num-wrap{display:inline-flex;flex-direction:column;align-items:flex-end;gap:3px;min-width:72px}
.mini-bar{display:block;width:72px;height:4px;background:var(--border);border-radius:2px;overflow:hidden}
.mini-bar i{display:block;height:100%;min-width:1px;border-radius:2px}
.bar-col{width:38%;min-width:110px}
.ip-bar{display:block;height:6px;background:var(--border);border-radius:3px;overflow:hidden}
.ip-bar i{display:block;height:100%;background:var(--c-ok);border-radius:3px}
.split-grid{display:grid;gap:18px;align-items:start;margin-top:24px}
.split-left{grid-template-columns:minmax(0,1.3fr) minmax(0,.9fr)}.split-right{grid-template-columns:minmax(0,.8fr) minmax(0,1.3fr)}.split-even{grid-template-columns:repeat(2,minmax(0,1fr))}
details{margin-top:12px;border:1px solid var(--border);border-radius:10px;background:var(--subtle);overflow:hidden}
summary{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 14px;font-size:13px;font-weight:600;color:var(--accent);cursor:pointer;list-style:none}
summary::-webkit-details-marker{display:none}
summary::after{content:attr(data-more) " ▾";font-size:11.5px;font-weight:500;color:var(--muted);white-space:nowrap}
details[open]>summary{background:var(--surface);border-bottom:1px solid var(--border)}
details[open]>summary::after{content:attr(data-less) " ▴"}
details>.scroll{border:0;border-radius:0}
.detail-body{display:grid;gap:10px;padding:12px 14px}
.sample-item{border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--surface)}
.sample-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:31px;padding:4px 12px;background:var(--subtle);border-bottom:1px solid var(--border);font-size:12px;color:var(--muted)}
.sample-head b{color:var(--ink)}
.sample-head .copy-btn{color:var(--ink2);border-color:var(--border-strong)}.sample-head .copy-btn:hover{color:var(--ink);background:var(--hover)}
.sample-head .copy-btn.copied{color:var(--ok-ink);border-color:var(--ok-line)}
.sample-item pre{margin:0;color:var(--ink2)}
.callout{margin:14px 0 0;padding:11px 15px;border-radius:9px;background:var(--accent-soft);border:1px solid var(--accent-line);font-size:13.5px}
.callout-warn{background:var(--warn-soft);border-color:var(--warn-line);color:var(--warn-ink)}.callout-danger{background:var(--crit-soft);border-color:var(--crit-line);color:var(--crit-ink)}
.sec-head+.callout{margin-top:0}
footer{padding-top:14px;border-top:1px solid var(--border);color:var(--muted);font-size:12.5px}
@media (max-width:1080px){.topnav{display:none}}
@media (max-width:960px){.kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.findings-grid,.ai-grid,.split-grid{grid-template-columns:minmax(0,1fr)}}
@media (max-width:600px){main{padding:14px 12px 40px}.topbar-inner{padding:0 12px}.brand .status-chip{display:none}.masthead,.card{padding:16px}.kpi-grid,.meta-grid{grid-template-columns:minmax(0,1fr)}.search-input{min-width:0;width:100%}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
@media print{body{background:#fff;font-size:11.5px}.topbar,.copy-btn,.table-toolbar,#tip,.no-match,.js .js-only,.js .table-toolbar.js-only{display:none!important}[data-filter] tbody tr[hidden]{display:table-row!important}main{max-width:none;padding:0}.masthead,.card{box-shadow:none;border:0;padding:0 0 14px}.kpi-card,.kpi-secondary,.finding-card,.cmd-block,.step-item,.sample-item,.callout,figure,tr{break-inside:avoid}h2,h3,.sec-head{break-after:avoid}.tall{max-height:none}*{print-color-adjust:exact;-webkit-print-color-adjust:exact}}
`

// --- Script -------------------------------------------------------------------------------------

/**
 * Đổi sáng/tối, in, chép lệnh, lọc bảng lỗi, chú giải biểu đồ, tô mục đang đọc. Hằng số: không ghép
 * gì vào đây (xem đầu file). Sửa thì cập nhật `REPORT_SCRIPT_SHA256`.
 */
export const REPORT_SCRIPT = `(() => {
  const root = document.documentElement
  const all = (sel, from = document) => Array.from(from.querySelectorAll(sel))
  root.classList.add('js')

  const KEY = 'infra-report-theme'
  const theme = document.getElementById('theme')
  const setTheme = (dark) => {
    root.dataset.theme = dark ? 'dark' : 'light'
    theme.textContent = dark ? theme.dataset.light : theme.dataset.dark
  }
  let saved = null
  try { saved = localStorage.getItem(KEY) } catch {}
  setTheme(saved === 'dark')
  theme.addEventListener('click', () => {
    const dark = root.dataset.theme !== 'dark'
    setTheme(dark)
    try { localStorage.setItem(KEY, dark ? 'dark' : 'light') } catch {}
  })
  document.getElementById('print').addEventListener('click', () => window.print())

  all('[data-copy]').forEach((btn) => {
    const label = btn.textContent
    let timer = 0
    btn.addEventListener('click', async () => {
      const pre = btn.closest('.cmd-block, .sample-item').querySelector('pre')
      let ok = true
      try {
        await navigator.clipboard.writeText(pre.textContent)
      } catch {
        getSelection().selectAllChildren(pre)
        ok = document.execCommand('copy')
      }
      if (!ok) return
      btn.textContent = btn.dataset.done
      btn.classList.add('copied')
      clearTimeout(timer)
      timer = setTimeout(() => {
        btn.textContent = label
        btn.classList.remove('copied')
      }, 1600)
    })
  })

  all('[data-filter]').forEach((box) => {
    const pills = all('.pill-btn', box)
    const input = box.querySelector('input')
    const rows = all('tbody tr', box)
    const none = box.querySelector('.no-match')
    let level = ''
    const apply = () => {
      const q = input.value.trim().toLowerCase()
      let shown = 0
      rows.forEach((tr) => {
        tr.hidden = (level !== '' && tr.dataset.level !== level) || (q !== '' && !tr.textContent.toLowerCase().includes(q))
        if (!tr.hidden) shown++
      })
      none.hidden = shown > 0
    }
    pills.forEach((p) =>
      p.addEventListener('click', () => {
        level = p.dataset.level
        pills.forEach((x) => {
          x.classList.toggle('active', x === p)
          x.setAttribute('aria-pressed', String(x === p))
        })
        apply()
      })
    )
    input.addEventListener('input', apply)
  })

  const tip = document.getElementById('tip')
  all('svg g').forEach((g) => {
    const title = g.querySelector('title')
    if (!title) return
    const text = title.textContent
    title.remove()
    g.addEventListener('pointermove', (e) => {
      tip.textContent = text
      tip.hidden = false
      const left = e.clientX + 14 + tip.offsetWidth > innerWidth ? e.clientX - 14 - tip.offsetWidth : e.clientX + 14
      tip.style.left = Math.max(4, left) + 'px'
      tip.style.top = Math.max(4, e.clientY - tip.offsetHeight - 10) + 'px'
    })
    g.addEventListener('pointerleave', () => {
      tip.hidden = true
    })
  })

  const links = all('.topnav a')
  const seen = new IntersectionObserver(
    (entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) links.forEach((a) => a.classList.toggle('active', a.hash === '#' + en.target.id))
      })
    },
    { rootMargin: '-20% 0px -65% 0px' }
  )
  links.forEach((a) => seen.observe(document.getElementById(a.hash.slice(1))))
})()
`

/** SHA-256 (base64) của `REPORT_SCRIPT`: script DUY NHẤT mà CSP của báo cáo cho chạy. */
export const REPORT_SCRIPT_SHA256 = 'IxU+NbhAC+YjPIxY/SA+o9OFiSB2Q467jytGYKsR2Uc='

// --- Trang --------------------------------------------------------------------------------------

export function logReportDocToHtml(doc: LogReportDoc): string {
  const { ui } = doc
  const general = doc.sections.find((s) => s.id === 'general')
  const shown = doc.sections.filter((s) => s.id !== 'general')
  const nav = shown.map((s) => `<a href="#${s.id}">${h(s.nav ?? s.title ?? '')}${s.count ? `<span class="nav-count">${s.count}</span>` : ''}</a>`).join('')
  return `<!DOCTYPE html>
<html lang="${h(doc.lang)}" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${REPORT_SCRIPT_SHA256}'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex">
<title>${h(doc.title)}</title>
<style>${CSS}</style>
</head>
<body>
<nav class="topbar" aria-label="${h(doc.title)}"><div class="topbar-inner">
<div class="brand"><span class="pulse pulse-${doc.status ? SEV_CLASS[doc.status.severity] : 'info'}"></span><span class="brand-host">${h(doc.host)}</span>${doc.status ? statusChip(doc.status, doc.status.label) : ''}</div>
<div class="topnav">${nav}</div>
<div class="top-actions"><button type="button" class="btn js-only" id="theme" data-dark="${h(ui.dark)}" data-light="${h(ui.light)}">${h(ui.dark)}</button><button type="button" class="btn js-only" id="print">${h(ui.print)}</button></div>
</div></nav>
<main>
${htmlMasthead(doc, general)}
${shown.map((s) => htmlSection(s, ui)).join('\n')}
<footer>${h(doc.footer)}</footer>
</main>
<div id="tip" role="tooltip" hidden></div>
<script>${REPORT_SCRIPT}</script>
</body>
</html>
`
}
