import type { GroupDto, HostDto, KnownHostDto } from './types'

/**
 * Hộp "Fingerprint đã tin (TOFU)" — phần thuần: đọc `hostPattern`, khớp với host đã lưu, trạng
 * thái từng mục, lọc, xuất CSV, và kiểm dữ liệu "thêm thủ công". Dùng ở renderer (hiển thị) và
 * main (kiểm lại input — không tin renderer).
 */

export const KNOWN_HOST_CHANGED_DAYS = 7
/** Lâu hơn chừng này không gặp → "cần rà soát": server có khi đã bỏ, mục tin cậy còn nằm đó. */
export const KNOWN_HOST_STALE_DAYS = 90
const DAY = 86_400_000

/** `host` hoặc `[host]:port` (đúng cách vault ghi — xem `hostPattern` ở VaultService). */
export function parseHostPattern(pattern: string): { host: string; port: number } {
  const m = /^\[(.+)\]:(\d+)$/.exec(pattern)
  if (m) return { host: m[1]!, port: Number(m[2]) }
  return { host: pattern, port: 22 }
}

export function formatHostPattern(host: string, port: number): string {
  const h = host.trim().toLowerCase()
  return port === 22 ? h : `[${h}]:${port}`
}

/** Thuật toán đọc được + số bit khi nó cố định theo loại key (RSA thì tuỳ key, không biết). */
export function keyTypeInfo(keyType: string): { label: string; bits: number | null } {
  switch (keyType) {
    case 'ssh-ed25519':
      return { label: 'Ed25519', bits: 256 }
    case 'ssh-ed448':
      return { label: 'Ed448', bits: 456 }
    case 'ecdsa-sha2-nistp256':
      return { label: 'ECDSA P-256', bits: 256 }
    case 'ecdsa-sha2-nistp384':
      return { label: 'ECDSA P-384', bits: 384 }
    case 'ecdsa-sha2-nistp521':
      return { label: 'ECDSA P-521', bits: 521 }
    case 'ssh-rsa':
    case 'rsa-sha2-256':
    case 'rsa-sha2-512':
      return { label: 'RSA', bits: null }
    case 'ssh-dss':
      return { label: 'DSA', bits: 1024 }
    default:
      return { label: keyType, bits: null }
  }
}

/** Đường file host key trên server theo loại — để đưa lệnh `ssh-keygen -lf` đối chiếu. */
export function hostKeyFile(keyType: string): string {
  if (keyType === 'ssh-ed25519') return '/etc/ssh/ssh_host_ed25519_key.pub'
  if (keyType.startsWith('ecdsa-')) return '/etc/ssh/ssh_host_ecdsa_key.pub'
  if (keyType === 'ssh-dss') return '/etc/ssh/ssh_host_dsa_key.pub'
  return '/etc/ssh/ssh_host_rsa_key.pub'
}

export const KNOWN_HOST_KEY_TYPES = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'ssh-rsa'] as const

/** SHA256 base64 không đệm = 43 ký tự. */
const FP_RE = /^SHA256:[A-Za-z0-9+/]{43}$/

/** Chuẩn hoá fingerprint user dán: bỏ khoảng trắng, thiếu tiền tố `SHA256:` thì thêm, bỏ `=` đệm. null = sai. */
export function normalizeFingerprint(raw: string): string | null {
  let s = raw.trim().replace(/\s+/g, '')
  if (/^sha256:/i.test(s)) s = `SHA256:${s.slice(7)}`
  else s = `SHA256:${s}`
  s = s.replace(/=+$/, '')
  return FP_RE.test(s) ? s : null
}

/**
 * Đọc một dòng `ssh-keygen -lf <file>.pub`: `256 SHA256:… root@host (ED25519)`. Trả về loại key
 * theo tên giao thức (`ssh-ed25519`…) để khớp với cái app nhận lúc kết nối. null khi không đọc được.
 */
export function parseKeygenLine(line: string): { keyType: string; fingerprint: string; bits: number } | null {
  const m = /^\s*(\d+)\s+(SHA256:[A-Za-z0-9+/]+=*)(?:\s+.*?)?\s*\((ED25519|ECDSA|RSA|DSA|ED448)\)\s*$/i.exec(line)
  if (!m) return null
  const bits = Number(m[1])
  const fingerprint = normalizeFingerprint(m[2]!)
  if (!fingerprint) return null
  const algo = m[3]!.toUpperCase()
  const keyType =
    algo === 'ED25519'
      ? 'ssh-ed25519'
      : algo === 'ED448'
        ? 'ssh-ed448'
        : algo === 'RSA'
          ? 'ssh-rsa'
          : algo === 'DSA'
            ? 'ssh-dss'
            : bits === 384
              ? 'ecdsa-sha2-nistp384'
              : bits === 521
                ? 'ecdsa-sha2-nistp521'
                : 'ecdsa-sha2-nistp256'
  return { keyType, fingerprint, bits }
}

export type KnownHostInputError = 'host' | 'port' | 'keyType' | 'fingerprint'

/** Kiểm input "thêm thủ công" — main gọi lại đúng hàm này trước khi ghi vault. */
export function validateKnownHostInput(input: { host: string; port: number; keyType: string; fingerprint: string }):
  | { ok: true; host: string; port: number; keyType: string; fingerprint: string }
  | { ok: false; error: KnownHostInputError } {
  const host = String(input.host ?? '').trim().toLowerCase()
  // Tên host / IPv4 / IPv6 — không khoảng trắng, không ký tự ghép lệnh hay ngoặc của pattern
  if (!host || host.length > 253 || !/^[a-z0-9._:-]+$/.test(host)) return { ok: false, error: 'host' }
  const port = Number(input.port)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return { ok: false, error: 'port' }
  const keyType = String(input.keyType ?? '').trim()
  if (!/^(ssh-ed25519|ssh-ed448|ssh-rsa|ssh-dss|ecdsa-sha2-nistp(256|384|521))$/.test(keyType)) return { ok: false, error: 'keyType' }
  const fingerprint = normalizeFingerprint(String(input.fingerprint ?? ''))
  if (!fingerprint) return { ok: false, error: 'fingerprint' }
  return { ok: true, host, port, keyType, fingerprint }
}

export type KnownHostStatus = 'trusted' | 'changed' | 'stale'

/** Đổi key trong 7 ngày qua → "Đã thay đổi"; không gặp hơn 90 ngày → "Cần rà soát"; còn lại "Đã tin". */
export function knownHostStatus(entry: Pick<KnownHostDto, 'changedAt' | 'lastSeen'>, now: number): KnownHostStatus {
  if (entry.changedAt !== null && now - entry.changedAt < KNOWN_HOST_CHANGED_DAYS * DAY) return 'changed'
  if (now - entry.lastSeen > KNOWN_HOST_STALE_DAYS * DAY) return 'stale'
  return 'trusted'
}

export interface KnownHostRow extends KnownHostDto {
  host: string
  port: number
  status: KnownHostStatus
  /** Host đã lưu trỏ tới đúng địa chỉ + cổng này (có thể nhiều). */
  savedHosts: { id: string; label: string; groupId: string | null; groupName: string | null }[]
  /** Các mục KHÁC có cùng fingerprint (thường là cùng máy gọi bằng IP lẫn tên, hoặc máy nhân bản từ một image). */
  sameKey: string[]
}

/** Ghép mục TOFU với host đã lưu + tính trạng thái + dò key dùng chung. */
export function knownHostRows(
  entries: readonly KnownHostDto[],
  hosts: readonly Pick<HostDto, 'id' | 'label' | 'hostname' | 'port' | 'groupId'>[],
  groups: readonly Pick<GroupDto, 'id' | 'name'>[],
  now: number
): KnownHostRow[] {
  const groupName = new Map(groups.map((g) => [g.id, g.name]))
  const byAddr = new Map<string, KnownHostRow['savedHosts']>()
  for (const h of hosts) {
    const key = formatHostPattern(h.hostname, h.port)
    const list = byAddr.get(key) ?? []
    list.push({ id: h.id, label: h.label, groupId: h.groupId, groupName: h.groupId ? (groupName.get(h.groupId) ?? null) : null })
    byAddr.set(key, list)
  }
  const byFp = new Map<string, string[]>()
  for (const e of entries) byFp.set(e.fingerprintSha256, [...(byFp.get(e.fingerprintSha256) ?? []), e.hostPattern])
  return entries.map((e) => {
    const { host, port } = parseHostPattern(e.hostPattern)
    return {
      ...e,
      host,
      port,
      status: knownHostStatus(e, now),
      savedHosts: byAddr.get(e.hostPattern) ?? [],
      sameKey: [...new Set((byFp.get(e.fingerprintSha256) ?? []).filter((p) => p !== e.hostPattern))]
    }
  })
}

export type KnownHostFilter = 'all' | KnownHostStatus | 'shared'
export type KnownHostSince = 'all' | '1d' | '7d' | '30d'
export const KNOWN_HOST_SINCE_MS: Record<Exclude<KnownHostSince, 'all'>, number> = { '1d': DAY, '7d': 7 * DAY, '30d': 30 * DAY }
/** Lọc nhóm: id nhóm, '' = mục không khớp host đã lưu nào, null = mọi nhóm. */
export type KnownHostGroupFilter = string | null

export function filterKnownHosts(
  rows: readonly KnownHostRow[],
  opts: { query: string; status: KnownHostFilter; group: KnownHostGroupFilter; since: KnownHostSince; now: number }
): KnownHostRow[] {
  const q = opts.query.trim().toLowerCase()
  return rows.filter((r) => {
    if (opts.status === 'shared' ? r.sameKey.length === 0 : opts.status !== 'all' && r.status !== opts.status) return false
    if (opts.group !== null) {
      if (opts.group === '' ? r.savedHosts.length > 0 : !r.savedHosts.some((h) => h.groupId === opts.group)) return false
    }
    if (opts.since !== 'all' && opts.now - r.lastSeen > KNOWN_HOST_SINCE_MS[opts.since]) return false
    if (!q) return true
    return (
      r.hostPattern.includes(q) ||
      r.fingerprintSha256.toLowerCase().includes(q) ||
      r.keyType.includes(q) ||
      r.savedHosts.some((h) => h.label.toLowerCase().includes(q) || (h.groupName ?? '').toLowerCase().includes(q))
    )
  })
}

/** Số trên dải ô đầu hộp. */
export function knownHostTotals(rows: readonly KnownHostRow[]): { total: number; trusted: number; changed: number; stale: number; shared: number; lastUpdate: number | null } {
  let lastUpdate: number | null = null
  const out = { total: rows.length, trusted: 0, changed: 0, stale: 0, shared: 0 }
  for (const r of rows) {
    out[r.status] += 1
    if (r.sameKey.length > 0) out.shared += 1
    const ts = Math.max(r.firstSeen, r.changedAt ?? 0)
    if (lastUpdate === null || ts > lastUpdate) lastUpdate = ts
  }
  return { ...out, lastUpdate }
}

function csvCell(v: string | number | null): string {
  const s = v === null ? '' : String(v)
  // Ô bắt đầu bằng = + - @ bị Excel coi là công thức → thêm ' để mở file không chạy gì
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** CSV để rà soát/so với `ssh-keygen -lf` — chỉ fingerprint, không có public key nên KHÔNG phải file known_hosts. */
export function knownHostsCsv(rows: readonly KnownHostRow[]): string {
  const head = ['host', 'port', 'saved_hosts', 'key_type', 'fingerprint_sha256', 'first_seen', 'last_seen', 'changed_at', 'previous_fingerprint']
  const iso = (ts: number | null): string => (ts === null ? '' : new Date(ts).toISOString())
  const lines = rows.map((r) =>
    [r.host, r.port, r.savedHosts.map((h) => h.label).join(' | '), r.keyType, r.fingerprintSha256, iso(r.firstSeen), iso(r.lastSeen), iso(r.changedAt), r.prevFingerprint]
      .map(csvCell)
      .join(',')
  )
  return [head.join(','), ...lines].join('\n') + '\n'
}
