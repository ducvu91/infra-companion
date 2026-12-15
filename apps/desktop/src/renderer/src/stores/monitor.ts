import { create } from 'zustand'
import type { MetricSampleDto } from '@infra/shared'

const HISTORY = 30

export interface HostMonitor {
  hostId: string
  label: string
  sample: MetricSampleDto | null
  loadHistory: number[]
}

interface MonitorStoreState {
  /** Dashboard đang chạy — dock góc phải hiện khi true; CHỈ tắt khi user bấm Dừng
   *  (độc lập với modal toàn cục → mở modal khác không giết monitoring). */
  active: boolean
  data: Record<string, HostMonitor>
  /** Host đang mở modal lịch sử metrics (F32) — null = đóng. */
  historyHostId: string | null
  /** Có cửa sổ monitor TÁCH RỜI đang mở → dock trong app thu gọn lại (đồng bộ từ main qua onDetachedState). */
  detached: boolean
  start: (hosts: { id: string; label: string }[]) => Promise<void>
  /**
   * CỘNG host vào tập đang theo dõi — host đã có giữ nguyên kết nối và số đo (khác `start`, vốn
   * thay cả tập). Dùng cho "giám sát cả nhóm" của Workspaces: bật nhóm B không được tắt nhóm A.
   */
  add: (hosts: { id: string; label: string }[]) => Promise<void>
  /** Bỏ vài host khỏi tập đang theo dõi; hết host thì dừng hẳn như bấm Dừng. */
  remove: (hostIds: string[]) => void
  stop: () => void
  applySample: (sample: MetricSampleDto) => void
  setHistoryHost: (hostId: string | null) => void
  setDetached: (detached: boolean) => void
}

export const useMonitorStore = create<MonitorStoreState>((set, get) => ({
  active: false,
  data: {},
  historyHostId: null,
  detached: false,
  start: async (hosts) => {
    // stopAll trước: start backend dedupe theo hostId nên gọi lại = THAY tập host
    // đang theo dõi, không cộng dồn với tập cũ
    window.infra.monitor.stopAll()
    const data: Record<string, HostMonitor> = {}
    for (const h of hosts) data[h.id] = { hostId: h.id, label: h.label, sample: null, loadHistory: [] }
    set({ data, active: true })
    // gửi kèm label để main dựng thông báo/webhook không cần vault (có thể đang khoá)
    await window.infra.monitor.start(hosts)
  },
  add: async (hosts) => {
    const cur = get()
    const fresh = hosts.filter((h) => !(cur.active && cur.data[h.id]))
    if (fresh.length === 0) return
    const data = { ...(cur.active ? cur.data : {}) }
    for (const h of fresh) data[h.id] = { hostId: h.id, label: h.label, sample: null, loadHistory: [] }
    set({ data, active: true })
    // main bỏ qua host đang theo dõi, nhưng vẫn chuẩn bị kết nối cho từng host gửi sang — chỉ gửi host mới
    await window.infra.monitor.start(fresh)
  },
  remove: (hostIds) => {
    const cur = get()
    const data = { ...cur.data }
    for (const id of hostIds) {
      if (!data[id]) continue
      window.infra.monitor.stop(id)
      delete data[id]
    }
    if (Object.keys(data).length === 0) get().stop()
    else set({ data })
  },
  stop: () => {
    window.infra.monitor.stopAll()
    set({ active: false, data: {}, detached: false })
  },
  applySample: (sample) =>
    set((prev) => {
      const cur = prev.data[sample.hostId]
      if (!cur) return prev
      const loadHistory =
        sample.load1 !== null ? [...cur.loadHistory, sample.load1].slice(-HISTORY) : cur.loadHistory
      return { data: { ...prev.data, [sample.hostId]: { ...cur, sample, loadHistory } } }
    }),
  setHistoryHost: (hostId) => set({ historyHostId: hostId }),
  setDetached: (detached) => set({ detached })
}))
