import { describe, expect, test } from 'vitest'
import { buildScriptCommand, scriptDigest, SCRIPT_ARG_VALUE_MAX, SCRIPT_MAX_BYTES } from './script'
import { probeShells, runInShell } from './shellForTests'

/** `sh` thật để chạy lệnh đã ghép (cách dò + lý do đưa lệnh qua stdin: shellForTests.ts). */
const { shell, probes } = probeShells()

function run(command: string): { stdout: string; status: number | null } {
  return runInShell(shell!, command)
}

const canRun = shell !== undefined

// Bỏ qua im lặng là "xanh mà không kiểm gì": trên CI (Linux/macOS có sẵn sh, runner Windows có
// Git Bash) thiếu sh thì phải đỏ để người ta thấy.
test.runIf(!!process.env.CI)('CI có sh để chạy thật lệnh đã ghép', () => {
  expect(shell).toBeDefined()
})

// Có sh trên máy mà chạy thử hỏng (hết giờ khi cả bộ test chạy song song, thiếu base64/awk…) thì
// cũng không được bỏ qua im lặng: đỏ kèm lý do. Chỉ "không có sh" (ENOENT) mới là lý do để skip.
test.runIf(!canRun && probes.some((p) => !p.missing))('sh có trên máy nhưng chạy thử không được', () => {
  expect.fail(probes.map((p) => `${p.candidate}: ${p.detail}`).join('\n'))
})

function ok(spec: Parameters<typeof buildScriptCommand>[0]): string {
  const res = buildScriptCommand(spec)
  if (!res.ok) throw new Error(res.error)
  return res.command
}

/** Giá trị cố tình khó: nháy đơn, nháy kép, $VAR, $(...), backtick, dấu \, ;, |, & và chữ Việt. */
const NASTY = `it's "x" $HOME $(id) \`id\` a\\nb \\ ; | & ổ đĩa`

describe('buildScriptCommand — hình dạng lệnh', () => {
  test('awk: base64 → awk -v … -f /dev/stdin, có nice', () => {
    const cmd = ok({ interpreter: 'awk', source: 'BEGIN { print hours }', vars: { hours: '24' } })
    expect(cmd).toMatch(/^echo [A-Za-z0-9+/=]+ \| base64 -d \| nice -n 19 awk -v hours='24' -f \/dev\/stdin$/)
  })

  test('sh: biến đi qua env, đối số sau --', () => {
    const cmd = ok({ interpreter: 'sh', source: 'echo "$1"', vars: { mode: 'fast' }, positional: ['a b'] })
    expect(cmd).toMatch(/^echo [A-Za-z0-9+/=]+ \| base64 -d \| env mode='fast' nice -n 19 sh -s -- 'a b'$/)
  })

  test('không có $(…), $?, heredoc — đi được qua host có login script', () => {
    // Giá trị không có nháy đơn → bóc từng cặp '…' là ra đúng phần nằm ngoài nháy
    const cmd = ok({ interpreter: 'sh', source: 'echo $(id) $? <<EOF\nx\nEOF', vars: { v: '$(id) $? <<EOF `id`' } })
    const outsideQuotes = cmd.replace(/'[^']*'/g, "''")
    expect(outsideQuotes).not.toMatch(/\$\(|\$\?|<</)
  })

  test('tham số sắp theo tên: cùng đầu vào luôn ra cùng một lệnh', () => {
    const a = ok({ interpreter: 'awk', source: 'BEGIN{}', vars: { zeta: '1', alpha: '2' } })
    const b = ok({ interpreter: 'awk', source: 'BEGIN{}', vars: { alpha: '2', zeta: '1' } })
    expect(a).toBe(b)
    expect(a.indexOf('alpha')).toBeLessThan(a.indexOf('zeta'))
  })

  test('không có biến thì sh không có env', () => {
    expect(ok({ interpreter: 'sh', source: 'true' })).not.toContain(' env ')
  })
})

describe('buildScriptCommand — từ chối', () => {
  const base = { interpreter: 'sh' as const, source: 'true' }
  test.each([
    ['tên viết hoa (đè PATH)', { ...base, vars: { PATH: '/tmp' } }],
    ['tên LD_PRELOAD', { ...base, vars: { LD_PRELOAD: 'x.so' } }],
    ['tên có dấu gạch', { ...base, vars: { 'a-b': '1' } }],
    ['tên bắt đầu bằng số', { ...base, vars: { '1a': '1' } }],
    ['giá trị xuống dòng', { ...base, vars: { a: 'x\ny' } }],
    ['giá trị có ESC', { ...base, vars: { a: '\u001b[2J' } }],
    ['đối số có CR', { ...base, positional: ['a\rb'] }],
    ['giá trị quá dài', { ...base, vars: { a: 'x'.repeat(SCRIPT_ARG_VALUE_MAX + 1) } }],
    ['tổng tham số quá lớn', { ...base, positional: Array.from({ length: 9 }, () => 'x'.repeat(SCRIPT_ARG_VALUE_MAX)) }],
    ['script rỗng', { interpreter: 'sh' as const, source: '   ' }],
    ['script có NUL', { interpreter: 'sh' as const, source: 'a\0b' }],
    ['script quá lớn', { interpreter: 'sh' as const, source: 'x'.repeat(SCRIPT_MAX_BYTES + 1) }],
    ['interpreter lạ', { interpreter: 'python' as unknown as 'sh', source: 'print(1)' }],
    ['giá trị không phải chuỗi', { ...base, vars: { a: 1 as unknown as string } }]
  ])('%s', (_name, spec) => {
    const res = buildScriptCommand(spec)
    expect(res.ok).toBe(false)
  })
})

describe.skipIf(!canRun)('buildScriptCommand — chạy thật trong sh', () => {
  test('awk nhận nguyên văn giá trị khó, kể cả dấu \\', () => {
    const cmd = ok({ interpreter: 'awk', source: 'BEGIN { printf "%s", v }', vars: { v: NASTY.replace(/\n/g, '') } })
    expect(run(cmd).stdout).toBe(NASTY.replace(/\n/g, ''))
  })

  test('sh nhận nguyên văn biến môi trường và đối số', () => {
    const value = NASTY.replace(/\n/g, '')
    const cmd = ok({ interpreter: 'sh', source: 'printf "%s|%s" "$v" "$1"', vars: { v: value }, positional: [value] })
    expect(run(cmd).stdout).toBe(`${value}|${value}`)
  })

  test('đối số bắt đầu bằng "-" không bị hiểu thành tuỳ chọn', () => {
    const cmd = ok({ interpreter: 'sh', source: 'printf "%s" "$1"', positional: ['-n'] })
    expect(run(cmd).stdout).toBe('-n')
  })

  test('script nhiều dòng, có chữ Việt, chạy đúng', () => {
    const cmd = ok({ interpreter: 'sh', source: 'a="ổ đĩa"\nprintf "%s" "$a"\n' })
    expect(run(cmd).stdout).toBe('ổ đĩa')
  })
})

describe('scriptDigest', () => {
  test('đổi một ký tự là đổi digest', () => {
    expect(scriptDigest('echo a')).toMatch(/^[0-9a-f]{64}$/)
    expect(scriptDigest('echo a')).not.toBe(scriptDigest('echo b'))
    expect(scriptDigest('echo a')).toBe(scriptDigest('echo a'))
  })
})
