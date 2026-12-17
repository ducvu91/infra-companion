import { connect } from 'node:net'
import type { HostTestErrorCode } from '@infra/shared'
import { classifySshError, establishChain, SshConnectError, type ChainEndpoint } from './establish'
import type { HostKeyVerifier } from './types'

/**
 * "Thử kết nối" trong hộp Thêm / Sửa host: nối đúng đường mà phiên thật sẽ đi rồi đóng ngay.
 * Không mở shell, không chạy lệnh nào trên server. Không bao giờ throw — nguyên nhân thất bại trả
 * về dạng mã để UI nói bằng ngôn ngữ người dùng đang chọn.
 */
export type ConnectionTestOutcome =
  | { ok: true; ms: number }
  | { ok: false; ms: number; code: HostTestErrorCode; at?: string; detail?: string }

/** Chờ cổng đích trả lời tối đa bấy lâu (nối thẳng, hoặc gate nối hộ). */
const PORT_TIMEOUT_MS = 10_000

/**
 * Bọc bộ xác minh host key để (1) không tính thời gian user đọc vân tay vào số ms, (2) biết câu hỏi
 * còn đang mở lúc ssh2 báo hết giờ: đồng hồ 20 giây của ssh2 chạy cả trong lúc chờ user trả lời.
 */
function watchVerifier(verify: HostKeyVerifier) {
  const state = { waitedMs: 0, pending: null as Promise<boolean> | null }
  const wrapped: HostKeyVerifier = async (info) => {
    const started = performance.now()
    const answer = verify(info).catch(() => false)
    state.pending = answer
    try {
      return await answer
    } finally {
      state.waitedMs += performance.now() - started
      state.pending = null
    }
  }
  return { state, wrapped }
}

function failure(error: unknown): { code: HostTestErrorCode; at?: string; detail?: string } {
  if (error instanceof SshConnectError) return { code: error.code, at: error.at, detail: error.raw }
  const err = error instanceof Error ? error : new Error(String(error))
  // ssh2 ném thẳng khi không đọc được private key (sai passphrase, định dạng lạ) — chưa kịp nối
  if (/private ?key|passphrase/i.test(err.message)) return { code: 'key', detail: err.message }
  return { code: classifySshError(err), detail: err.message }
}

/** Nối + đăng nhập qua cả chuỗi (gate trước, máy đích cuối). */
export async function testSshLogin(chain: ChainEndpoint[], verifyHostKey: HostKeyVerifier, agentForward = false): Promise<ConnectionTestOutcome> {
  // Lần hai chỉ xảy ra khi user duyệt host key SAU khi ssh2 đã hết giờ chờ: khoá giờ đã được nhớ
  for (let attempt = 1; ; attempt++) {
    const { state, wrapped } = watchVerifier(verifyHostKey)
    const started = performance.now()
    const elapsed = (): number => Math.max(1, Math.round(performance.now() - started - state.waitedMs))
    try {
      const { closeAll } = await establishChain(chain, wrapped, agentForward)
      const ms = elapsed()
      closeAll()
      return { ok: true, ms }
    } catch (error) {
      const ms = elapsed()
      const why = failure(error)
      if (why.code === 'timeout' && state.pending) {
        const accepted = await state.pending
        if (!accepted) return { ok: false, ms, code: 'hostkey', at: why.at }
        if (attempt === 1) continue
      }
      return { ok: false, ms, ...why }
    }
  }
}

function tcpConnect(host: string, port: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    const timer = setTimeout(() => done(new Error('timeout')), timeoutMs)
    let settled = false
    const done = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else resolve()
    }
    socket.once('connect', () => done())
    socket.on('error', (error: Error) => done(error))
  })
}

/**
 * Cổng của máy đích có mở không (Telnet / VNC / RDP) — nối thẳng, hoặc đi xuyên các gate SSH. Chỉ
 * bắt tay TCP: không gửi byte nào, không thử đăng nhập.
 */
export async function testTcpPort(
  jumps: ChainEndpoint[],
  target: { host: string; port: number; label: string },
  verifyHostKey: HostKeyVerifier,
  timeoutMs = PORT_TIMEOUT_MS
): Promise<ConnectionTestOutcome> {
  const started = performance.now()
  if (jumps.length === 0) {
    const ms = (): number => Math.max(1, Math.round(performance.now() - started))
    try {
      await tcpConnect(target.host, target.port, timeoutMs)
      return { ok: true, ms: ms() }
    } catch (error) {
      return { ok: false, ms: ms(), ...failure(error), at: target.label }
    }
  }

  const { state, wrapped } = watchVerifier(verifyHostKey)
  const elapsed = (): number => Math.max(1, Math.round(performance.now() - started - state.waitedMs))
  let closeAll: (() => void) | null = null
  try {
    const established = await establishChain(jumps, wrapped)
    closeAll = established.closeAll
    await new Promise<void>((resolve, reject) => {
      // sshd chỉ trả lời SAU KHI nó nối xong tới đích: cổng bị chặn thì kênh treo im lặng, phải tự hẹn giờ
      const timer = setTimeout(() => reject(new SshConnectError('timeout', 'timeout', target.label, 'timeout')), timeoutMs)
      established.client.forwardOut('127.0.0.1', 0, target.host, target.port, (error, stream) => {
        clearTimeout(timer)
        if (error) return reject(new SshConnectError(error.message, 'tunnel', target.label, error.message))
        stream.on('error', () => undefined)
        stream.destroy()
        resolve()
      })
    })
    return { ok: true, ms: elapsed() }
  } catch (error) {
    return { ok: false, ms: elapsed(), ...failure(error) }
  } finally {
    closeAll?.()
  }
}
