import { createHash } from 'node:crypto'
import type { ScriptInterpreter } from './manifest'

/**
 * Ghép lệnh cho `hosts.runScript`: script nằm trong gói đã ký (người dùng đã thấy nó lúc cài),
 * plugin chỉ gửi TÊN script + tham số. Main đọc file rồi gọi hàm này. Plugin không có đường nào
 * đưa một chuỗi lệnh tự soạn xuống server bằng đường script (lệnh tự do thì đi `decideHostExec`).
 *
 *   awk: echo <b64> | base64 -d | nice -n 19 awk -v k='v' … -f /dev/stdin [-- 'file' …]
 *   sh:  echo <b64> | base64 -d | env k='v' … nice -n 19 sh -s [-- 'arg' …]
 *
 * Không dùng `$(...)`, `$?`, heredoc: mỗi hop của host có login script bọc thêm một lớp nháy và
 * bóc mất chúng. Base64 chỉ có [A-Za-z0-9+/=] nên đi qua mọi lớp nháy nguyên vẹn.
 */

export const SCRIPT_MAX_BYTES = 256 * 1024
export const SCRIPT_ARG_VALUE_MAX = 4096
export const SCRIPT_ARGS_TOTAL_MAX = 32 * 1024
const MAX_VARS = 32
const MAX_POSITIONAL = 64
/** Chữ thường: không đè được PATH, IFS, LD_PRELOAD, BASH_ENV, ENV… (đều viết hoa). */
const ARG_NAME_RE = /^[a-z][a-z0-9_]{0,31}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/

export interface ScriptRunSpec {
  interpreter: ScriptInterpreter
  source: string
  /** awk: `-v tên=giá trị`; sh: biến môi trường. */
  vars?: Record<string, string>
  /** awk: file đầu vào; sh: `$1 $2 …`. */
  positional?: string[]
}

export type ScriptCommandResult = { ok: true; command: string } | { ok: false; error: string }

function shq(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`
}

/** awk diễn giải escape trong giá trị `-v` (`\n`, `\t`, `\\`…) → nhân đôi `\` để awk nhận đúng giá trị gốc. */
function awkVarValue(value: string): string {
  return value.replaceAll('\\', '\\\\')
}

function checkValue(value: unknown, where: string): string | null {
  if (typeof value !== 'string') return `${where} phải là chuỗi`
  if (value.length > SCRIPT_ARG_VALUE_MAX) return `${where} dài quá ${SCRIPT_ARG_VALUE_MAX} ký tự`
  if (CONTROL_RE.test(value)) return `${where} có ký tự điều khiển (kể cả xuống dòng)`
  return null
}

export function buildScriptCommand(spec: ScriptRunSpec): ScriptCommandResult {
  if (spec.interpreter !== 'sh' && spec.interpreter !== 'awk') return { ok: false, error: 'interpreter không hỗ trợ' }
  if (typeof spec.source !== 'string' || spec.source.trim() === '') return { ok: false, error: 'script rỗng' }
  if (spec.source.includes('\0')) return { ok: false, error: 'script có ký tự NUL' }
  if (Buffer.byteLength(spec.source, 'utf8') > SCRIPT_MAX_BYTES) return { ok: false, error: `script lớn quá ${SCRIPT_MAX_BYTES / 1024} KiB` }

  const rawVars = spec.vars ?? {}
  if (typeof rawVars !== 'object' || rawVars === null || Array.isArray(rawVars)) return { ok: false, error: 'vars phải là object' }
  // Sắp theo tên → cùng tham số luôn ra cùng một lệnh (dễ đọc lại, dễ test)
  const vars = Object.entries(rawVars).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  if (vars.length > MAX_VARS) return { ok: false, error: `tối đa ${MAX_VARS} tham số có tên` }
  const positional = spec.positional ?? []
  if (!Array.isArray(positional) || positional.length > MAX_POSITIONAL) return { ok: false, error: `tối đa ${MAX_POSITIONAL} đối số` }

  let total = 0
  for (const [name, value] of vars) {
    if (!ARG_NAME_RE.test(name)) return { ok: false, error: `tên tham số "${name}" phải dạng chữ thường a-z, 0-9, "_"` }
    const bad = checkValue(value, `tham số "${name}"`)
    if (bad) return { ok: false, error: bad }
    total += name.length + value.length
  }
  for (const [i, value] of positional.entries()) {
    const bad = checkValue(value, `đối số thứ ${i + 1}`)
    if (bad) return { ok: false, error: bad }
    total += value.length
  }
  if (total > SCRIPT_ARGS_TOTAL_MAX) return { ok: false, error: `tổng tham số vượt ${SCRIPT_ARGS_TOTAL_MAX / 1024} KiB` }

  const b64 = Buffer.from(spec.source, 'utf8').toString('base64')
  const tail = positional.length > 0 ? ` -- ${positional.map(shq).join(' ')}` : ''
  if (spec.interpreter === 'awk') {
    const v = vars.map(([name, value]) => ` -v ${name}=${shq(awkVarValue(value))}`).join('')
    return { ok: true, command: `echo ${b64} | base64 -d | nice -n 19 awk${v} -f /dev/stdin${tail}` }
  }
  const env = vars.length > 0 ? `env ${vars.map(([name, value]) => `${name}=${shq(value)}`).join(' ')} ` : ''
  return { ok: true, command: `echo ${b64} | base64 -d | ${env}nice -n 19 sh -s${tail}` }
}

/** sha256 hex của nội dung script — ghi vào bản đồng ý, đổi nội dung là phải duyệt lại. */
export function scriptDigest(source: string): string {
  return createHash('sha256').update(source, 'utf8').digest('hex')
}
