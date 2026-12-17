import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, test } from 'vitest'
import {
  REDACTED,
  REPORT_SCRIPT,
  REPORT_SCRIPT_SHA256,
  analyzeLogReport,
  buildLogReportFile,
  embedMarkdown,
  logReportFileName,
  markdownToHtml,
  mdCode,
  mdText,
  parseAccessOutput,
  parseErrorOutput,
  splitFixSteps,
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

/** Bỏ script cố định của báo cáo: phần còn lại là thứ dựng từ dữ liệu. */
function withoutScript(html: string): string {
  const tag = `<script>${REPORT_SCRIPT}</script>`
  expect(html.split(tag)).toHaveLength(2)
  return html.replace(tag, '')
}

describe('logReportExport — HTML không tin nội dung log', () => {
  test('CSP chỉ cho chạy đúng script của báo cáo, nhận ra bằng mã băm', () => {
    // Đỏ ở đây = vừa sửa REPORT_SCRIPT: chép mã "Received" vào REPORT_SCRIPT_SHA256. Không sửa thì
    // trình duyệt chặn script, mọi nút của báo cáo biến mất mà không báo gì.
    expect(createHash('sha256').update(REPORT_SCRIPT, 'utf8').digest('base64')).toBe(REPORT_SCRIPT_SHA256)
    const { content } = buildLogReportFile(input(), 'html')
    const csp = /Content-Security-Policy" content="([^"]+)"/.exec(content)![1]!
    expect(csp).toContain(`script-src 'sha256-${REPORT_SCRIPT_SHA256}';`)
    expect(csp.replace(/style-src[^;]+;/, '')).not.toContain('unsafe-inline')
  })

  test('script là hằng số: không đổi theo ngôn ngữ hay dữ liệu, không ghép HTML từ chữ', () => {
    for (const lang of ['vi', 'en', 'ja'] as const) withoutScript(buildLogReportFile(input({}, lang), 'html').content)
    expect(REPORT_SCRIPT).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|<\/script/i)
  })

  test('không có script, ảnh, hay thuộc tính sự kiện nào sinh từ dữ liệu; không tải gì từ ngoài', () => {
    const full = dto({ errorPaths: ['/var/log/httpd/error_log'], error: errorReport() })
    const content = withoutScript(buildLogReportFile(input({ dto: full, ai: AI, hostLabel: '"><script>host</script>' }), 'html').content)
    expect(content).not.toMatch(/<script/i)
    expect(content).not.toMatch(/<img/i)
    expect(content).not.toMatch(/<[^>]*\son\w+=/i)
    expect(content).not.toMatch(/<(?:link|iframe|object|embed|form|base)\b/i)
    expect(content).not.toMatch(/\b(?:src|href)="(?!https?:\/\/|#[a-z]+")/i)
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

describe('logReportExport — bố cục bản HTML', () => {
  const full = (): LogReportDto => dto({ errorPaths: ['/var/log/httpd/error_log'], error: errorReport() })
  const html = (over: Partial<LogReportExportInput> = {}): string => withoutScript(buildLogReportFile(input({ dto: full(), ...over }), 'html').content)

  test('mỗi mục trên thanh điều hướng trỏ tới một phần có thật, lỗi đứng trước lưu lượng', () => {
    const content = html({ ai: AI })
    const links = [...content.matchAll(/<a href="#(\w+)"/g)].map((m) => m[1])
    expect(links).toEqual(['summary', 'findings', 'ai', 'errors', 'access'])
    for (const id of links) expect(content.split(`<section class="card" id="${id}">`)).toHaveLength(2)
  })

  test('bảng lỗi lọc được theo mức; lỗi không có ở kỳ trước mang nhãn "mới"', () => {
    const content = html()
    expect(content).toContain('<tr data-level="error">')
    expect(content).toContain(`data-level="error" aria-pressed="false">${dictionaries.en['la.level.error']} (1)</button>`)
    expect(content).not.toContain('data-level="crit"') // không có lỗi mức đó thì không có nút
    expect(content).toContain(`<span class="delta delta-new">${dictionaries.en['la.new']}</span>`)
  })

  test('bất thường kết thúc bằng dòng log: câu số liệu và dòng log tách riêng, Markdown giữ nguyên câu', () => {
    const f = analyzeLogReport(full()).find((x) => typeof x.params.sig === 'string')!
    expect(f).toBeDefined()
    expect(html()).toMatch(/<div class="finding-sig">[^<]*Access denied for user/)
    expect(html()).not.toContain('\u0001')
    expect(buildLogReportFile(input({ dto: full() }), 'md').content).toMatch(/: Access denied for user/)
  })

  test('access log trống: nói rõ lý do, không vẽ biểu đồ và bảng rỗng', () => {
    const blank = access()
    const none = dto({
      access: { ok: true, report: { ...blank, total: 0, c4: 0, c5: 0, uniqueIps: 0, bytes: 0, buckets: blank.buckets.map((b) => ({ ...b, total: 0, c4: 0, c5: 0 })), statusCodes: [], topIps: [], topPaths: [], topAgents: [], errorPaths: [], sensitive: [], sensitiveIps: [], loginIps: [] } }
    })
    for (const format of ['md', 'html'] as const) {
      const { content } = buildLogReportFile(input({ dto: none }), format)
      expect(content).toContain(dictionaries.en['la.x.noAccess']!.slice(0, 40))
      expect(content).not.toContain(dictionaries.en['la.c.topIps']!)
      expect(content).not.toContain('<svg')
    }
  })

  test('cột chỉ để nhìn (số thứ tự, thanh) không vào Markdown', () => {
    const e = full().error!
    if (!e.ok) throw new Error('fixture')
    const d = dto({ errorPaths: ['/var/log/httpd/error_log'], error: { ok: true, report: { ...e.report, clients: [{ ip: '203.0.113.11', count: 8 }, { ip: '203.0.113.12', count: 2 }] } } })
    expect(buildLogReportFile(input({ dto: d }), 'md').content).toContain(`| IP | ${dictionaries.en['la.e.times']} |\n|---|---:|\n| \`203.0.113.11\` | 8 |`)
    const content = buildLogReportFile(input({ dto: d }), 'html').content
    expect(content).toContain('style="width:100.0%"')
    expect(content).toContain('style="width:25.0%"')
  })
})

describe('splitFixSteps — hướng dẫn khắc phục của AI', () => {
  const steps = (text: string): ReturnType<typeof splitFixSteps> => splitFixSteps(text).filter((p) => p.kind === 'step')

  test('mỗi bước giữ khối lệnh và danh sách con của nó', () => {
    const parts = splitFixSteps(['Làm theo thứ tự:', '', '1. Xem log', '   ```sh', '   tail -n 20 /var/log/httpd/error_log', '   1. không phải bước', '   ```', '   1. ý con', '2. **Xem cấu hình**', '', '```sh', 'httpd -S', '```'].join('\n'))
    expect(parts).toEqual([
      { kind: 'text', text: 'Làm theo thứ tự:' },
      { kind: 'step', n: 1, text: 'Xem log\n```sh\ntail -n 20 /var/log/httpd/error_log\n1. không phải bước\n```\n1. ý con', role: 'check' },
      { kind: 'step', n: 2, text: '**Xem cấu hình**\n\n```sh\nhttpd -S\n```', role: 'check' }
    ])
  })

  test('⚠️ của AI thành nhãn "có thay đổi" và không in lại trong câu', () => {
    expect(steps('1. ⚠️ Reload PHP-FPM')).toEqual([{ kind: 'step', n: 1, text: 'Reload PHP-FPM', role: 'change' }])
    expect(steps('1. **⚠️ Reload** PHP-FPM')[0]).toMatchObject({ text: '**Reload** PHP-FPM', role: 'change' })
  })

  test('không có lệnh và không có dấu thì không đoán là bước gì', () => {
    expect(steps('1. Hỏi nhóm ứng dụng xem vừa deploy gì')[0]).toMatchObject({ role: null })
  })

  test.each([
    'systemctl restart httpd',
    'sudo systemctl reload php-fpm',
    'nginx -s reload',
    "sed -i 's/a/b/' /etc/php.ini",
    'echo 1 > /proc/sys/kernel/yama/ptrace_scope',
    'cat a >> /etc/hosts',
    'rm -f /var/log/old.log',
    'mysql -e "SET GLOBAL max_connections = 500"',
    'kill -9 123',
    'dnf update httpd'
  ])('AI quên đánh dấu vẫn nhận ra lệnh đổi server: %s', (cmd) => {
    expect(steps(`1. Kiểm tra\n\`\`\`sh\n${cmd}\n\`\`\``)[0]).toMatchObject({ role: 'change' })
  })

  test.each([
    'httpd -S 2>/dev/null; grep -rn "CustomLog" /etc/httpd/conf*',
    'systemctl status php-fpm --no-pager | tail -n 20',
    'systemctl cat php-fpm | grep -Ei "Capability|SystemCall"',
    "awk '$9 >= 500 && $9 > 499 {print $1}' /var/log/httpd/access_log | sort | uniq -c",
    "sed -n '1,20p' /etc/php-fpm.d/www.conf",
    'journalctl -u httpd --since "24 hours ago" | grep -i segfault > /dev/null',
    'mysql -e "SHOW PROCESSLIST"',
    '# restart sau khi xem: systemctl restart httpd\ntop -bn1'
  ])('lệnh chỉ đọc không bị gắn nhãn thay đổi: %s', (cmd) => {
    expect(steps(`1. Kiểm tra\n\`\`\`sh\n${cmd}\n\`\`\``)[0]).toMatchObject({ role: 'check' })
  })

  test('mọi bước cùng số "1." thì tự đếm lại; không có bước nào thì trả nguyên đoạn', () => {
    expect(steps('1. a\n1. b\n1. c').map((p) => p.kind === 'step' && p.n)).toEqual([1, 2, 3])
    expect(steps('2. a\n4. b').map((p) => p.kind === 'step' && p.n)).toEqual([2, 4])
    expect(splitFixSteps('### Việc cần làm\nXem log')).toEqual([{ kind: 'text', text: '### Việc cần làm\nXem log' }])
    expect(splitFixSteps('')).toEqual([])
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
