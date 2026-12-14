import { create } from 'zustand'
import { emptyInfraMapConfig, type HostScanDto, type InfraMapConfigDto, type InfraMapScanProgressDto } from '@infra/shared'
import { errorMessage, useToastsStore } from './toasts'

/**
 * Sơ đồ hạ tầng — store renderer. Kho thật ở main (`infra-map.json`): lần quét gần nhất của từng
 * host + cấu hình sơ đồ (vị trí, node / đường tự vẽ). Đồ thị KHÔNG nằm ở đây: component dựng nó
 * bằng `buildInfraGraph` từ store này + store dữ liệu, để đổi host/tunnel là sơ đồ theo ngay.
 */
interface InfraMapState {
  scans: Record<string, HostScanDto>
  config: InfraMapConfigDto
  loaded: boolean
  /** Đợt quét đang chạy; null = không chạy. */
  progress: InfraMapScanProgressDto | null
  load: () => Promise<void>
  scan: (hostIds: string[]) => Promise<HostScanDto[]>
  /** Sửa cấu hình (gộp nông) rồi lưu — main làm sạch và trả lại bản đã lưu. */
  saveConfig: (patch: Partial<InfraMapConfigDto>) => Promise<void>
  applyProgress: (p: InfraMapScanProgressDto) => void
}

export const useInfraMapStore = create<InfraMapState>((set, get) => ({
  scans: {},
  config: emptyInfraMapConfig(),
  loaded: false,
  progress: null,
  load: async () => {
    const { scans, config } = await window.infra.infraMap.list()
    set({ scans: Object.fromEntries(scans.map((s) => [s.hostId, s])), config, loaded: true })
  },
  scan: async (hostIds) => {
    if (hostIds.length === 0) return []
    set({ progress: { hostId: '', done: 0, total: hostIds.length } })
    try {
      const results = await window.infra.infraMap.scan(hostIds)
      if (results.length > 0) {
        const scans = { ...get().scans }
        for (const r of results) scans[r.hostId] = r
        set({ scans })
      }
      return results
    } catch (error) {
      useToastsStore.getState().push(errorMessage(error))
      return []
    } finally {
      set({ progress: null })
    }
  },
  saveConfig: async (patch) => {
    const next = { ...get().config, ...patch }
    set({ config: next })
    try {
      const saved = await window.infra.infraMap.saveConfig(next)
      set({ config: saved })
    } catch (error) {
      useToastsStore.getState().push(errorMessage(error))
    }
  },
  applyProgress: (p) =>
    set((s) => {
      const out: Partial<InfraMapState> = {}
      // Kết quả từng host vào ngay (sơ đồ cập nhật dần), kể cả lượt quét nền do main tự chạy
      if (p.result) out.scans = { ...s.scans, [p.result.hostId]: p.result }
      // Thanh tiến độ chỉ dành cho lượt người dùng bấm — quét nền không được làm nó nhấp nháy
      if (!p.background && s.progress) out.progress = { hostId: p.hostId, done: p.done, total: p.total }
      return out
    })
}))
