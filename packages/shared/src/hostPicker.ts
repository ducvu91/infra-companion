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

/** Khoá của mục ★ Yêu thích trong bộ chọn dạng cây (id nhóm thật không bao giờ trùng chuỗi này). */
export const HOST_TREE_FAVORITES = '\u0000favorites'

/** Một mục của bộ chọn server dạng cây: ★ Yêu thích, một nhóm, hoặc "Chưa phân nhóm". */
export interface HostTreeSection<H> {
  key: string
  kind: 'favorite' | 'group' | 'ungrouped'
  /** Tên nhóm từ gốc tới nhóm này (nhóm lồng nhau hiện thành "Production / Web tier"). Rỗng với 2 loại kia. */
  path: string[]
  /** Máy nằm TRỰC TIẾP trong mục (không gồm nhóm con), xếp theo nhãn. */
  hosts: H[]
}

/**
 * Bộ chọn server gọn dạng cây (cột hẹp, vd trang MCP Installer): mỗi nhóm một mục thu/mở được,
 * kèm số máy.
 *
 *  · Nhóm lồng nhau được trải phẳng theo thứ tự duyệt sâu, tên là cả chuỗi từ gốc: trong cột
 *    340px, thụt lề nhiều bậc ăn mất chỗ của tên máy.
 *  · Ô tìm khớp như `hostPickerView` (nhãn / hostname / user, hoặc tên nhóm). Mục không còn máy
 *    nào thì không hiện.
 *  · ★ Yêu thích đứng đầu nhưng CHỈ khi không tìm: lúc tìm, một máy hiện hai lần (ở ★ và ở nhóm của
 *    nó) chỉ làm danh sách kết quả dài gấp đôi.
 */
export function hostTreeSections<H extends HostPickerHost & { id: string }, G extends HostPickerGroup>(input: {
  hosts: readonly H[]
  groups: readonly G[]
  favoriteIds: readonly string[]
  query: string
}): HostTreeSection<H>[] {
  const { hosts, groups } = input
  const q = input.query.trim().toLowerCase()
  const known = new Set(groups.map((g) => g.id))
  const keyOf = (h: H): string => (h.groupId !== null && known.has(h.groupId) ? h.groupId : HOST_PICKER_UNGROUPED)
  const chainCache = new Map<string, G[]>()
  const chainOf = (key: string): G[] => {
    let c = chainCache.get(key)
    if (!c) {
      c = key === HOST_PICKER_UNGROUPED ? [] : groupChain(groups, key)
      chainCache.set(key, c)
    }
    return c
  }
  const matched = hosts.filter((h) => hostMatchesQuery(h, q) || (q !== '' && chainOf(keyOf(h)).some((g) => g.name.toLowerCase().includes(q))))

  const byKey = new Map<string, H[]>()
  for (const h of matched) {
    const k = keyOf(h)
    const list = byKey.get(k) ?? []
    list.push(h)
    byKey.set(k, list)
  }

  const out: HostTreeSection<H>[] = []
  if (q === '') {
    const fav = new Set(input.favoriteIds)
    const favHosts = hosts.filter((h) => fav.has(h.id)).sort(byLabel)
    if (favHosts.length > 0) out.push({ key: HOST_TREE_FAVORITES, kind: 'favorite', path: [], hosts: favHosts })
  }
  for (const { group } of groupTreeOrder(groups)) {
    const list = byKey.get(group.id)
    if (list && list.length > 0) out.push({ key: group.id, kind: 'group', path: chainOf(group.id).map((g) => g.name), hosts: [...list].sort(byLabel) })
  }
  const loose = byKey.get(HOST_PICKER_UNGROUPED)
  if (loose && loose.length > 0) out.push({ key: HOST_PICKER_UNGROUPED, kind: 'ungrouped', path: [], hosts: [...loose].sort(byLabel) })
  return out
}

/**
 * Mục nào mở sẵn khi bộ chọn vừa xổ ra.
 *
 * Ít máy (≤ `smallTotal`) thì mở hết: thu lại chỉ bắt bấm thêm. Nhiều máy thì chỉ mở ★ Yêu thích
 * và nhóm chứa máy đang chọn, để thấy ngay mình đang ở đâu mà danh sách không dài cả trang.
 */
export function hostTreeDefaultOpen<H extends { id: string }>(
  sections: readonly HostTreeSection<H>[],
  selectedId: string | null,
  smallTotal = 12
): Set<string> {
  const total = sections.reduce((n, s) => n + (s.kind === 'favorite' ? 0 : s.hosts.length), 0)
  if (total <= smallTotal) return new Set(sections.map((s) => s.key))
  const open = new Set<string>()
  for (const s of sections) {
    if (s.kind === 'favorite') open.add(s.key)
    else if (selectedId !== null && s.hosts.some((h) => h.id === selectedId)) open.add(s.key)
  }
  return open
}
