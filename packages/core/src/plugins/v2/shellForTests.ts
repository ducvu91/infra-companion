import { spawnSync } from 'node:child_process'

/**
 * Chỉ dùng trong test: tìm một `sh` thật để chạy lệnh mà app ghép cho script plugin. Chạy vitest từ
 * PowerShell thì PATH không có `sh` của Git Bash, nên thử thêm chỗ cài mặc định của Git for Windows
 * (bin\sh.exe tự nạp /usr/bin: base64, awk, nice, tail, sort, uniq).
 */
const SHELL_CANDIDATES = process.platform === 'win32' ? ['sh', 'C:\\Program Files\\Git\\bin\\sh.exe'] : ['sh']
const PROBE = 'echo aGk= | base64 -d | env a=1 nice -n 19 sh -s; echo x | awk "{print}"'

export interface ShellProbe {
  candidate: string
  ok: boolean
  /** Không có chương trình này (ENOENT): lý do DUY NHẤT được phép skip. */
  missing: boolean
  detail: string
}

function probe(candidate: string): ShellProbe {
  const res = spawnSync(candidate, ['-s'], { input: PROBE, encoding: 'utf8', timeout: 20_000 })
  const code = (res.error as NodeJS.ErrnoException | undefined)?.code ?? null
  return { candidate, ok: res.status === 0, missing: code === 'ENOENT', detail: `status=${res.status} error=${code} stderr=${(res.stderr ?? '').slice(0, 300)}` }
}

/**
 * Dò mọi ứng viên. Thử lại một lần: đã gặp lần dò hỏng thoáng qua khi cả bộ test chạy song song
 * trên Windows (ca chạy thật bị skip mà không ai biết). Đây là dò môi trường, không phải logic.
 */
export function probeShells(): { shell: string | undefined; probes: ShellProbe[] } {
  const probes = SHELL_CANDIDATES.map((candidate) => {
    const first = probe(candidate)
    return first.ok || first.missing ? first : probe(candidate)
  })
  return { shell: probes.find((p) => p.ok)?.candidate, probes }
}

/**
 * Lệnh đi vào sh qua STDIN, không qua `-c`: trên Windows, đối số của `-c` đi qua dòng lệnh Windows
 * và bị runtime MSYS bóc lại, gộp `\\` thành `\` — test sẽ đỏ vì đường vận chuyển chứ không vì lệnh.
 * SSH exec cũng đưa nguyên byte của lệnh tới shell bên kia, giống cách này.
 */
export function runInShell(shell: string, command: string, timeoutMs = 20_000): { stdout: string; stderr: string; status: number | null } {
  const res = spawnSync(shell, ['-s'], { input: command, encoding: 'utf8', timeout: timeoutMs })
  return { stdout: res.stdout ?? '', stderr: res.stderr ?? '', status: res.status }
}
