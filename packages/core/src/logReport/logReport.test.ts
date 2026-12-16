import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  LOG_AWK_ACCESS,
  LOG_AWK_COMMON,
  LOG_AWK_ERROR,
  LOG_RULES,
  analyzeLogReport,
  KNOWN_ERRORS,
  logFindingCommand,
  bucketKeys,
  classifyLogFiles,
  cleanLogPath,
  defaultLogSelection,
  isPrivateIp,
  logPathsArg,
  logSourceOf,
  logReportBrief,
  logKeyToMs,
  logReportCommand,
  matchKnownError,
  overallSeverity,
  parseAccessOutput,
  parseErrorOutput,
  parseProgressEvent,
  applyProgressEvent,
  logProgressView,
  newRunProgress,
  signatureNeedle,
  type AccessReport,
  type ErrorReport,
  type ErrorSignature,
  type JavaException,
  type LogReportDto
} from '@infra/shared'

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')
const H = 'H\t20261216120000\t20261215120000\t20261214120000\t10'

function accessOut(rows: string[], end = true): string {
  return [H, 'SF\t0\t/var/log/httpd/access_log\t2\t0', 'F\t/var/log/httpd/access_log\t100\t90\t0', ...rows, ...(end ? ['END'] : [])].join('\n')
}

describe('logReportCommand', () => {
  it('passes the other part\'s files for sizing only when given', () => {
    const one = logReportCommand('access', ['/var/log/httpd/access_log'], '24h', b64)
    expect(one).not.toContain('xpaths')
    const two = logReportCommand('access', ['/var/log/httpd/access_log'], '24h', b64, ['/var/log/httpd/error_log', '/var/log/tomcat/catalina.*.log'])
    expect(two).toContain("-v xpaths='/var/log/httpd/error_log|/var/log/tomcat/catalina.*.log'")
  })
  it('ships the program as base64 so the command has no $, quotes or heredoc beyond the quoted path', () => {
    const cmd = logReportCommand('access', ['/var/log/httpd/access_log'], '24h', b64)
    expect(cmd.startsWith('echo ')).toBe(true)
    expect(cmd).not.toContain('$')
    expect(cmd).not.toContain('<<')
    expect(cmd).toContain("-v paths='/var/log/httpd/access_log'")
    expect(cmd).toContain('-v hours=24 -v step=10')
    expect(cmd).toContain('nice -n 19 awk')
    const encoded = cmd.split(' ')[1]!
    expect(Buffer.from(encoded, 'base64').toString('utf8')).toBe(LOG_AWK_COMMON + LOG_AWK_ACCESS)
  })

  it('uses the error program and range-specific step', () => {
    const cmd = logReportCommand('error', ['/var/log/nginx/error.log'], '7d', b64)
    expect(cmd).toContain('-v hours=168 -v step=60')
    expect(Buffer.from(cmd.split(' ')[1]!, 'base64').toString('utf8')).toBe(LOG_AWK_COMMON + LOG_AWK_ERROR)
  })

  it('refuses paths that would break the quoting inside the program', () => {
    expect(cleanLogPath('relative/access.log')).toBeNull()
    expect(cleanLogPath("/var/log/it's.log")).toBeNull()
    expect(cleanLogPath('/var/log/a\nb')).toBeNull()
    expect(cleanLogPath('/var/log/')).toBeNull()
    expect(cleanLogPath('  /var/log/httpd/access_log ')).toBe('/var/log/httpd/access_log')
    expect(() => logReportCommand('access', ["/x'y"], '1h', b64)).toThrow()
    // `|` separates sources and awk -v eats backslashes
    expect(cleanLogPath('/var/log/a|b')).toBeNull()
    expect(cleanLogPath('/var/log/a\\b')).toBeNull()
    // `*` is allowed: a family of dated Tomcat files
    expect(cleanLogPath('/var/log/tomcat/catalina.*.log')).toBe('/var/log/tomcat/catalina.*.log')
    // One bad path refuses the whole part instead of silently dropping it
    expect(() => logReportCommand('access', ['/var/log/httpd/access_log', 'bad'], '1h', b64)).toThrow()
  })

  it('joins several sources with | and leaves * outside the quotes in suggested commands', () => {
    const cmd = logReportCommand('access', ['/var/log/httpd/access_log', '/var/log/tomcat/localhost_access_log.*.txt'], '1h', b64)
    expect(cmd).toContain("-v paths='/var/log/httpd/access_log|/var/log/tomcat/localhost_access_log.*.txt'")
    expect(logPathsArg(['/var/log/httpd/access_log', '/var/log/tomcat/localhost_access_log.*.txt'])).toBe("'/var/log/httpd/access_log' '/var/log/tomcat/localhost_access_log.'*'.txt'")
  })

  it('awk sources stay inside the portable subset', () => {
    const all = LOG_AWK_COMMON + LOG_AWK_ACCESS + LOG_AWK_ERROR
    for (const banned of ['mktime', 'systime', 'asort', 'gensub', 'strftime', 'PROCINFO', '`']) expect(all).not.toContain(banned)
    // `%d` of mawk overflows at 2^31: counters are printed with %.0f
    expect(all).not.toMatch(/printf "[^"]*%d[^"]*", *(T|TB|PT|PB|LINES)\b/)
  })
})

describe('classifyLogFiles', () => {
  const out = [
    '/var/log/httpd/ssl_access_log',
    '/var/log/httpd/access_log',
    '/var/log/httpd/access_log-20261215',
    '/var/log/httpd/error_log',
    '/var/log/httpd/error_log.1.gz',
    '/var/log/nginx/access.log.2.gz',
    '/var/log/tomcat/catalina.out',
    '/var/log/tomcat/catalina.2026-12-15.log',
    '/var/log/tomcat/catalina.2026-12-16.log',
    '/var/log/tomcat/localhost.2026-12-16.log',
    '/var/log/tomcat/localhost_access_log.2026-12-16.txt',
    '/var/log/tomcat/localhost_access_log.2026-12-15.txt.gz',
    '/var/log/tomcat/manager.2026-12-16.log',
    '/var/log/messages',
    '/var/log/httpd/modsec_debug.log'
  ].join('\n')

  it('maps rotated files to their base and dated files to one * family per name', () => {
    expect(logSourceOf('/var/log/httpd/access_log-20261215')).toBe('/var/log/httpd/access_log')
    expect(logSourceOf('/var/log/nginx/error.log.1.gz')).toBe('/var/log/nginx/error.log')
    expect(logSourceOf('/var/log/tomcat/catalina.2026-12-16.log')).toBe('/var/log/tomcat/catalina.*.log')
    expect(logSourceOf('/var/log/tomcat/localhost_access_log.2026-12-15.txt.gz')).toBe('/var/log/tomcat/localhost_access_log.*.txt')
    expect(logSourceOf('/var/log/tomcat/catalina.out')).toBe('/var/log/tomcat/catalina.out')
  })

  it('splits access and error logs, web server first and Tomcat after', () => {
    const r = classifyLogFiles(out)
    expect(r.access).toEqual(['/var/log/httpd/access_log', '/var/log/nginx/access.log', '/var/log/httpd/ssl_access_log', '/var/log/tomcat/localhost_access_log.*.txt'])
    expect(r.error).toEqual([
      '/var/log/httpd/error_log',
      '/var/log/tomcat/catalina.*.log',
      '/var/log/tomcat/catalina.out',
      '/var/log/tomcat/localhost.*.log',
      '/var/log/tomcat/manager.*.log',
      '/var/log/messages'
    ])
  })

  it('pre-selects web access logs only (Tomcat behind them would double the count) and drops noisy error logs', () => {
    const sel = defaultLogSelection(classifyLogFiles(out))
    expect(sel.access).toEqual(['/var/log/httpd/access_log', '/var/log/nginx/access.log', '/var/log/httpd/ssl_access_log'])
    expect(sel.error).toEqual(['/var/log/httpd/error_log', '/var/log/tomcat/catalina.*.log', '/var/log/tomcat/catalina.out', '/var/log/tomcat/localhost.*.log'])
    // A Tomcat-only server: its access log is the only one, so it is selected
    expect(defaultLogSelection({ access: ['/opt/tomcat/logs/localhost_access_log.*.txt'], error: [] }).access).toEqual(['/opt/tomcat/logs/localhost_access_log.*.txt'])
  })
})

describe('bucketKeys', () => {
  it('covers the whole window including empty buckets', () => {
    const keys = bucketKeys({ now: '20261216120000', from: '20261215120000', prevFrom: '20261214120000', stepMin: 10 })
    expect(keys.length).toBe(145)
    expect(keys[0]).toBe('202612151200')
    expect(keys.at(-1)).toBe('202612161200')
  })
  it('floors an unaligned start', () => {
    const keys = bucketKeys({ now: '20261216120000', from: '20261216111234', prevFrom: '20261216102434', stepMin: 1 })
    expect(keys[0]).toBe('202612161112')
  })
})

describe('parseAccessOutput', () => {
  it('reads totals, previous period, buckets and top lists', () => {
    const res = parseAccessOutput(
      accessOut([
        'S\t1000\t5000000\t40\t60\t12\t3\t300\t250\t5',
        'SX\t1200\t7\t1\t30',
        'PV\t800\t40\t5\t4000000\t35',
        'PK\t202612160550\t153',
        'B\t202612160550\t300\t10\t9',
        'C\t200\t900',
        'C\t404\t60',
        'C\t500\t12',
        'M\tGET\t990',
        'TI\t203.0.113.10\t120\t3\t1\t2',
        'TN\t203.0.113.0/24\t500\t20',
        'TP\t0 /search\t400\t2\t9',
        'TE\t0 /search\t9\t400',
        'SR\t0\t1000\t40\t60\t5000000\t800\t5\t1200',
        'TU\tcurl/8.0\t50\t1',
        'TS\t/.env\t4\t1\tsecret',
        'TSI\t192.0.2.66\t4',
        'TL\t192.0.2.77\t40\t38',
        'T4\t192.0.2.66\t30',
        'P\t250000'
      ])
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const r = res.report
    expect(r.total).toBe(1000)
    expect(r.bytes).toBe(5_000_000)
    expect(r.linesRead).toBe(1200)
    expect(r.secretExposed).toBe(1)
    expect(r.prev.total).toBe(800)
    expect(r.peakMinute).toEqual({ key: '202612160550', count: 153 })
    expect(r.buckets.length).toBe(145)
    expect(r.buckets.find((b) => b.key === '202612160550')).toEqual({ key: '202612160550', total: 300, c4: 10, c5: 9 })
    expect(r.statusCodes[0]).toEqual({ code: '200', count: 900 })
    expect(r.topIps[0]).toEqual({ ip: '203.0.113.10', count: 120, c4: 3, c5: 1, c404: 2 })
    expect(r.topAgents[0]!.bot).toBe(true)
    expect(r.sensitive[0]).toEqual({ path: '/.env', count: 4, ok: 1, kind: 'secret' })
    expect(r.loginIps[0]!.fail).toBe(38)
    expect(r.topPaths[0]).toEqual({ src: 0, path: '/search', count: 400, c4: 2, c5: 9 })
    expect(r.errorPaths[0]).toEqual({ src: 0, path: '/search', c5: 9, count: 400 })
    expect(r.sources).toEqual([{ path: '/var/log/httpd/access_log', found: 2, old: 0, dirs: 0, lines: 1200, total: 1000, c4: 40, c5: 60, bytes: 5_000_000, prevTotal: 800, prevC5: 5 }])
    expect(r.files[0]!.src).toBe(0)
  })

  it('names the cause when there is no report', () => {
    expect(parseAccessOutput('')).toEqual({ ok: false, problem: 'empty-output' })
    expect(parseAccessOutput('E\tdate')).toEqual({ ok: false, problem: 'date' })
    expect(parseAccessOutput(`${H}\nE\tnofile`)).toEqual({ ok: false, problem: 'nofile' })
    expect(parseAccessOutput(`${H}\nSF\t0\t/a\t1\t0\nF\t/a\t-1\t0\t0\nEND`)).toEqual({ ok: false, problem: 'unreadable' })
    // Files exist but all are older than the window: an empty report, not "no file"
    const allOld = parseAccessOutput(`${H}\nSF\t0\t/a\t3\t3\nS\t0\t0\t0\t0\t0\t0\t0\t0\t0\t0\nEND`)
    expect(allOld.ok && allOld.report.total).toBe(0)
    expect(allOld.ok && allOld.report.sources[0]).toMatchObject({ found: 3, old: 3 })
    // Output cut off (connection dropped, cancelled) must not pass as a complete report
    expect(parseAccessOutput(accessOut(['S\t1\t1\t1\t0\t0\t0\t0\t0\t0'], false))).toEqual({ ok: false, problem: 'incomplete' })
  })
})

describe('parseErrorOutput', () => {
  it('dedupes signatures printed by several top lists and sorts by severity then count', () => {
    const out = [
      H,
      'ES\t40\t2\t30\t8\t0\t3\t50',
      'EP\t0\t10\t1\t0',
      'TG\tAH#: x\t30\terror\t20261216000000\t20261216110000\t10\t0\t[..] AH01071: x',
      'TG\tchild pid # exit signal Segmentation fault (#)\t2\tcrit\t20261216070000\t20261216071100\t0\t0,1\t[..] seg\twith tab',
      'TG\tAH#: x\t30\terror\t20261216000000\t20261216110000\t10\t0\t[..] AH01071: x',
      'TX\tjava.lang.NullPointerException\t7\t0\t20261216110000\t1\tjava.lang.NullPointerException: x',
      'TX\tjava.lang.NullPointerException\t7\t0\t20261216110000\t1\tjava.lang.NullPointerException: x',
      'TC\t203.0.113.9\t30',
      'END'
    ].join('\n')
    const res = parseErrorOutput(out)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.report.signatures.map((s) => s.level)).toEqual(['crit', 'error'])
    expect(res.report.signatures[0]!.example).toBe('[..] seg with tab')
    expect(res.report.byLevel.error).toBe(30)
    expect(res.report.prevByLevel.error).toBe(10)
    expect(res.report.continuation).toBe(3)
    expect(res.report.signatures[0]!.srcs).toEqual([0, 1])
    expect(res.report.exceptions).toEqual([{ cls: 'java.lang.NullPointerException', count: 7, prev: 0, last: '20261216110000', srcs: [1], example: 'java.lang.NullPointerException: x' }])
  })
})

describe('progress + helpers', () => {
  it('reads progress events only', () => {
    expect(parseProgressEvent('P\t250000\t1000\t5000')).toEqual({ t: 'lines', lines: 250000, read: 1000, readTotal: 5000 })
    expect(parseProgressEvent('PL\t3\t9000\t1\t100')).toEqual({ t: 'plan', files: 3, bytes: 9000, otherFiles: 1, otherBytes: 100 })
    expect(parseProgressEvent('PF\t2\t4000\t5000\t1\t/var/log/httpd/access_log-20261215.gz')).toEqual({
      t: 'file',
      index: 2,
      done: 4000,
      size: 5000,
      packed: true,
      name: '/var/log/httpd/access_log-20261215.gz'
    })
    expect(parseProgressEvent('PF\t4\t9000\t0\t0\t-')).toMatchObject({ t: 'file', index: 4, name: '' })
    expect(parseProgressEvent('P\t250000')).toBeNull()
    expect(parseProgressEvent('P\t-1\t0\t0')).toBeNull()
    expect(parseProgressEvent('Password:')).toBeNull()
  })
  it('detects private addresses', () => {
    expect(isPrivateIp('10.20.30.40')).toBe(true)
    expect(isPrivateIp('172.20.0.1')).toBe(true)
    expect(isPrivateIp('203.0.113.10')).toBe(false)
  })
  it('picks the longest digit-free part of a signature', () => {
    expect(signatureNeedle('AH#: child pid # exit signal Segmentation fault (#)')).toBe('exit signal Segmentation fault (')
  })
})

// --- Luật --------------------------------------------------------------------------------------

const WINDOW = { now: '20261216120000', from: '20261215120000', prevFrom: '20261214120000', stepMin: 10 }

function access(over: Partial<AccessReport> = {}): AccessReport {
  const buckets = bucketKeys(WINDOW).map((key) => ({ key, total: 100, c4: 2, c5: 0 }))
  return {
    window: WINDOW,
    files: [],
    sources: [],
    linesRead: 14_500,
    badLines: 0,
    total: 14_500,
    bytes: 1e9,
    uniqueIps: 900,
    c4: 300,
    c5: 10,
    staticHits: 5000,
    botHits: 1000,
    noUaHits: 20,
    noUaField: 0,
    sensitiveHits: 0,
    secretExposed: 0,
    loginPosts: 0,
    prev: { total: 14_000, c4: 290, c5: 9, bytes: 1e9, uniqueIps: 880 },
    peakMinute: null,
    buckets,
    statusCodes: [{ code: '200', count: 14_000 }],
    methods: [],
    topIps: [{ ip: '203.0.113.10', count: 300, c4: 1, c5: 0, c404: 1 }],
    topNets: [{ net: '203.0.113.0/24', count: 900, ips: 30 }],
    topPaths: [],
    errorPaths: [],
    topAgents: [],
    sensitive: [],
    sensitiveIps: [],
    loginIps: [],
    notFoundIps: [],
    ...over
  }
}

function dtoOf(
  a: AccessReport | null,
  e: ErrorReport | null = null,
  accessPaths = ['/var/log/httpd/access_log'],
  errorPaths = ['/var/log/httpd/error_log']
): Pick<LogReportDto, 'access' | 'error' | 'accessPaths' | 'errorPaths' | 'range'> {
  return { access: a ? { ok: true, report: a } : null, error: e ? { ok: true, report: e } : null, accessPaths, errorPaths, range: '24h' }
}

const kinds = (a: AccessReport | null, e: ErrorReport | null = null): string[] => analyzeLogReport(dtoOf(a, e)).map((f) => f.kind)

describe('analyzeLogReport — access', () => {
  it('a quiet day has no findings and an ok status', () => {
    const f = analyzeLogReport(dtoOf(access()))
    expect(f).toEqual([])
    expect(overallSeverity(f)).toBe('ok')
  })

  it('flags a traffic spike at the busiest bucket, only when it clears both the ratio and the floor', () => {
    const a = access()
    a.buckets[30] = { ...a.buckets[30]!, total: 900 }
    const f = analyzeLogReport(dtoOf(a)).find((x) => x.kind === 'spike')
    expect(f?.bucketKey).toBe(a.buckets[30]!.key)
    expect(f?.severity).toBe('warning')
    // Low-traffic log: 3× of 2 is noise
    const small = access({ buckets: bucketKeys(WINDOW).map((key, i) => ({ key, total: i === 5 ? 9 : 2, c4: 0, c5: 0 })) })
    expect(kinds(small)).not.toContain('spike')
  })

  it('grades the 5xx rate and needs a minimum count', () => {
    expect(analyzeLogReport(dtoOf(access({ c5: 200 }))).find((x) => x.kind === '5xx-rate')?.severity).toBe('warning')
    expect(analyzeLogReport(dtoOf(access({ c5: 1000 }))).find((x) => x.kind === '5xx-rate')?.severity).toBe('critical')
    expect(kinds(access({ total: 100, c5: 10, linesRead: 100 }))).not.toContain('5xx-rate')
  })

  it('treats one private IP carrying most traffic as a proxy, not an attacker', () => {
    const proxy = access({ topIps: [{ ip: '10.20.30.40', count: 13_000, c4: 0, c5: 0, c404: 0 }] })
    expect(kinds(proxy)).toContain('proxy-ip')
    expect(kinds(proxy)).not.toContain('ip-heavy')
    const heavy = access({ topIps: [{ ip: '198.51.100.7', count: 3000, c4: 0, c5: 0, c404: 0 }] })
    expect(kinds(heavy)).toContain('ip-heavy')
  })

  it('reports exposed secret files, probes, brute force and 404 scanners under security', () => {
    const a = access({
      sensitiveHits: 250,
      sensitive: [
        { path: '/wp-admin/', count: 200, ok: 50, kind: 'probe' },
        { path: '/.env', count: 50, ok: 1, kind: 'secret' }
      ],
      sensitiveIps: [{ ip: '192.0.2.66', count: 250 }],
      loginIps: [{ ip: '192.0.2.77', count: 40, fail: 38 }],
      notFoundIps: [{ ip: '192.0.2.66', count: 1200 }]
    })
    const f = analyzeLogReport(dtoOf(a))
    const sec = f.filter((x) => x.area === 'security').map((x) => x.kind)
    expect(sec).toEqual(expect.arrayContaining(['secret-exposed', 'probes', 'login-brute', 'scanner-404']))
    // A WordPress admin page answering 200 is normal: only SECRET files count as exposed
    expect(f.find((x) => x.kind === 'secret-exposed')?.params.path).toBe('/.env')
  })

  it('does not call a handful of logins brute force; needs rejections or a volume scaled to the window', () => {
    // An office behind NAT logging in 40 times a day with one typo is normal
    expect(kinds(access({ loginIps: [{ ip: '203.0.113.10', count: 40, fail: 1 }] }))).not.toContain('login-brute')
    expect(kinds(access({ loginIps: [{ ip: '203.0.113.10', count: 25, fail: 20 }] }))).toContain('login-brute')
    // Apps that answer 200 to a wrong password: only the volume shows it, and 24 h needs more than 1 h
    const hours = (logKeyToMs(WINDOW.now) - logKeyToMs(WINDOW.from)) / 3_600_000
    expect(kinds(access({ loginIps: [{ ip: '203.0.113.10', count: Math.floor(20 * hours) - 1, fail: 0 }] }))).not.toContain('login-brute')
    expect(kinds(access({ loginIps: [{ ip: '203.0.113.10', count: Math.ceil(20 * hours) + 1, fail: 0 }] }))).toContain('login-brute')
  })

  it('warns when most lines are not in a format the program understands', () => {
    expect(kinds(access({ linesRead: 1000, badLines: 900, total: 0 }))).toEqual(['format'])
  })

  it('compares with the previous period both ways', () => {
    expect(kinds(access({ prev: { total: 4000, c4: 0, c5: 0, bytes: 0, uniqueIps: 0 } }))).toContain('surge')
    expect(kinds(access({ prev: { total: 40_000, c4: 0, c5: 0, bytes: 0, uniqueIps: 0 } }))).toContain('drop')
  })

  it('does not call a log without a user-agent field "100% empty UA" (Tomcat common format)', () => {
    const tomcat = access({ noUaField: 14_000, noUaHits: 0, botHits: 0 })
    expect(kinds(tomcat)).not.toContain('no-ua')
    expect(kinds(tomcat)).not.toContain('bots')
    // Bots are counted against the lines that HAVE a user agent
    const mixed = access({ noUaField: 5000, botHits: 4000 })
    expect(analyzeLogReport(dtoOf(mixed)).find((x) => x.kind === 'bots')?.params.pct).toBe(42.1)
  })

  it('says so when web server and Tomcat access logs are added together', () => {
    const both = ['/var/log/httpd/access_log', '/var/log/tomcat/localhost_access_log.*.txt']
    const f = analyzeLogReport(dtoOf(access(), null, both)).find((x) => x.kind === 'mixed-tomcat')
    expect(f?.params.tomcat).toBe('localhost_access_log.*.txt')
    expect(kinds(access())).not.toContain('mixed-tomcat')
  })

  it('points a per-path command at the file the path came from', () => {
    const paths = ['/var/log/httpd/access_log', '/var/log/httpd/api_access.log']
    const a = access({ errorPaths: [{ src: 1, path: '/api/order', c5: 200, count: 400 }] })
    const f = analyzeLogReport(dtoOf(a, null, paths)).find((x) => x.kind === '5xx-path')!
    expect(f.params.file).toBe('api_access.log')
    expect(f.commands[0]!.command).toContain("'/var/log/httpd/api_access.log'")
    expect(f.commands[0]!.command).not.toContain("'/var/log/httpd/access_log'")
  })

  it('commands quote values taken from the log', () => {
    const a = access({ topIps: [{ ip: "198.51.100.7'x", count: 3000, c4: 0, c5: 0, c404: 0 }] })
    const cmd = analyzeLogReport(dtoOf(a)).find((x) => x.kind === 'ip-heavy')!.commands[0]!.command
    expect(cmd).toContain(`'198.51.100.7'\\''x '`)
  })
})

describe('KNOWN_ERRORS commands', () => {
  it('never follow symlinks while searching config dirs (/etc/httpd/logs points at the logs)', () => {
    const cmds = KNOWN_ERRORS.flatMap((k) => k.commands("'/var/log/httpd/error_log'").map((c) => c.command))
    expect(cmds.some((c) => c.includes('/etc/httpd'))).toBe(true)
    for (const c of cmds) expect(c, c).not.toMatch(/grep -[a-zA-Z]*R/)
  })
})

describe('logFindingCommand — the Run button rebuilds the command from the report', () => {
  const a = access({ topIps: [{ ip: '203.0.113.10', count: 3000, c4: 0, c5: 0, c404: 0 }] })
  const dto = dtoOf(a)
  const finding = analyzeLogReport(dto).find((x) => x.kind === 'ip-heavy')!

  it('returns exactly the command shown on the card', () => {
    expect(finding.commands.length).toBeGreaterThan(0)
    finding.commands.forEach((c, i) => expect(logFindingCommand(dto, finding.id, i)).toEqual(c))
  })

  it('refuses anything that is not one of the report\'s own commands', () => {
    expect(logFindingCommand(dto, 'no-such-finding', 0)).toBeNull()
    expect(logFindingCommand(dto, finding.id, finding.commands.length)).toBeNull()
    expect(logFindingCommand(dto, finding.id, -1)).toBeNull()
    expect(logFindingCommand(dto, finding.id, 0.5)).toBeNull()
    expect(logFindingCommand(dto, finding.id, Number.NaN)).toBeNull()
  })
})

function sig(over: Partial<ErrorSignature>): ErrorSignature {
  return { sig: 'x', count: 1, level: 'error', first: '20261216000000', last: '20261216010000', prev: 1, srcs: [0], example: '', ...over }
}

function errors(signatures: ErrorSignature[], over: Partial<ErrorReport> = {}): ErrorReport {
  return {
    window: WINDOW,
    files: [],
    sources: [],
    linesRead: 100,
    total: 100,
    byLevel: { crit: 0, error: 10, warn: 0, info: 0 },
    prevByLevel: { crit: 0, error: 10, warn: 0, info: 0 },
    continuation: 0,
    buckets: [],
    signatures,
    exceptions: [],
    clients: [],
    ...over
  }
}

describe('analyzeLogReport — error log', () => {
  it('maps known causes and merges signatures of the same cause', () => {
    const e = errors([
      sig({ sig: 'AH#: child pid # exit signal Segmentation fault (#)', level: 'crit', count: 12 }),
      sig({ sig: 'child pid # exit signal Segmentation fault', level: 'crit', count: 3, last: '20261216110000' }),
      sig({ sig: 'AH#: server reached MaxRequestWorkers setting', count: 1 }),
      sig({ sig: 'PHP Fatal error:  Allowed memory size of # bytes exhausted', level: 'crit', count: 1 })
    ])
    const f = analyzeLogReport(dtoOf(null, e))
    const seg = f.find((x) => x.kind === 'segfault')!
    expect(seg.params.count).toBe(15)
    expect(seg.severity).toBe('critical')
    expect(f.map((x) => x.kind)).toEqual(expect.arrayContaining(['max-workers', 'php-memory']))
    // Memory exhaustion is not reported a second time as a generic PHP fatal
    expect(f.map((x) => x.kind)).not.toContain('php-fatal')
    expect(f.map((x) => x.kind)).not.toContain('err-crit')
  })

  it('reports new error kinds and unexplained critical lines', () => {
    const e = errors([sig({ sig: 'something new happened', count: 8, prev: 0 }), sig({ sig: 'mystery crash', level: 'crit', count: 2 })])
    expect(kinds(null, e)).toEqual(expect.arrayContaining(['err-new', 'err-crit']))
  })

  it('matches by the example line when the normalised signature lost the keyword', () => {
    expect(matchKnownError(sig({ sig: 'AH#: x', example: '... No space left on device' }))?.id).toBe('disk-full')
  })

  it('reads Java exceptions: known causes merge in, noise is ignored, the rest becomes one finding', () => {
    const x = (cls: string, count: number, prev: number, example = `${cls}: x`): JavaException => ({ cls, count, prev, last: '20261216110000', srcs: [0], example })
    const e = errors([], {
      exceptions: [
        x('org.apache.catalina.connector.ClientAbortException', 900, 800, 'org.apache.catalina.connector.ClientAbortException: java.io.IOException: Broken pipe'),
        x('java.lang.NullPointerException', 40, 0),
        x('java.lang.OutOfMemoryError', 3, 0, 'java.lang.OutOfMemoryError: Java heap space'),
        x('org.apache.tomcat.dbcp.dbcp2.SQLException', 12, 2, 'java.sql.SQLException: Cannot get a connection, pool error Timeout waiting for idle object')
      ]
    })
    const f = analyzeLogReport(dtoOf(null, e, [], ['/var/log/tomcat/catalina.out']))
    expect(f.map((k) => k.kind)).toEqual(expect.arrayContaining(['oom', 'db-pool', 'java-exc']))
    const jx = f.find((k) => k.kind === 'java-exc')!
    // Broken pipes from clients that left are not "the" exception
    expect(jx.params.cls).toBe('NullPointerException')
    expect(jx.severity).toBe('warning')
    expect(jx.commands[0]!.command).toContain("'/var/log/tomcat/catalina.out'")
    // Few occurrences of a known-but-quiet exception do not raise anything
    expect(kinds(null, errors([], { exceptions: [x('java.lang.IllegalStateException', 3, 3)] }))).toEqual([])
  })

  it('flags an error surge against the previous period', () => {
    const e = errors([], { byLevel: { crit: 0, error: 300, warn: 0, info: 0 }, prevByLevel: { crit: 0, error: 20, warn: 0, info: 0 } })
    expect(kinds(null, e)).toContain('err-surge')
  })
})

describe('logReportBrief', () => {
  it('summarises numbers without raw access lines and stays small', () => {
    const a = access({ c5: 1000 })
    const text = logReportBrief(dtoOf(a), analyzeLogReport(dtoOf(a)))
    expect(text).toContain('Requests 14500')
    expect(text).toContain('5xx-rate')
    expect(text.length).toBeLessThanOrEqual(9000)
  })
})

// --- Chạy awk thật --------------------------------------------------------------------------------

// Windows: skipped by default (awk -v would eat the backslashes of a Windows path); INFRA_TEST_AWK=1
// runs it with the awk of Git Bash and forward-slash paths.
const forceAwk = process.env.INFRA_TEST_AWK === '1'
const hasAwk = (process.platform !== 'win32' || forceAwk) && spawnSync('awk', ['BEGIN { exit 0 }']).status === 0
const hasGzip = hasAwk && spawnSync('gzip', ['--version']).status === 0
// ls without --time-style (BSD ls of macOS CI, busybox): the program takes its names-only fallback, so
// no file is skipped as old by mtime and no size is known (progress bytes are 0)
// (asked through awk's own shell, the way the program calls ls)
const timedLs = hasAwk && spawnSync('awk', ['BEGIN { exit (system("ls -lLd --time-style=+%Y%m%d%H%M%S -- . >/dev/null 2>&1") != 0) }']).status === 0

describe.skipIf(!hasAwk)('awk programs on real files', () => {
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const p2 = (n: number): string => String(n).padStart(2, '0')
  // "now" of the run is passed in, so the test does not depend on GNU `date -d`
  const NOW = Date.UTC(2026, 11, 16, 12, 0, 0)
  const ts = (t: number): string => {
    const d = new Date(t)
    return `${p2(d.getUTCDate())}/${MON[d.getUTCMonth()]}/${d.getUTCFullYear()}:${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())} +0900`
  }
  const line = (t: number, ip: string, path: string, status: number, opts: { vhost?: boolean; method?: string; ua?: string } = {}): string =>
    `${opts.vhost ? 'www.example.com:443 ' : ''}${ip} - - [${ts(t)}] "${opts.method ?? 'GET'} ${path} HTTP/1.1" ${status} 1000 "-" "${opts.ua ?? 'Mozilla/5.0'}"`

  const touch = (file: string): void => utimesSync(file, new Date(NOW), new Date(NOW))

  function run(program: string, paths: string): string {
    const r = spawnSync('awk', ['-v', 'hours=24', '-v', 'step=10', '-v', `paths=${paths}`, '-v', 'now=20261216120000', '-v', 'from=20261215120000', '-v', 'pfrom=20261214120000', '-f', '/dev/stdin'], {
      input: LOG_AWK_COMMON + program,
      encoding: 'utf8'
    })
    expect(r.status).toBe(0)
    return r.stdout
  }

  function runWithStderr(program: string, paths: string, xpaths: string): { stdout: string; stderr: string } {
    const r = spawnSync(
      'awk',
      ['-v', 'hours=24', '-v', 'step=10', '-v', `paths=${paths}`, '-v', `xpaths=${xpaths}`, '-v', 'now=20261216120000', '-v', 'from=20261215120000', '-v', 'pfrom=20261214120000', '-f', '/dev/stdin'],
      { input: LOG_AWK_COMMON + program, encoding: 'utf8' }
    )
    expect(r.status).toBe(0)
    return { stdout: r.stdout, stderr: r.stderr }
  }

  it('aggregates current and previous period across a rotated gzip file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'la-')).replaceAll('\\', '/')
    try {
      const cur: string[] = []
      for (let i = 0; i < 100; i++) cur.push(line(NOW - 3600e3 + i * 1000, '203.0.113.10', '/search?q=1', i < 10 ? 500 : 200, { vhost: i % 2 === 0 }))
      cur.push(line(NOW - 600e3, '192.0.2.66', '/.env', 200))
      cur.push(line(NOW - 500e3, '192.0.2.77', '/account/login', 401, { method: 'POST', ua: 'curl/8.0' }))
      cur.push('not a log line')
      writeFileSync(`${dir}/access_log`, `${cur.join('\n')}\n`)
      const old = [line(NOW - 30 * 3600e3, '203.0.113.11', '/', 200), line(NOW - 50 * 3600e3, '203.0.113.11', '/', 200)]
      if (hasGzip) writeFileSync(`${dir}/access_log-20261215.gz`, gzipSync(`${old.join('\n')}\n`))
      // Older than the window: skipped by mtime without being opened
      writeFileSync(`${dir}/access_log-20261101`, `${line(NOW - 40 * 86400e3, '203.0.113.12', '/', 200)}\n`)
      utimesSync(`${dir}/access_log-20261101`, new Date('2026-11-01T00:00:00Z'), new Date('2026-11-01T00:00:00Z'))
      // mtime fixed inside the window: the program skips files older than it, and CI clocks vary
      touch(`${dir}/access_log`)
      if (hasGzip) touch(`${dir}/access_log-20261215.gz`)

      const res = parseAccessOutput(run(LOG_AWK_ACCESS, `${dir}/access_log`))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      const r = res.report
      expect(r.total).toBe(102)
      expect(r.c5).toBe(10)
      expect(r.c4).toBe(1)
      expect(r.badLines).toBe(1)
      expect(r.uniqueIps).toBe(3)
      expect(r.topIps[0]).toMatchObject({ ip: '203.0.113.10', count: 100, c5: 10 })
      expect(r.topPaths[0]).toMatchObject({ src: 0, path: '/search', count: 100 })
      expect(r.sources[0]).toMatchObject({ total: 102, c5: 10, found: hasGzip ? 3 : 2, old: timedLs ? 1 : 0 })
      expect(r.secretExposed).toBe(1)
      expect(r.loginIps[0]).toMatchObject({ ip: '192.0.2.77', count: 1, fail: 1 })
      if (hasGzip) expect(r.prev.total).toBe(1)
      expect(r.buckets.reduce((n, b) => n + b.total, 0)).toBe(102)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads several error log formats and groups by signature', () => {
    const dir = mkdtempSync(join(tmpdir(), 'la-')).replaceAll('\\', '/')
    try {
      const lines = [
        '[Wed Dec 16 07:00:00.123456 2026] [core:notice] [pid 1] AH00052: child pid 4242 exit signal Segmentation fault (11)',
        '[Wed Dec 16 07:05:00.123456 2026] [core:notice] [pid 2] AH00052: child pid 4243 exit signal Segmentation fault (11)',
        '2026/12/16 10:00:00 [error] 1234#0: *5000 upstream timed out (110: Connection timed out) while reading response header from upstream, client: 203.0.113.9, server: example.com',
        '[16-Dec-2026 10:00:00 UTC] PHP Fatal error:  Allowed memory size of 134217728 bytes exhausted',
        'Stack trace:',
        '16-Dec-2026 11:00:00.123 SEVERE [main] org.example.Startup java.lang.OutOfMemoryError: Java heap space',
        '[Mon Dec 14 13:00:00.000000 2026] [proxy_fcgi:error] [pid 3] AH01071: old error in the previous period'
      ]
      writeFileSync(`${dir}/error_log`, `${lines.join('\n')}\n`)
      touch(`${dir}/error_log`)
      const res = parseErrorOutput(run(LOG_AWK_ERROR, `${dir}/error_log`))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      const r = res.report
      expect(r.total).toBe(5)
      expect(r.continuation).toBe(1)
      expect(r.prevByLevel.error).toBe(1)
      const seg = r.signatures.find((s) => s.sig.includes('Segmentation'))!
      expect(seg).toMatchObject({ count: 2, level: 'crit', first: '20261216070000', last: '20261216070500' })
      const f = analyzeLogReport({ access: null, error: res, accessPaths: [], errorPaths: [`${dir}/error_log`] }).map((x) => x.kind)
      expect(f).toEqual(expect.arrayContaining(['segfault', 'upstream-timeout', 'php-memory', 'oom']))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads several sources at once, a dated * family and a Tomcat log without user agents', () => {
    const dir = mkdtempSync(join(tmpdir(), 'la-')).replaceAll('\\', '/')
    try {
      writeFileSync(`${dir}/access_log`, `${[line(NOW - 600e3, '203.0.113.10', '/', 200), line(NOW - 500e3, '203.0.113.10', '/', 500)].join('\n')}\n`)
      // Tomcat AccessLogValve "common": no referer, no user agent
      const tc = (t: number, path: string, st: number): string => `127.0.0.1 - - [${ts(t)}] "GET ${path} HTTP/1.1" ${st} 512`
      writeFileSync(`${dir}/localhost_access_log.2026-12-16.txt`, `${[tc(NOW - 400e3, '/', 200), tc(NOW - 300e3, '/', 200), tc(NOW - 200e3, '/api', 503)].join('\n')}\n`)
      writeFileSync(`${dir}/localhost_access_log.2026-12-15.txt`, `${tc(NOW - 30 * 3600e3, '/', 200)}\n`)
      for (const f of ['access_log', 'localhost_access_log.2026-12-16.txt', 'localhost_access_log.2026-12-15.txt']) touch(`${dir}/${f}`)
      const res = parseAccessOutput(run(LOG_AWK_ACCESS, [`${dir}/access_log`, `${dir}/localhost_access_log.*.txt`, `${dir}/missing_log`].join('|')))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      const r = res.report
      expect(r.total).toBe(5)
      expect(r.sources.map((s) => [s.found, s.total, s.c5, s.prevTotal])).toEqual([
        [1, 2, 1, 0],
        [2, 3, 1, 1],
        [0, 0, 0, 0]
      ])
      // "/" of the web server and "/" of Tomcat stay two rows
      expect(r.topPaths.filter((p) => p.path === '/').map((p) => [p.src, p.count])).toEqual(expect.arrayContaining([[0, 2], [1, 2]]))
      expect(r.noUaField).toBe(3)
      expect(r.noUaHits).toBe(0)
      expect(r.files.every((f) => f.src === 0 || f.src === 1)).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads Tomcat catalina.out: one-line and two-line JUL formats, and Java exceptions under them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'la-')).replaceAll('\\', '/')
    try {
      const lines = [
        '16-Dec-2026 10:00:00.123 SEVERE [http-nio-8080-exec-1] org.apache.catalina.core.StandardWrapperValve.invoke Servlet.service() for servlet [app] threw exception',
        'java.lang.NullPointerException: Cannot invoke "String.length()"',
        '\tat com.example.web.OrderController.show(OrderController.java:42)',
        'Caused by: java.sql.SQLException: Cannot get a connection, pool error Timeout waiting for idle object',
        '\t... 12 more',
        '16-Dec-2026 10:05:00.000 WARNING [main] org.apache.catalina.startup.Catalina.load Something odd',
        '16-Dec-2026 10:06:00.000 INFO [main] org.apache.catalina.startup.Catalina.start Server startup in 1234 ms',
        'Dec 16, 2026 11:30:00 AM org.apache.catalina.core.StandardContext startInternal',
        'SEVERE: One or more listeners failed to start',
        'Dec 14, 2026 1:00:00 PM org.apache.catalina.core.StandardContext startInternal',
        'SEVERE: One or more listeners failed to start',
        'java.lang.NullPointerException'
      ]
      writeFileSync(`${dir}/catalina.out`, `${lines.join('\n')}\n`)
      touch(`${dir}/catalina.out`)
      const res = parseErrorOutput(run(LOG_AWK_ERROR, `${dir}/catalina.out`))
      expect(res.ok).toBe(true)
      if (!res.ok) return
      const r = res.report
      // SEVERE is an error, not a crash
      expect(r.byLevel).toEqual({ crit: 0, error: 2, warn: 1, info: 1 })
      expect(r.prevByLevel.error).toBe(1)
      const jul = r.signatures.find((s) => s.sig.includes('listeners failed'))!
      expect(jul).toMatchObject({ count: 1, level: 'error', first: '20261216113000', prev: 1 })
      const npe = r.exceptions.find((x) => x.cls === 'java.lang.NullPointerException')!
      expect(npe).toMatchObject({ count: 1, prev: 1, last: '20261216100000', srcs: [0] })
      expect(r.exceptions.find((x) => x.cls === 'java.sql.SQLException')?.count).toBe(1)
      const f = analyzeLogReport({ access: null, error: res, accessPaths: [], errorPaths: [`${dir}/catalina.out`] }).map((x) => x.kind)
      expect(f).toContain('db-pool')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports progress on stderr: sizes of both parts, each file, and a source that is a directory', () => {
    const dir = mkdtempSync(join(tmpdir(), 'la-')).replaceAll('\\', '/')
    try {
      writeFileSync(`${dir}/access_log`, `${[line(NOW - 600e3, '203.0.113.10', '/', 200), line(NOW - 500e3, '203.0.113.10', '/', 500)].join('\n')}\n`)
      if (hasGzip) writeFileSync(`${dir}/access_log-20261215.gz`, gzipSync(`${line(NOW - 30 * 3600e3, '203.0.113.11', '/', 200)}\n`))
      writeFileSync(`${dir}/error_log`, '[Wed Dec 16 07:00:00.123456 2026] [core:error] [pid 1] AH00000: boom\n')
      mkdirSync(`${dir}/tomcat9`)
      for (const f of ['access_log', 'error_log', ...(hasGzip ? ['access_log-20261215.gz'] : [])]) touch(`${dir}/${f}`)
      const accessFiles = ['access_log', ...(hasGzip ? ['access_log-20261215.gz'] : [])]
      const bytes = timedLs ? accessFiles.reduce((n, f) => n + statSync(`${dir}/${f}`).size, 0) : 0
      const errBytes = timedLs ? statSync(`${dir}/error_log`).size : 0

      const out = runWithStderr(LOG_AWK_ACCESS, [`${dir}/access_log`, `${dir}/tomcat*`].join('|'), `${dir}/error_log`)
      const evs = out.stderr.split('\n').map(parseProgressEvent).filter((e) => e !== null)
      expect(evs.find((e) => e.t === 'plan')).toEqual({ t: 'plan', files: accessFiles.length, bytes, otherFiles: timedLs ? 1 : 0, otherBytes: errBytes })
      const files = evs.filter((e) => e.t === 'file')
      expect(files.map((e) => e.index)).toEqual(accessFiles.map((_, i) => i + 1).concat(accessFiles.length + 1))
      expect(files.at(-1)).toMatchObject({ done: bytes, name: '' })
      if (hasGzip) expect(files.find((e) => e.name.endsWith('.gz'))).toMatchObject({ packed: true })

      // The directory is not read, but the report can say why nothing was found
      const res = parseAccessOutput(out.stdout)
      expect(res.ok && res.report.sources[1]).toMatchObject({ found: 0, dirs: 1 })

      // What the waiting screen shows after the access part: all access files read, the error log still to come
      let p = newRunProgress(['access', 'error'])
      for (const e of evs) p = applyProgressEvent(p, 'access', e, NOW)
      expect(logProgressView(p, NOW + 5000)).toMatchObject({ stage: 'read', fileNo: accessFiles.length, fileTotal: accessFiles.length + (timedLs ? 1 : 0), bytesTotal: bytes + errBytes })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('LOG_RULES', () => {
  it('keeps the warning thresholds below the critical ones', () => {
    expect(LOG_RULES.err5Warn).toBeLessThan(LOG_RULES.err5Crit)
    expect(LOG_RULES.botInfo).toBeLessThan(LOG_RULES.botWarn)
    expect(LOG_RULES.surgeRatio).toBeLessThan(LOG_RULES.surgeWarnRatio)
  })
})
