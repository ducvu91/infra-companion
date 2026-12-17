import { describe, expect, test } from 'vitest'
import {
  groupChain,
  groupTreeOrder,
  hostPickerView,
  pickerHighlight,
  pickerStep,
  hostTreeDefaultOpen,
  hostTreeSections,
  HOST_PICKER_RECENT_MAX,
  HOST_PICKER_UNGROUPED,
  HOST_TREE_FAVORITES,
  type HostPickerHost
} from '@infra/shared'

/** Logic hộp "Chọn server" — thực thi ở `packages/shared` (renderer không import được core). */

const g = (id: string, name: string, parentId: string | null = null) => ({ id, name, parentId })
const h = (id: string, label: string, groupId: string | null, lastConnectedAt: number | null = null): HostPickerHost => ({
  id,
  label,
  hostname: `${id}.example.net`,
  username: 'deploy',
  groupId,
  lastConnectedAt
})

const groups = [g('prod', 'Production'), g('stg', 'Staging'), g('web', 'Web tier', 'prod')]
const hosts = [
  h('a10', 'app-10', 'prod', 50),
  h('a2', 'app-02', 'prod', 300),
  h('w1', 'web-01', 'web', 200),
  h('s1', 'app-01', 'stg'),
  h('x', 'gate-01', null, 100)
]
const view = (over: Partial<Parameters<typeof hostPickerView>[0]> = {}) =>
  hostPickerView({ hosts, groups, favoriteIds: [], tab: 'all', groupKey: null, query: '', ...over })
const labels = (list: { label: string }[]) => list.map((x) => x.label)

describe('groupTreeOrder / groupChain', () => {
  test('con nằm ngay dưới cha, thụt một bậc', () => {
    expect(groupTreeOrder(groups).map((r) => `${r.depth}:${r.group.id}`)).toEqual(['0:prod', '1:web', '0:stg'])
  })

  test('cha không tồn tại → nhóm thành gốc', () => {
    expect(groupTreeOrder([g('a', 'A', 'gone')]).map((r) => r.depth)).toEqual([0])
  })

  test('vòng cha-con (dữ liệu hỏng) không treo, mỗi nhóm ra đúng một lần', () => {
    const loop = [g('a', 'A', 'b'), g('b', 'B', 'a'), g('c', 'C', 'c')]
    const ids = groupTreeOrder(loop).map((r) => r.group.id)
    expect(ids.sort()).toEqual(['a', 'b', 'c'])
    expect(groupChain(loop, 'a').map((x) => x.id)).toEqual(['b', 'a'])
  })

  test('chuỗi nhóm từ gốc tới nhóm của host', () => {
    expect(groupChain(groups, 'web').map((x) => x.name)).toEqual(['Production', 'Web tier'])
    expect(groupChain(groups, null)).toEqual([])
  })
})

describe('hostPickerView', () => {
  test('tab Tất cả xếp theo nhãn, so số tự nhiên (app-02 trước app-10)', () => {
    expect(labels(view().list)).toEqual(['app-01', 'app-02', 'app-10', 'gate-01', 'web-01'])
  })

  test('tab Gần đây: chỉ máy đã kết nối, mới nhất trước', () => {
    expect(labels(view({ tab: 'recent' }).list)).toEqual(['app-02', 'web-01', 'gate-01', 'app-10'])
  })

  test('tab Gần đây có trần', () => {
    const many = Array.from({ length: HOST_PICKER_RECENT_MAX + 5 }, (_, i) => h(`m${i}`, `app-${i}`, null, i + 1))
    const v = hostPickerView({ hosts: many, groups: [], favoriteIds: [], tab: 'recent', groupKey: null, query: '' })
    expect(v.list).toHaveLength(HOST_PICKER_RECENT_MAX)
    expect(v.tabCounts.recent).toBe(HOST_PICKER_RECENT_MAX)
    expect(v.list[0]!.label).toBe(`app-${HOST_PICKER_RECENT_MAX + 4}`)
  })

  test('tab Yêu thích + số đếm của các tab không đổi theo ô tìm', () => {
    const v = view({ tab: 'favorite', favoriteIds: ['w1', 'x', 'không-còn'], query: 'web' })
    expect(labels(v.list)).toEqual(['web-01'])
    expect(v.tabCounts).toEqual({ all: 5, recent: 4, favorite: 2 })
  })

  test('chọn nhóm cha lấy cả nhóm con', () => {
    expect(labels(view({ groupKey: 'prod' }).list)).toEqual(['app-02', 'app-10', 'web-01'])
    expect(labels(view({ groupKey: 'web' }).list)).toEqual(['web-01'])
  })

  test('mục Chưa phân nhóm', () => {
    expect(labels(view({ groupKey: HOST_PICKER_UNGROUPED }).list)).toEqual(['gate-01'])
    expect(view().groupRows.at(-1)).toMatchObject({ key: HOST_PICKER_UNGROUPED, count: 1 })
  })

  test('cột nhóm đếm cộng dồn lên cha, theo tab + ô tìm', () => {
    const counts = (v: ReturnType<typeof view>) => Object.fromEntries(v.groupRows.map((r) => [r.key, r.count]))
    expect(counts(view())).toEqual({ prod: 3, web: 1, stg: 1, [HOST_PICKER_UNGROUPED]: 1 })
    expect(counts(view({ query: 'web' }))).toEqual({ prod: 1, web: 1, stg: 0, [HOST_PICKER_UNGROUPED]: 0 })
    expect(view({ query: 'web' }).matched).toBe(1)
  })

  test('gõ tên nhóm ra cả nhóm, kể cả máy ở nhóm con', () => {
    expect(labels(view({ query: 'producti' }).list)).toEqual(['app-02', 'app-10', 'web-01'])
    expect(labels(view({ query: 'STAGING' }).list)).toEqual(['app-01'])
  })

  test('vẫn khớp hostname / user như cột host', () => {
    expect(labels(view({ query: 'x.example' }).list)).toEqual(['gate-01'])
    expect(view({ query: 'deploy' }).list).toHaveLength(5)
  })

  test('nhóm không có máy nào thì không hiện ở cột nhóm', () => {
    const v = hostPickerView({ hosts, groups: [...groups, g('empty', 'Empty')], favoriteIds: [], tab: 'all', groupKey: null, query: '' })
    expect(v.groupRows.map((r) => r.key)).not.toContain('empty')
  })

  test('host trỏ tới nhóm đã xoá rơi về Chưa phân nhóm chứ không biến mất', () => {
    const v = hostPickerView({ hosts: [h('o', 'orphan', 'gone')], groups, favoriteIds: [], tab: 'all', groupKey: HOST_PICKER_UNGROUPED, query: '' })
    expect(labels(v.list)).toEqual(['orphan'])
  })

  test('không sửa mảng vào', () => {
    const before = hosts.map((x) => x.id)
    view({ tab: 'recent' })
    view()
    expect(hosts.map((x) => x.id)).toEqual(before)
  })
})

describe('pickerHighlight / pickerStep', () => {
  const ids = ['a', 'b', 'c', 'd']
  const off = new Set(['a', 'c'])

  test('giữ dòng đang tô nếu còn chọn được, không thì dòng chọn được đầu tiên', () => {
    expect(pickerHighlight(ids, off, 'd')).toBe(3)
    expect(pickerHighlight(ids, off, 'c')).toBe(1)
    expect(pickerHighlight(ids, off, 'gone')).toBe(1)
    expect(pickerHighlight(ids, new Set(ids), null)).toBe(-1)
    expect(pickerHighlight([], off, null)).toBe(-1)
  })

  test('↑/↓ nhảy qua dòng không chọn được và dừng ở hai đầu', () => {
    expect(pickerStep(ids, off, 1, 1)).toBe(3)
    expect(pickerStep(ids, off, 3, 1)).toBe(3)
    expect(pickerStep(ids, off, 3, -1)).toBe(1)
    expect(pickerStep(ids, off, 1, -1)).toBe(1)
    expect(pickerStep(ids, off, -1, 1)).toBe(1)
  })
})

describe('hostTreeSections (bộ chọn dạng cây)', () => {
  const tree = (over: Partial<Parameters<typeof hostTreeSections>[0]> = {}) =>
    hostTreeSections({ hosts, groups, favoriteIds: [], query: '', ...over })
  const shape = (secs: ReturnType<typeof tree>) => secs.map((x) => `${x.kind}:${x.path.join(' / ')}:${labels(x.hosts).join(',')}`)

  test('mỗi nhóm một mục theo thứ tự cây, nhóm con mang cả chuỗi tên, chưa phân nhóm xếp cuối', () => {
    expect(shape(tree())).toEqual([
      'group:Production:app-02,app-10',
      'group:Production / Web tier:web-01',
      'group:Staging:app-01',
      'ungrouped::gate-01'
    ])
  })

  test('★ Yêu thích đứng đầu khi không tìm, và máy vẫn nằm ở nhóm của nó', () => {
    const secs = tree({ favoriteIds: ['w1', 'x'] })
    expect(secs[0]).toMatchObject({ key: HOST_TREE_FAVORITES, kind: 'favorite' })
    expect(labels(secs[0]!.hosts)).toEqual(['gate-01', 'web-01'])
    expect(secs.some((x) => x.kind === 'group' && x.hosts.some((y) => y.id === 'w1'))).toBe(true)
  })

  test('đang tìm thì bỏ mục ★ để một máy không hiện hai lần', () => {
    const secs = tree({ favoriteIds: ['w1'], query: 'web' })
    expect(secs.some((x) => x.kind === 'favorite')).toBe(false)
    expect(shape(secs)).toEqual(['group:Production / Web tier:web-01'])
  })

  test('gõ tên nhóm ra cả nhóm (kể cả nhóm con); mục không còn máy thì không hiện', () => {
    expect(shape(tree({ query: 'production' }))).toEqual(['group:Production:app-02,app-10', 'group:Production / Web tier:web-01'])
    expect(tree({ query: 'khong-co-may-nao' })).toEqual([])
  })

  test('nhóm có id cha không tồn tại hoặc host trỏ vào nhóm đã xoá: không mất máy', () => {
    const secs = hostTreeSections({ hosts: [h('o', 'app-09', 'da-xoa')], groups, favoriteIds: [], query: '' })
    expect(shape(secs)).toEqual(['ungrouped::app-09'])
  })
})

describe('hostTreeDefaultOpen', () => {
  test('ít máy thì mở hết', () => {
    const secs = hostTreeSections({ hosts, groups, favoriteIds: [], query: '' })
    expect(hostTreeDefaultOpen(secs, null).size).toBe(secs.length)
  })

  test('nhiều máy thì chỉ mở ★ và nhóm chứa máy đang chọn', () => {
    const secs = hostTreeSections({ hosts, groups, favoriteIds: ['x'], query: '' })
    expect([...hostTreeDefaultOpen(secs, 'w1', 2)].sort()).toEqual([HOST_TREE_FAVORITES, 'web'].sort())
    expect([...hostTreeDefaultOpen(secs, null, 2)]).toEqual([HOST_TREE_FAVORITES])
  })
})
