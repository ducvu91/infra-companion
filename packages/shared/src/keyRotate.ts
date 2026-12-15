import type { AuthType, RotateResult, RotateStep } from './types'

/**
 * Xoay vòng SSH key (F42) — phần quyết định thuần của màn "Xoay vòng SSH Key": trạng thái từng
 * bước của một máy, có đổi key đăng nhập của host đã lưu không, nhãn thời gian file sao lưu, gom
 * nhóm cho chip lọc. Phần chạy lệnh ở main (`ipc/copyId.ts`), lệnh shell ở core `authorizedKeys`.
 */

/** Thứ tự các bước trên một máy. Bước nào bị tắt thì vẫn giữ chỗ (hiện "bỏ qua") để các cột thẳng hàng. */
export const ROTATE_STEPS: readonly RotateStep[] = ['connect', 'backup', 'install', 'verify', 'remove']

export type RotateNode = 'ok' | 'fail' | 'skipped' | 'waiting' | 'running'

export interface RotateRunOptions {
  /** Có chép `authorized_keys` ra file sao lưu trước khi ghi không. */
  backup: boolean
  /** Có gỡ key cũ không (đã chọn key cũ). */
  removesOld: boolean
}

/** Máy chưa có kết quả: đang chạy ở bước nào, hay còn trong hàng đợi / đã bị dừng trước khi tới lượt. */
export type RotateLive = RotateStep | 'queued' | 'stopped'

function disabled(step: RotateStep, opts: RotateRunOptions): boolean {
  return (step === 'backup' && !opts.backup) || (step === 'remove' && !opts.removesOld)
}

/**
 * Trạng thái 5 nút của một máy. Có kết quả thì suy từ `stage` + `failedStep`; chưa có thì theo
 * bước main vừa báo (`live`). Nút của bước đã tắt luôn là `skipped`.
 *
 * Kết quả từ bản main cũ không có `failedStep`: `error` được coi là hỏng ở bước kết nối (đúng với
 * phần lớn trường hợp), các bước sau là `skipped` — không bao giờ tô xanh một bước chưa chắc đã chạy.
 */
export function rotateNodeStates(
  result: Pick<RotateResult, 'stage' | 'failedStep'> | undefined,
  opts: RotateRunOptions,
  live: RotateLive = 'queued'
): Record<RotateStep, RotateNode> {
  const out = {} as Record<RotateStep, RotateNode>
  let failAt: RotateStep | null = null
  if (result) {
    if (result.stage === 'not-verified') failAt = 'verify'
    else if (result.stage === 'error') failAt = result.failedStep ?? 'connect'
    else if (result.stage === 'installed' && opts.removesOld) failAt = 'remove'
  }
  const failIdx = failAt ? ROTATE_STEPS.indexOf(failAt) : -1
  const liveIdx = !result && live !== 'queued' && live !== 'stopped' ? ROTATE_STEPS.indexOf(live) : -1
  ROTATE_STEPS.forEach((step, i) => {
    if (disabled(step, opts)) out[step] = 'skipped'
    else if (result) out[step] = failIdx < 0 || i < failIdx ? 'ok' : i === failIdx ? 'fail' : 'skipped'
    else if (liveIdx < 0) out[step] = 'waiting'
    else out[step] = i < liveIdx ? 'ok' : i === liveIdx ? 'running' : 'waiting'
  })
  return out
}

/**
 * Sau khi xoay xong một máy, có đổi host đã lưu sang đăng nhập bằng key mới không.
 *
 * Bắt buộc đổi khi host đang đăng nhập bằng CHÍNH key cũ vừa bị gỡ: không đổi thì lần kết nối sau
 * app dùng một key máy đó không còn nhận — tự khoá mình ra ngoài dù key mới đã nằm sẵn trên máy.
 * Ngoài ra chỉ đổi khi user bật tuỳ chọn. Không bao giờ đổi khi key mới chưa đăng nhập được, và
 * không đụng host đăng nhập bằng mật khẩu / agent / secret manager (họ không dùng key nào cả).
 */
export function rotateHostKeyAction(
  host: { authType: AuthType | null; keyId: string | null },
  req: { newKeyId: string; oldKeyId: string | null; updateHost: boolean },
  stage: RotateResult['stage']
): 'switch' | 'keep' {
  if (stage !== 'rotated' && stage !== 'installed') return 'keep'
  if (host.authType !== 'key' && host.authType !== 'key+password') return 'keep'
  if (host.keyId === req.newKeyId) return 'keep'
  if (stage === 'rotated' && req.oldKeyId !== null && host.keyId === req.oldKeyId) return 'switch'
  return req.updateHost ? 'switch' : 'keep'
}

/** Nhãn thời gian cho tên file sao lưu: `YYYYMMDD-HHMMSS` theo giờ máy này. */
export function rotateBackupStamp(date: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
}

/** Đếm kết quả cho thanh tóm tắt. */
export function rotateTally(results: readonly Pick<RotateResult, 'stage'>[]): { rotated: number; installed: number; failed: number } {
  let rotated = 0
  let installed = 0
  let failed = 0
  for (const r of results) {
    if (r.stage === 'rotated') rotated++
    else if (r.stage === 'installed') installed++
    else failed++
  }
  return { rotated, installed, failed }
}

export interface RotateHostRow<H> {
  host: H
  /** Tên nhóm trực tiếp của host ('' = chưa phân nhóm). */
  group: string
}

/**
 * Danh sách máy chọn được (chỉ SSH) đã gom tên nhóm, lọc theo ô tìm (tên, địa chỉ, user, nhóm) và
 * chip nhóm (`null` = tất cả, '' = chưa phân nhóm). Kèm số máy của từng chip — đếm TRƯỚC khi lọc
 * theo chip (để chip khác vẫn cho biết bấm vào sẽ ra bao nhiêu), SAU khi lọc theo ô tìm.
 */
export function rotateHostRows<H extends { id: string; label: string; hostname: string; username: string | null; groupId: string | null; protocol: string }>(
  hosts: readonly H[],
  groups: readonly { id: string; name: string }[],
  query: string,
  group: string | null
): { rows: RotateHostRow<H>[]; chips: { name: string; count: number }[]; total: number } {
  const groupName = new Map(groups.map((g) => [g.id, g.name]))
  const q = query.trim().toLowerCase()
  const all = hosts
    .filter((h) => h.protocol === 'ssh')
    .map((h) => ({ host: h, group: (h.groupId && groupName.get(h.groupId)) || '' }))
  const searched = all.filter(
    ({ host, group: g }) =>
      !q || [host.label, host.hostname, host.username ?? '', g].some((s) => s.toLowerCase().includes(q))
  )
  const counts = new Map<string, number>()
  for (const r of searched) counts.set(r.group, (counts.get(r.group) ?? 0) + 1)
  const cmp = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  const chips = [...counts.entries()]
    .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : cmp(a, b)))
    .map(([name, count]) => ({ name, count }))
  const rows = searched.filter((r) => group === null || r.group === group).sort((a, b) => cmp(a.host.label, b.host.label))
  return { rows, chips, total: all.length }
}
