import { describe, expect, it } from 'vitest'
import {
  hostIdsFromTabs,
  normalizeWorkspaces,
  sortWorkspaces,
  workspaceMonitorState,
  workspaceStats,
  type WsMember
} from '@infra/shared'

describe('hostIdsFromTabs', () => {
  it('gom host từ pane terminal và tab SFTP, giữ thứ tự gặp, không trùng', () => {
    expect(
      hostIdsFromTabs([
        { kind: 'terminal', panes: [{ kind: 'host', hostId: 'h-app1' }, { kind: 'local' }, { kind: 'host', hostId: 'h-web1' }] },
        { kind: 'sftp', hostId: 'h-db1' },
        { kind: 'terminal', panes: [{ kind: 'host', hostId: 'h-app1' }, { kind: 'quick' }] }
      ])
    ).toEqual(['h-app1', 'h-web1', 'h-db1'])
  })

  it('pane local / quick / site-shell không phải server của nhóm', () => {
    expect(hostIdsFromTabs([{ kind: 'terminal', panes: [{ kind: 'local' }, { kind: 'site-shell' }] }])).toEqual([])
  })
})

describe('normalizeWorkspaces', () => {
  it('workspace cũ (chỉ có tên + tab): danh sách server suy từ tab, mô tả rỗng, createdAt = savedAt', () => {
    const [w] = normalizeWorkspaces([
      { id: 'ws-1', name: 'Production', savedAt: 1000, tabs: [{ kind: 'terminal', broadcast: false, panes: [{ kind: 'host', hostId: 'h-app1' }] }, { kind: 'sftp', hostId: 'h-web1' }] }
    ])
    expect(w).toEqual({
      id: 'ws-1',
      name: 'Production',
      description: '',
      hostIds: ['h-app1', 'h-web1'],
      tabs: [{ kind: 'terminal', broadcast: false, panes: [{ kind: 'host', hostId: 'h-app1' }] }, { kind: 'sftp', hostId: 'h-web1' }],
      savedAt: 1000,
      createdAt: 1000
    })
  })

  it('workspace mới giữ đúng danh sách server đã chọn, kể cả server không có trong tab', () => {
    const [w] = normalizeWorkspaces([
      { id: 'ws-2', name: 'Staging', description: 'Máy thử', hostIds: ['h-web2', 'h-web2', '', 'h-db2'], tabs: [], savedAt: 5, createdAt: 3 }
    ])
    expect(w?.hostIds).toEqual(['h-web2', 'h-db2'])
    expect(w?.description).toBe('Máy thử')
    expect(w?.createdAt).toBe(3)
  })

  it('danh sách server rỗng là lựa chọn của người dùng — không suy lại từ tab', () => {
    const [w] = normalizeWorkspaces([{ id: 'ws-3', name: 'Rỗng', hostIds: [], tabs: [{ kind: 'sftp', hostId: 'h-app1' }], savedAt: 1 }])
    expect(w?.hostIds).toEqual([])
  })

  it('bỏ mục hỏng và tab sai hình thay vì làm vỡ cả trang', () => {
    const list = normalizeWorkspaces([
      null,
      'x',
      { name: 'thiếu id' },
      { id: 'ws-4', name: 'OK', tabs: [{ kind: 'terminal', panes: 'không phải mảng' }, { kind: 'sftp' }, { kind: 'terminal', panes: [{ kind: 'host', hostId: 'h-app1' }] }] }
    ])
    expect(list).toHaveLength(1)
    expect(list[0]?.tabs).toHaveLength(1)
    expect(list[0]?.hostIds).toEqual(['h-app1'])
    expect(list[0]?.savedAt).toBe(0)
  })

  it('dữ liệu không phải mảng → rỗng', () => {
    expect(normalizeWorkspaces({})).toEqual([])
    expect(normalizeWorkspaces(null)).toEqual([])
  })
})

const m = (over: Partial<WsMember>): WsMember => ({
  status: 'online',
  cpu: null,
  cpuKind: 'cpu',
  mem: null,
  disk: null,
  cores: null,
  memTotalMb: null,
  diskTotalMb: null,
  ...over
})

describe('workspaceStats', () => {
  it('đếm trạng thái; cũ + chưa thu gộp thành "chưa rõ"', () => {
    const s = workspaceStats([m({}), m({ status: 'warning' }), m({ status: 'offline' }), m({ status: 'stale' }), m({ status: 'none' }), m({})])
    expect(s).toMatchObject({ total: 6, online: 2, warning: 1, offline: 1, unknown: 2 })
  })

  it('cân theo dung lượng khi mọi máy có số đều biết dung lượng: máy 64 GB đầy nặng hơn máy 2 GB trống', () => {
    const s = workspaceStats([m({ mem: 90, memTotalMb: 64 * 1024 }), m({ mem: 10, memTotalMb: 2 * 1024 })])
    expect(s.mem).toBe(87.6)
    expect(s.measured.mem).toBe(2)
  })

  it('thiếu trọng số ở một máy thì lấy trung bình thường, không trộn 1 với số MB', () => {
    const s = workspaceStats([m({ mem: 90, memTotalMb: 64 * 1024 }), m({ mem: 10, memTotalMb: null })])
    expect(s.mem).toBe(50)
  })

  it('CPU cân theo số lõi; máy chưa có số không kéo trung bình về 0', () => {
    const s = workspaceStats([m({ cpu: 80, cores: 16 }), m({ cpu: 20, cores: 4 }), m({ status: 'none' })])
    expect(s.cpu).toBe(68)
    expect(s.measured.cpu).toBe(2)
    expect(s.cpuKind).toBe('cpu')
  })

  it('báo loại số CPU: chỉ load/lõi → load; trộn → mixed; không có → null', () => {
    expect(workspaceStats([m({ cpu: 40, cpuKind: 'load' })]).cpuKind).toBe('load')
    expect(workspaceStats([m({ cpu: 40, cpuKind: 'load' }), m({ cpu: 10, cpuKind: 'cpu' })]).cpuKind).toBe('mixed')
    expect(workspaceStats([m({})]).cpuKind).toBeNull()
  })

  it('nhóm rỗng: mọi số là null, không chia cho 0', () => {
    expect(workspaceStats([])).toMatchObject({ total: 0, cpu: null, mem: null, disk: null, cpuKind: null })
  })
})

describe('sortWorkspaces', () => {
  const list = [
    { name: 'web', createdAt: 1, hostIds: ['a'] },
    { name: 'App 10', createdAt: 3, hostIds: ['a', 'b'] },
    { name: 'app 9', createdAt: 2, hostIds: ['a', 'b', 'c'] }
  ]
  it('mới nhất trước', () => expect(sortWorkspaces(list, 'newest').map((w) => w.name)).toEqual(['App 10', 'app 9', 'web']))
  it('theo tên: không phân biệt hoa thường, số đếm như số', () => expect(sortWorkspaces(list, 'name').map((w) => w.name)).toEqual(['app 9', 'App 10', 'web']))
  it('nhiều server nhất trước', () => expect(sortWorkspaces(list, 'servers').map((w) => w.name)).toEqual(['app 9', 'App 10', 'web']))
  it('không sửa mảng gốc', () => {
    sortWorkspaces(list, 'name')
    expect(list[0]?.name).toBe('web')
  })
})

describe('workspaceMonitorState', () => {
  it('trạng thái giám sát của nhóm: tất cả / một phần / không', () => {
    const on = new Set(['h-a1', 'h-a2'])
    expect(workspaceMonitorState(['h-a1', 'h-a2'], on)).toBe('all')
    expect(workspaceMonitorState(['h-a1', 'h-b1'], on)).toBe('some')
    expect(workspaceMonitorState(['h-b1'], on)).toBe('none')
    expect(workspaceMonitorState([], on)).toBe('none')
  })
})
