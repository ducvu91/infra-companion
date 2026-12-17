import { ipcMain, type WebContents } from 'electron'
import { listSerialPorts, testSshLogin, testTcpPort, type ChainEndpoint, type ConnectionTestOutcome } from '@infra/core'
import { IPC, type HostInput, type HostTestResult } from '@infra/shared'
import { ConnectCancelledError, makeHostKeyVerifier, toChainEndpoint } from './connection'
import { getVault, touchActivity } from './vault'

/**
 * Nút "Thử kết nối" trong hộp Thêm / Sửa host: nối bằng thông tin ĐANG GÕ, chưa cần lưu. Đi đúng
 * đường của phiên thật (kế thừa nhóm, jump host, hỏi host key lần đầu, hỏi mật khẩu còn thiếu) rồi
 * đóng ngay. Không ghi host vào vault, không mở shell, không chạy lệnh nào trên server.
 *
 * Login script KHÔNG được thử: nó chỉ chạy được trong shell tương tác (su/sudo hỏi mật khẩu). Kết
 * quả trả kèm số bước để UI nói rõ phần đó chưa kiểm.
 */
async function testHost(sender: WebContents, input: HostInput): Promise<HostTestResult> {
  touchActivity()
  const protocol = input.protocol ?? 'ssh'
  const base = { via: [] as string[], loginSteps: 0 }

  if (protocol === 'serial') {
    const wanted = input.hostname.trim().toLowerCase()
    const started = Date.now()
    const found = (await listSerialPorts()).some((p) => p.path.toLowerCase() === wanted)
    const ms = Date.now() - started
    return found ? { ok: true, kind: 'serial', ms, ...base } : { ok: false, kind: 'serial', ms, ...base, error: { code: 'no-port', at: input.hostname.trim() } }
  }

  const kind = protocol === 'ssh' ? 'login' : 'port'
  try {
    // Telnet nối thẳng (không có jump host trong form), không cần đụng tới vault
    if (protocol === 'telnet') {
      return finish(kind, base, await testTcpPort([], { host: input.hostname, port: input.port, label: input.label }, async () => false))
    }
    const resolved = getVault().resolveDraft(input)
    const via = resolved.hops.map((h) => h.label)
    const info = { via, loginSteps: resolved.loginSteps.length }
    const hops: ChainEndpoint[] = []
    for (const hop of resolved.hops) hops.push(await toChainEndpoint(sender, hop))
    const verify = makeHostKeyVerifier(sender)
    if (protocol === 'ssh') {
      const target = await toChainEndpoint(sender, resolved.target)
      return finish(kind, info, await testSshLogin([...hops, target], verify, resolved.agentForward))
    }
    const { host, port, label } = resolved.target
    return finish(kind, info, await testTcpPort(hops, { host, port, label }, verify))
  } catch (error) {
    // Chưa kịp nối: thiếu username, jump host đã bị xoá, secret manager lỗi, user đóng hộp mật khẩu…
    const cancelled = error instanceof ConnectCancelledError
    const detail = cancelled ? undefined : error instanceof Error ? error.message : String(error)
    return { ok: false, kind, ms: 0, ...base, error: { code: cancelled ? 'cancelled' : 'config', detail } }
  }
}

function finish(kind: HostTestResult['kind'], info: { via: string[]; loginSteps: number }, r: ConnectionTestOutcome): HostTestResult {
  if (r.ok) return { ok: true, kind, ms: r.ms, ...info }
  return { ok: false, kind, ms: r.ms, ...info, error: { code: r.code, at: r.at, detail: r.detail } }
}

export function registerHostTestIpc(): void {
  ipcMain.handle(IPC.HOSTS_TEST, (event, input: HostInput) => testHost(event.sender, input))
}
