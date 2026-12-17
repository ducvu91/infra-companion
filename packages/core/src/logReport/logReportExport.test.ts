import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, test } from 'vitest'
import {
  REDACTED,
  analyzeLogReport,
  buildLogReportFile,
  embedMarkdown,
  logReportFileName,
  markdownToHtml,
  mdCode,
  mdText,
  parseAccessOutput,
  parseErrorOutput,
  type LogReportDto,
  type LogReportExportInput
} from '@infra/shared'

/**
 * Xuất báo cáo Phân tích log. Chữ trong báo cáo đến từ LOG: ai gửi request cũng viết được vào đó,
 * nên phần lớn test ở đây là dữ liệu cố tình độc hại. IP/đường dẫn đều là dải tài liệu / tên mẫu.
 *
 * Dùng từ điển THẬT của app: khoá dịch truyền vào shared dưới dạng chuỗi nên TypeScript không bắt
 * được khoá gõ sai, và app thì lặng lẽ in ra tên khoá.
 */
type Dict = Record<string, string>
let dictionaries: Record<'vi' | 'en' | 'ja', Dict>
beforeAll(async () => {
  const path = resolve(__dirname, '../../../../apps/desktop/src/renderer/src/i18n/dict.ts')
  dictionaries = ((await import(/* @vite-ignore */ pathToFileURL(path).href)) as { dictionaries: typeof dictionaries }).dictionaries
})

const EVIL_PATH = '/<script>alert(1)</script>|![x](http://evil.example.net/x.png)`'
const EVIL_AGENT = '<img src=http://evil.example.net/a.gif> "quoted" \'single\''

function access() {
  const res = parseAccessOutput(
    [
      'H\t20261216120000\t20261215120000\t20261214120000\t10',
      'SF\t0\t/var/log/httpd/access_log\t1\t0',
      'F\t/var/log/httpd/access_log\t1000\t1000\t0',
      'S\t1000\t5000\t2\t20\t60\t0\t0\t0\t0\t0',
      'B\t202612161130\t600\t10\t50',
      'B\t202612160900\t400\t10\t10',
      'C\t200\t920',
      'C\t503\t60',
      'TI\t203.0.113.10\t900\t10\t60\t5',
      `TP\t0 ${EVIL_PATH}\t500\t0\t50`,
      'TP\t0 /reset?token=sample-token-value\t100\t0\t0',
      `TU\t300\t0\t${EVIL_AGENT}`,
      'END'
    ].join('\n')
  )
  if (!res.ok) throw new Error('fixture: ' + res.problem)
  return res.report
}

function dto(over: Partial<LogReportDto> = {}): LogReportDto {
  return {
    runId: 'run-1',
    hostId: 'host-1',
    range: '24h',
    accessPaths: ['/var/log/httpd/access_log'],
    errorPaths: [],
    access: { ok: true, report: access() },
    error: null,
    cancelled: false,
    startedAt: 1,
    finishedAt: new Date(2026, 11, 17, 10, 5).getTime(),
    ...over
  }
}

function errorReport(): LogReportDto['error'] {
  const res = parseErrorOutput(['H\t20261216120000\t20261215120000\t20261214120000\t10', 'SF\t0\t/var/log/httpd/error_log\t1\t0', 'F\t/var/log/httpd/error_log\t10\t10\t0', 'END'].join('\n'))
  if (!res.ok) throw new Error('fixture: ' + res.problem)
  const report = res.report
  return {
    ok: true,
    report: {
      ...report,
      total: 12,
      byLevel: { crit: 0, error: 12, warn: 0, info: 0 },
      signatures: [
        {
          sig: "Access denied for user 'app'@'#.#.#.#' (using password: YES)",
          count: 12,
          level: 'error',
          first: '20261216090000',
          last: '20261216110000',
          prev: 0,
          srcs: [0],
          example: "[php] Access denied for user 'app'@'203.0.113.11' (using password: YES) db_password=hunter2-sample </pre><script>x</script>"
        }
      ]
    }
  }
}

const input = (over: Partial<LogReportExportInput> = {}, lang: 'vi' | 'en' | 'ja' = 'en'): LogReportExportInput => {
  const d = over.dto ?? dto()
  return {
    dto: d,
    findings: analyzeLogReport(d),
    ai: null,
    hostLabel: 'app-01',
    appVersion: '9.9.9',
    lang,
    t: (key, params) => {
      const template = dictionaries[lang][key]
      if (template === undefined) throw new Error(`missing text: ${lang} ${key}`)
      return template.replace(/\{(\w+)\}/g, (_m, k: string) => {
        if (params?.[k] === undefined) throw new Error(`missing param: ${key} {${k}}`)
        return String(params[k])
      })
    },
    fmt: {
      n: (v) => v.toLocaleString('en-US'),
      pct: (a, b, digits = 2) => (b > 0 ? `${((a / b) * 100).toFixed(digits)}%` : '—'),
      delta: (now, prev) => (prev > 0 ? `${(((now - prev) / prev) * 100).toFixed(1)}%` : '—'),
      bytes: (v) => `${v} B`,
      time: () => '2026-12-17 10:05'
    },
    ...over
  }
}

const AI = ['## Cause', 'The backend is down. ![p](http://evil.example.net/p.png) <img src=x onerror=1>', '', '===FIX===', '1. Check the service', '```bash', 'systemctl status php-fpm'].join('\n')

describe('logReportExport — nội dung', () => {
  test.each(['vi', 'en', 'ja'] as const)('%s: đủ khoá dịch, đủ tham số, ở cả hai định dạng', (lang) => {
    const full = dto({ errorPaths: ['/var/log/httpd/error_log'], error: errorReport() })
    for (const format of ['md', 'html'] as const) {
      const { content } = buildLogReportFile(input({ dto: full, ai: AI }, lang), format)
      expect(content).not.toMatch(/\bla\.[a-z]+\./)
      expect(content).toContain('app-01')
      expect(content).toContain('203.0.113.10')
      expect(content).toContain('9.9.9')
      expect(content).toContain('systemctl status php-fpm')
    }
  })

  test('bất thường kèm việc nên làm và lệnh kiểm tra', () => {
    const { content } = buildLogReportFile(input(), 'md')
    const f = analyzeLogReport(dto()).find((x) => x.commands.length > 0)!
    expect(f).toBeDefined()
    expect(content).toContain(`**${dictionaries.en['la.recLabel']}** `)
    // Lệnh phải còn nguyên để dán chạy được: nằm trong khối mã, không bị thoát ký tự
    for (const c of f.commands) expect(content).toContain('```bash\n' + c.command + '\n```')
  })

  test('chưa hỏi AI thì không có mục AI', () => {
    const title = dictionaries.en['la.c.ai']!
    expect(buildLogReportFile(input(), 'md').content).not.toContain(title)
    expect(buildLogReportFile(input({ ai: AI }), 'md').content).toContain(title.replace(/[()]/g, (m) => m))
  })

  test('phần đọc lỗi vẫn ra báo cáo và nói rõ nguyên nhân, không ra file trống', () => {
    const broken = dto({ errorPaths: ['/var/log/httpd/error_log'], error: { ok: false, problem: 'unreadable' } })
    for (const format of ['md', 'html'] as const) expect(buildLogReportFile(input({ dto: broken }), format).content).toContain(dictionaries.en['la.problem.unreadable']!)
    const nothing = dto({ access: { ok: false, problem: 'exec', detail: 'bash: awk: command not found' } })
    expect(buildLogReportFile(input({ dto: nothing }), 'md').content).toContain('awk: command not found')
  })
})

describe('logReportExport — che bí mật', () => {
  test('token trong đường dẫn và mật khẩu trong dòng log mẫu bị che; "(using password: YES)" của MySQL thì giữ', () => {
    const full = dto({ errorPaths: ['/var/log/httpd/error_log'], error: errorReport() })
    for (const format of ['md', 'html'] as const) {
      const { content } = buildLogReportFile(input({ dto: full, ai: 'Seen in the log: password=hunter2-sample' }), format)
      expect(content).not.toContain('sample-token-value')
      expect(content).not.toContain('hunter2-sample')
      expect(content).toContain(REDACTED)
      expect(content).toContain('(using password: YES)')
    }
  })
})

describe('logReportExport — HTML không tin nội dung log', () => {
  test('không có script, ảnh, hay thuộc tính sự kiện nào sinh từ dữ liệu; không tải gì từ ngoài', () => {
    const full = dto({ errorPaths: ['/var/log/httpd/error_log'], error: errorReport() })
    const { content } = buildLogReportFile(input({ dto: full, ai: AI, hostLabel: '"><script>host</script>' }), 'html')
    expect(content).not.toMatch(/<script/i)
    expect(content).not.toMatch(/<img/i)
    expect(content).not.toMatch(/<[^>]*\son\w+=/i)
    expect(content).not.toMatch(/<(?:link|iframe|object|embed|form|base)\b/i)
    expect(content).not.toMatch(/\b(?:src|href)="(?!https?:\/\/)/i)
    expect(content).toContain("default-src 'none'")
    expect(content).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    // `</pre>` trong dòng log mẫu không đóng được khối
    expect(content).toContain('&lt;/pre&gt;&lt;script&gt;')
  })

  test('biểu đồ là SVG tĩnh, có bảng số liệu đi kèm', () => {
    const { content } = buildLogReportFile(input(), 'html')
    expect(content).toContain('<svg ')
    expect(content).toContain('16/12 11:30')
    expect(content).toMatch(/<td>16\/12 11:30<\/td><td class="num">600<\/td>/)
  })

  test('Markdown của AI: chỉ liên kết http(s), thẻ HTML và javascript: ra nguyên chữ', () => {
    const html = markdownToHtml('# T\n[a](javascript:alert(1)) [b](https://example.com/?a=1&b=2) **x <b>y</b>** `<i>`\n\n- one\n- two\n\n3. three', 4)
    expect(html).toContain('<h4>T</h4>')
    expect(html).not.toContain('href="javascript')
    expect(html).toContain('href="https://example.com/?a=1&amp;b=2"')
    expect(html).toContain('<strong>x &lt;b&gt;y&lt;/b&gt;</strong>')
    expect(html).toContain('<code>&lt;i&gt;</code>')
    expect(html).toContain('<ul><li>one</li><li>two</li></ul>')
    expect(html).toContain('<ol start="3"><li>three</li></ol>')
  })
})

describe('logReportExport — Markdown không tin nội dung log', () => {
  test('mỗi hàng bảng đủ số cột dù giá trị có dấu |, và đường dẫn nằm trong code span', () => {
    const { content } = buildLogReportFile(input(), 'md')
    const row = content.split('\n').find((l) => l.includes('alert(1)') && l.startsWith('|'))!
    const cells = row.split(/(?<!\\)\|/).slice(1, -1)
    expect(cells).toHaveLength(5)
    expect(cells[0]!.trim()).toMatch(/^`` .* ``$/) // giá trị có một backtick → rào hai backtick
  })

  test('ngoài khối code không còn ảnh hay thẻ HTML nào từ dữ liệu', () => {
    const { content } = buildLogReportFile(input({ ai: AI }), 'md')
    const outside = content
      .replace(/^(`{3,})[\s\S]*?^\1$/gm, '')
      .replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, '')
    expect(outside).not.toMatch(/(?<!\\)!\[/)
    expect(outside.replace(/<br>/g, '')).not.toMatch(/(?<!\\)<[a-z/!]/i)
  })

  test('mdText / mdCode', () => {
    expect(mdText('a*b [x](y) <img> c|d')).toBe('a\\*b \\[x\\](y) \\<img> c\\|d')
    expect(mdText('pm.max_children _x_')).toBe('pm.max_children \\_x\\_')
    expect(mdText('# not a heading')).toBe('\\# not a heading')
    expect(mdText('two\nlines')).toBe('two lines')
    expect(mdCode('a`b|c', true)).toBe('``a`b\\|c``')
    expect(mdCode('')).toBe('—')
    expect(mdCode('safe‮gnp.exe')).toBe('`safegnp.exe`') // ký tự đảo chiều chữ bị bỏ
  })

  test('câu trả lời AI: tiêu đề hạ bậc dưới mục của nó, khối code bỏ dở được đóng lại', () => {
    const out = embedMarkdown('# A\n## B\n```bash\n# giữ nguyên chú thích\n![k](u)', 3)
    expect(out).toBe('### A\n#### B\n```bash\n# giữ nguyên chú thích\n![k](u)\n```')
  })
})

describe('logReportFileName', () => {
  test('theo host + giờ chạy; ký tự Windows cấm bị thay', () => {
    const at = new Date(2026, 11, 17, 9, 5).getTime()
    expect(logReportFileName('app-01', at, 'html')).toBe('log-report_app-01_2026-12-17_09-05.html')
    expect(logReportFileName('Prod cluster: web/01', at, 'md')).toBe('log-report_Prod-cluster_-web_01_2026-12-17_09-05.md')
    expect(logReportFileName('...', at, 'md')).toBe('log-report_host_2026-12-17_09-05.md')
  })
})
