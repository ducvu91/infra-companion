import { create } from 'zustand'
import { hostIdsFromTabs, normalizeWorkspaces } from '@infra/shared'
import { useTabsStore, type WorkspaceTab } from './tabs'
import { useDataStore } from './data'
import { useMonitorStore } from './monitor'
import { errorMessage, useToastsStore } from './toasts'

const KEY = 'infra.workspaces'

/**
 * Một workspace = một NHÓM MÁY CHỦ đặt tên (từ v0.11.1): mô tả, danh sách server, và — tuỳ chọn —
 * bố cục tab đã lưu để mở lại. Lưu trên máy này (localStorage), không chứa session sống.
 * Bản cũ chỉ có tên + tab; khi đọc, danh sách server được suy từ các tab đó (`normalizeWorkspaces`).
 */
export interface Workspace {
  id: string
  name: string
  description: string
  hostIds: string[]
  /** Bố cục tab đã lưu; rỗng = "Mở" sẽ mở mỗi server một terminal. */
  tabs: WorkspaceTab[]
  /** Lúc lưu bố cục gần nhất. */
  savedAt: number
  createdAt: number
}

function read(): Workspace[] {
  try {
    const raw = localStorage.getItem(KEY)
    return normalizeWorkspaces(raw ? JSON.parse(raw) : []) as Workspace[]
  } catch {
    return []
  }
}

function persist(list: Workspace[]): void {
  localStorage.setItem(KEY, JSON.stringify(list))
}

let seq = Date.now()
const newId = (): string => `ws-${seq++}`

/** Chỉ host SSH còn tồn tại: giám sát, số đo và terminal đều cần SSH. */
const sshHostIds = (): Set<string> => new Set(useDataStore.getState().hosts.filter((h) => h.protocol === 'ssh').map((h) => h.id))

interface WorkspacesState {
  workspaces: Workspace[]
  /** Tạo nhóm. `withLayout` = lưu luôn các tab đang mở làm bố cục. */
  create: (input: { name: string; description: string; hostIds: string[]; withLayout: boolean }) => Workspace
  update: (id: string, patch: Partial<Pick<Workspace, 'name' | 'description' | 'hostIds'>>) => void
  /** Lưu layout đang mở thành workspace mới (đường cũ, sidebar/palette dùng). false = không có tab. */
  saveCurrent: (name: string) => boolean
  /** Lưu các tab đang mở làm bố cục của nhóm; server trong các tab đó được thêm vào nhóm. */
  saveLayout: (id: string) => boolean
  clearLayout: (id: string) => void
  rename: (id: string, name: string) => void
  remove: (id: string) => void
  /**
   * Mở workspace — CỘNG THÊM vào những gì đang mở (phiên mới, không có scrollback cũ). Có bố cục
   * thì dựng lại bố cục; chưa có thì mở mỗi server SSH của nhóm một tab terminal.
   */
  open: (id: string) => void
  /** Bật/tắt giám sát cả nhóm trong Monitoring (cộng/bớt vào tập đang theo dõi). */
  setMonitoring: (id: string, on: boolean) => Promise<void>
}

export const useWorkspacesStore = create<WorkspacesState>((set, get) => {
  const write = (list: Workspace[]): void => {
    persist(list)
    set({ workspaces: list })
  }
  const patch = (id: string, fn: (w: Workspace) => Workspace): void => write(get().workspaces.map((w) => (w.id === id ? fn(w) : w)))

  return {
    workspaces: read(),

    create: ({ name, description, hostIds, withLayout }) => {
      const tabs = withLayout ? useTabsStore.getState().snapshotWorkspace() : []
      const now = Date.now()
      const ws: Workspace = {
        id: newId(),
        name: name.trim() || `Workspace ${get().workspaces.length + 1}`,
        description: description.trim(),
        hostIds: [...new Set([...hostIds, ...hostIdsFromTabs(tabs)])],
        tabs,
        savedAt: now,
        createdAt: now
      }
      write([...get().workspaces, ws])
      return ws
    },

    update: (id, p) =>
      patch(id, (w) => ({
        ...w,
        ...(p.name !== undefined ? { name: p.name.trim() || w.name } : {}),
        ...(p.description !== undefined ? { description: p.description.trim() } : {}),
        ...(p.hostIds !== undefined ? { hostIds: [...new Set(p.hostIds)] } : {})
      })),

    saveCurrent: (name) => {
      const tabs = useTabsStore.getState().snapshotWorkspace()
      if (tabs.length === 0) return false
      get().create({ name, description: '', hostIds: [], withLayout: true })
      return true
    },

    saveLayout: (id) => {
      const tabs = useTabsStore.getState().snapshotWorkspace()
      if (tabs.length === 0) return false
      patch(id, (w) => ({ ...w, tabs, savedAt: Date.now(), hostIds: [...new Set([...w.hostIds, ...hostIdsFromTabs(tabs)])] }))
      return true
    },

    clearLayout: (id) => patch(id, (w) => ({ ...w, tabs: [] })),

    rename: (id, name) => get().update(id, { name }),

    remove: (id) => write(get().workspaces.filter((w) => w.id !== id)),

    open: (id) => {
      const ws = get().workspaces.find((w) => w.id === id)
      if (!ws) return
      const ssh = sshHostIds()
      const tabs: WorkspaceTab[] =
        ws.tabs.length > 0
          ? ws.tabs
          : ws.hostIds.filter((h) => ssh.has(h)).map((hostId) => ({ kind: 'terminal', broadcast: false, panes: [{ kind: 'host', hostId }] }))
      if (tabs.length === 0) return
      void useTabsStore
        .getState()
        .restoreWorkspace(tabs)
        .catch((error) => useToastsStore.getState().push(errorMessage(error)))
    },

    setMonitoring: async (id, on) => {
      const ws = get().workspaces.find((w) => w.id === id)
      if (!ws) return
      const ssh = sshHostIds()
      const group = ws.hostIds.filter((h) => ssh.has(h))
      const mon = useMonitorStore.getState()
      // Cộng/bớt chứ không thay cả tập: bật nhóm B không được lặng lẽ tắt nhóm A
      if (!on) return mon.remove(group)
      const labels = new Map(useDataStore.getState().hosts.map((h) => [h.id, h.label]))
      await mon.add(group.map((h) => ({ id: h, label: labels.get(h) ?? h })))
    }
  }
})
