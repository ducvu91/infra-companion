import { hostMatchesQuery, type HostLike } from './sidebarTree'

/**
 * Hộp "Chọn server" (thay cho `<select>` gốc): tab Tất cả / Gần đây / Yêu thích, cột nhóm bên
 * trái, ô tìm. Phần lọc + đếm + sắp xếp nằm ở đây để có test, component chỉ vẽ.
 */

export type HostPickerTab = 'all' | 'recent' | 'favorite'

/** Khoá của mục "Chưa phân nhóm" trong cột nhóm (id nhóm thật không bao giờ trùng chuỗi này). */
export const HOST_PICKER_UNGROUPED = '\u0000ungrouped'

/** Tab Gần đây chỉ giữ chừng này máy: quá dài thì nó thành tab Tất cả xếp theo giờ. */
export const HOST_PICKER_RECENT_MAX = 15

export interface HostPickerHost extends HostLike {
  id: string
  lastConnectedAt: number | null
}

export interface HostPickerGroup {
  id: string
  parentId: string | null
  name: string
}

export interface HostPickerGroupRow {
  /** id nhóm, hoặc `HOST_PICKER_UNGROUPED`. */
  key: string
  name: string
  /** Độ sâu trong cây nhóm (0 = gốc) để thụt lề. */
  depth: number
  /** Số máy khớp tab + ô tìm, tính cả nhóm con. */
  count: number
}

export interface HostPickerView<H> {
  list: H[]
  groupRows: HostPickerGroupRow[]
  /** Số máy khớp tab + ô tìm, mọi nhóm (dòng "Tất cả server" của cột nhóm). */
  matched: number
  tabCounts: Record<HostPickerTab, number>
}

const byLabel = (a: { label: string }, b: { label: string }): number =>
  a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' })

/**
 * Cây nhóm theo thứ tự duyệt sâu: nhóm gốc giữ thứ tự của `groups`, con nằm ngay dưới cha.
 * Nhóm trỏ tới cha không tồn tại được coi là gốc; vòng lặp cha-con (dữ liệu hỏng) bị cắt chứ
 * không lặp vô hạn: một nhóm chỉ được đưa ra một lần.
 */
export function groupTreeOrder<G extends HostPickerGroup>(groups: readonly G[]): { group: G; depth: number }[] {
  const ids = new Set(groups.map((g) => g.id))
  const children = new Map<string | null, G[]>()
  for (const g of groups) {
    const parent = g.parentId !== null && ids.has(g.parentId) && g.parentId !== g.id ? g.parentId : null
    const list = children.get(parent) ?? []
    list.push(g)
    children.set(parent, list)
  }
  const out: { group: G; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (parent: string | null, depth: number): void => {
    for (const g of children.get(parent) ?? []) {
      if (seen.has(g.id)) continue
      seen.add(g.id)
      out.push({ group: g, depth })
      walk(g.id, depth + 1)
    }
  }
  walk(null, 0)
  // Nhóm nằm trong một vòng cha-con không bao giờ tới được từ gốc: vẫn đưa ra, ở mức gốc
  for (const g of groups) {
    if (seen.has(g.id)) continue
    seen.add(g.id)
    out.push({ group: g, depth: 0 })
    walk(g.id, 1)
  }
  return out
}

/** Chuỗi nhóm từ gốc tới nhóm của host (dùng cho tìm theo tên nhóm và nhãn nhóm trên dòng). */
export function groupChain<G extends HostPickerGroup>(groups: readonly G[], groupId: string | null): G[] {
  const byId = new Map(groups.map((g) => [g.id, g]))
  const chain: G[] = []
  const seen = new Set<string>()
  let cur = groupId
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur)
    const g = byId.get(cur)
    if (!g) break
    chain.unshift(g)
    cur = g.parentId
  }
  return chain
}

/**
 * Lọc cho hộp chọn server.
 *
 *  · Tab: `recent` = máy đã từng kết nối, mới nhất trước, tối đa `HOST_PICKER_RECENT_MAX`;
 *    `favorite` = máy đã ghim ★; `all` = hết.
 *  · Ô tìm khớp nhãn / hostname / user như cột host, và khớp cả **tên nhóm** (gõ tên nhóm ra cả
 *    nhóm), vì ở hộp này nhóm là cách người ta nhớ máy.
 *  · Cột nhóm đếm theo tab + ô tìm (chưa áp nhóm đang chọn), tính cả nhóm con, để thấy gõ tới đâu
 *    thì máy còn nằm ở nhóm nào. Nhóm không có máy nào (kể cả khi không lọc) không hiện.
 *  · Chọn một nhóm là lấy cả nhóm con của nó.
 *  · Danh sách xếp theo nhãn (so số tự nhiên: app-2 trước app-10); tab Gần đây xếp theo giờ.
 */
export function hostPickerView<H extends HostPickerHost, G extends HostPickerGroup>(input: {
  hosts: readonly H[]
  groups: readonly G[]
  favoriteIds: readonly string[]
  tab: HostPickerTab
  /** null = mọi nhóm. */
  groupKey: string | null
  query: string
}): HostPickerView<H> {
  const { hosts, groups, tab, query } = input
  const fav = new Set(input.favoriteIds)
  const known = new Set(groups.map((g) => g.id))
  const keyOf = (h: H): string => (h.groupId !== null && known.has(h.groupId) ? h.groupId : HOST_PICKER_UNGROUPED)

  const recent = hosts
    .filter((h) => h.lastConnectedAt !== null)
    .sort((a, b) => (b.lastConnectedAt ?? 0) - (a.lastConnectedAt ?? 0) || byLabel(a, b))
    .slice(0, HOST_PICKER_RECENT_MAX)
  const tabCounts: Record<HostPickerTab, number> = {
    all: hosts.length,
    recent: recent.length,
    favorite: hosts.filter((h) => fav.has(h.id)).length
  }

  const pool = tab === 'recent' ? recent : tab === 'favorite' ? hosts.filter((h) => fav.has(h.id)) : [...hosts]

  const q = query.trim().toLowerCase()
  const groupHit = new Map<string, boolean>()
  const groupMatches = (key: string): boolean => {
    if (!q || key === HOST_PICKER_UNGROUPED) return false
    let hit = groupHit.get(key)
    if (hit === undefined) {
      hit = groupChain(groups, key).some((g) => g.name.toLowerCase().includes(q))
      groupHit.set(key, hit)
    }
    return hit
  }
  const matched = pool.filter((h) => hostMatchesQuery(h, q) || groupMatches(keyOf(h)))

  // Đếm theo nhóm, cộng dồn lên mọi nhóm cha
  const parentOf = new Map(groups.map((g) => [g.id, g.parentId !== null && known.has(g.parentId) ? g.parentId : null]))
  const count = new Map<string, number>()
  const hasAny = new Set<string>()
  const bump = (key: string, into: Map<string, number> | Set<string>): void => {
    const seen = new Set<string>()
    let cur: string | null = key
    while (cur !== null && !seen.has(cur)) {
      seen.add(cur)
      if (into instanceof Map) into.set(cur, (into.get(cur) ?? 0) + 1)
      else into.add(cur)
      cur = cur === HOST_PICKER_UNGROUPED ? null : (parentOf.get(cur) ?? null)
    }
  }
  for (const h of hosts) bump(keyOf(h), hasAny)
  for (const h of matched) bump(keyOf(h), count)

  const groupRows: HostPickerGroupRow[] = groupTreeOrder(groups)
    .filter(({ group }) => hasAny.has(group.id))
    .map(({ group, depth }) => ({ key: group.id, name: group.name, depth, count: count.get(group.id) ?? 0 }))
  if (hasAny.has(HOST_PICKER_UNGROUPED)) {
    groupRows.push({ key: HOST_PICKER_UNGROUPED, name: '', depth: 0, count: count.get(HOST_PICKER_UNGROUPED) ?? 0 })
  }

  let list = matched
  if (input.groupKey !== null) {
    const want = input.groupKey
    list = matched.filter((h) => {
      const key = keyOf(h)
      if (want === HOST_PICKER_UNGROUPED) return key === HOST_PICKER_UNGROUPED
      if (key === HOST_PICKER_UNGROUPED) return false
      return groupChain(groups, key).some((g) => g.id === want)
    })
  }
  if (tab !== 'recent') list = [...list].sort(byLabel)

  return { list, groupRows, matched: matched.length, tabCounts }
}

/**
 * Dòng được tô sẵn khi danh sách đổi (mở hộp, gõ tìm, đổi tab/nhóm): giữ dòng đang tô nếu nó còn
 * trong danh sách và chọn được, không thì lấy dòng chọn được đầu tiên. -1 = không có dòng nào.
 */
export function pickerHighlight(ids: readonly string[], disabled: ReadonlySet<string>, keep: string | null): number {
  if (keep !== null) {
    const at = ids.indexOf(keep)
    if (at >= 0 && !disabled.has(keep)) return at
  }
  return ids.findIndex((id) => !disabled.has(id))
}

/** Bước ↑/↓ trong danh sách, bỏ qua dòng không chọn được, dừng ở hai đầu (không vòng lại). */
export function pickerStep(ids: readonly string[], disabled: ReadonlySet<string>, from: number, dir: 1 | -1): number {
  for (let i = from + dir; i >= 0 && i < ids.length; i += dir) {
    if (!disabled.has(ids[i]!)) return i
  }
  return from
}
