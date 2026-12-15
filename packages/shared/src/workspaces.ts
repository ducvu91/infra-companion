// Workspace = một nhóm máy chủ (server group) đặt tên, kèm mô tả và — tuỳ chọn — bố cục tab đã lưu.
// Lưu ở localStorage của renderer (`infra.workspaces`); các hàm thuần ở đây để có test.
import type { InvStatus } from './inventory'

/** Hình tối thiểu của một tab đã lưu mà phần này cần (bản đầy đủ: `WorkspaceTab` ở renderer). */
export type WsTabLike =
  | { kind: 'terminal'; broadcast?: boolean; panes: readonly { kind: string; hostId?: string }[] }
  | { kind: 'sftp'; hostId: string }

/** Workspace sau khi chuẩn hoá. `tabs` giữ nguyên hình đã lưu (renderer ép về `WorkspaceTab`). */
export interface WorkspaceRecord {
  id: string
  name: string
  description: string
  /** Server của nhóm, theo thứ tự người dùng thấy. */
  hostIds: string[]
  /** Bố cục tab đã lưu; rỗng = "Mở" sẽ mở mỗi server một terminal. */
  tabs: WsTabLike[]
  /** Lúc lưu bố cục gần nhất (bản cũ: lúc tạo). */
  savedAt: number
  createdAt: number
}

/** Host mà các tab đã lưu tham chiếu (pane terminal kind='host' + tab SFTP), theo thứ tự gặp. */
export function hostIdsFromTabs(tabs: readonly WsTabLike[]): string[] {
  const ids: string[] = []
  const add = (id: string | undefined): void => {
    if (id && !ids.includes(id)) ids.push(id)
  }
  for (const tab of tabs) {
    if (tab.kind === 'sftp') add(tab.hostId)
    else for (const p of tab.panes) if (p.kind === 'host') add(p.hostId)
  }
  return ids
}

function isTab(v: unknown): v is WsTabLike {
  if (!v || typeof v !== 'object') return false
  const t = v as { kind?: unknown; panes?: unknown; hostId?: unknown }
  if (t.kind === 'sftp') return typeof t.hostId === 'string'
  return t.kind === 'terminal' && Array.isArray(t.panes) && t.panes.every((p) => !!p && typeof p === 'object' && typeof (p as { kind?: unknown }).kind === 'string')
}

/**
 * Đọc danh sách workspace đã lưu (JSON đã parse). Bản trước v0.11.1 chỉ có tên + tab: danh sách
 * server suy ra từ các tab đó, nên workspace cũ mở trang mới vẫn có đủ máy. Mục hỏng bị bỏ qua.
 */
export function normalizeWorkspaces(raw: unknown): WorkspaceRecord[] {
  if (!Array.isArray(raw)) return []
  const out: WorkspaceRecord[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const w = item as Record<string, unknown>
    if (typeof w.id !== 'string' || typeof w.name !== 'string') continue
    const tabs = Array.isArray(w.tabs) ? w.tabs.filter(isTab) : []
    const hostIds = Array.isArray(w.hostIds)
      ? [...new Set(w.hostIds.filter((h): h is string => typeof h === 'string' && h !== ''))]
      : hostIdsFromTabs(tabs)
    const savedAt = typeof w.savedAt === 'number' ? w.savedAt : 0
    out.push({
      id: w.id,
      name: w.name,
      description: typeof w.description === 'string' ? w.description : '',
      hostIds,
      tabs,
      savedAt,
      createdAt: typeof w.createdAt === 'number' ? w.createdAt : savedAt
    })
  }
  return out
}

/** Một server trong nhóm, đã tính sẵn trạng thái (cùng cách tính với trang Inventory). */
export interface WsMember {
  status: InvStatus
  cpu: number | null
  cpuKind: 'cpu' | 'load'
  mem: number | null
  disk: number | null
  /** Trọng số khi lấy trung bình; null = chưa biết. */
  cores: number | null
  memTotalMb: number | null
  diskTotalMb: number | null
}

export interface WsStats {
  total: number
  online: number
  warning: number
  offline: number
  /** Chưa có số đo gần đây (chỉ còn số của lần thu cũ, hoặc chưa thu bao giờ). */
  unknown: number
  cpu: number | null
  /** 'load' = không máy nào có CPU% thật, đang dùng load/lõi; 'mixed' = trộn hai loại. */
  cpuKind: 'cpu' | 'load' | 'mixed' | null
  mem: number | null
  disk: number | null
  /** Bao nhiêu máy góp vào mỗi số trung bình. */
  measured: { cpu: number; mem: number; disk: number }
}

/**
 * Trung bình có trọng số: nếu MỌI máy có số đều biết trọng số (lõi / dung lượng) thì cân theo đó —
 * một máy 64 GB đầy 90% nặng hơn một máy 2 GB trống. Thiếu trọng số ở bất kỳ máy nào thì lấy trung
 * bình thường, vì trộn "1" với số GB sẽ cho ra một con số vô nghĩa.
 */
function weightedMean(items: readonly { v: number | null; w: number | null }[]): { value: number | null; n: number } {
  const has = items.filter((i): i is { v: number; w: number | null } => i.v !== null && Number.isFinite(i.v))
  if (has.length === 0) return { value: null, n: 0 }
  const allW = has.every((i) => i.w !== null && i.w > 0)
  const sumW = allW ? has.reduce((s, i) => s + (i.w as number), 0) : has.length
  const sum = has.reduce((s, i) => s + i.v * (allW ? (i.w as number) : 1), 0)
  return { value: Math.round((sum / sumW) * 10) / 10, n: has.length }
}

export function workspaceStats(members: readonly WsMember[]): WsStats {
  const count = (s: InvStatus): number => members.filter((m) => m.status === s).length
  const cpu = weightedMean(members.map((m) => ({ v: m.cpu, w: m.cores })))
  const kinds = new Set(members.filter((m) => m.cpu !== null).map((m) => m.cpuKind))
  const mem = weightedMean(members.map((m) => ({ v: m.mem, w: m.memTotalMb })))
  const disk = weightedMean(members.map((m) => ({ v: m.disk, w: m.diskTotalMb })))
  return {
    total: members.length,
    online: count('online'),
    warning: count('warning'),
    offline: count('offline'),
    unknown: count('stale') + count('none'),
    cpu: cpu.value,
    cpuKind: kinds.size === 0 ? null : kinds.size > 1 ? 'mixed' : [...kinds][0]!,
    mem: mem.value,
    disk: disk.value,
    measured: { cpu: cpu.n, mem: mem.n, disk: disk.n }
  }
}

export type WsSort = 'newest' | 'name' | 'servers'
export const WS_SORTS: readonly WsSort[] = ['newest', 'name', 'servers']

export function sortWorkspaces<T extends { name: string; createdAt: number; hostIds: readonly string[] }>(list: readonly T[], by: WsSort): T[] {
  const byName = (a: T, b: T): number => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })
  return [...list].sort((a, b) =>
    by === 'name' ? byName(a, b) : by === 'servers' ? b.hostIds.length - a.hostIds.length || byName(a, b) : b.createdAt - a.createdAt || byName(a, b)
  )
}

export type WsMonitorState = 'all' | 'some' | 'none'

export function workspaceMonitorState(group: readonly string[], monitored: ReadonlySet<string>): WsMonitorState {
  if (group.length === 0) return 'none'
  const n = group.filter((id) => monitored.has(id)).length
  return n === 0 ? 'none' : n === group.length ? 'all' : 'some'
}

/** Mở workspace chưa lưu bố cục = mỗi server một tab terminal; nhiều hơn chừng này thì hỏi trước. */
export const WS_OPEN_QUIET_MAX = 5
