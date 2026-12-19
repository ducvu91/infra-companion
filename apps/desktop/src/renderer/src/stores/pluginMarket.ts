import { create } from 'zustand'
import type { MarketplaceV2Dto, PluginV2CodeResult, PluginV2GithubResult, PluginV2InstallResult } from '@infra/shared'
import { usePluginsV2Store } from './pluginsV2'
import { errorMessage, useToastsStore } from './toasts'

/**
 * Marketplace v2 + nguồn plugin ở renderer (docs/PLUGIN-V2.md, mục "Phân phối"). Như store plugin v2:
 * chỉ hiện và chuyển lời, mọi kiểm tra (chữ ký, mã, quyền) ở main. Không có bí mật ở đây: mã kích
 * hoạt người dùng dán vào đi thẳng sang main, không giữ trong store.
 */

export interface GithubFlow {
  sourceId: string
  userCode: string
  expiresAt: number
  /** Câu lỗi đã dịch (null = đang chờ). */
  error: string | null
}

interface PluginMarketState {
  market: MarketplaceV2Dto | null
  loading: boolean
  refreshing: boolean
  /** `${sourceId}:${pluginId}` đang cài. */
  installing: string | null
  codeOpen: boolean
  github: GithubFlow | null
  /** Hộp "Mua" / "Xin mã" đang mở; `pluginId` null = liên hệ chung của nguồn (từ hộp 🔑). */
  buy: BuyTarget | null
  load: () => Promise<void>
  refresh: () => Promise<void>
  install: (sourceId: string, pluginId: string) => Promise<PluginV2InstallResult | null>
  addCode: (text: string) => Promise<PluginV2CodeResult | null>
  removeSource: (sourceId: string) => Promise<void>
  removeLicense: (lid: string) => Promise<void>
  githubStart: (sourceId: string) => Promise<void>
  githubCancel: () => void
  githubSignOut: (sourceId: string) => Promise<void>
  setCodeOpen: (open: boolean) => void
  openBuy: (sourceId: string, pluginId: string | null) => void
  closeBuy: () => void
}

export interface BuyTarget {
  sourceId: string
  pluginId: string | null
}

const toast = (message: string, kind: 'error' | 'info' = 'error'): void => useToastsStore.getState().push(message, kind)

/** Câu đã dịch cho từng kết quả — App gắn vào lúc khởi động để store không phụ thuộc hook i18n. */
export interface MarketTexts {
  install: (r: Extract<PluginV2InstallResult, { ok: false }>) => string
  installed: (name: string, version: string, updated: boolean) => string
  githubStart: (error: string, detail: string | null) => string
  githubResult: (r: PluginV2GithubResult) => string
}
let texts: MarketTexts = {
  install: (r) => `${r.error}${r.detail ? `: ${r.detail}` : ''}`,
  installed: (name, version) => `${name} ${version}`,
  githubStart: (error) => error,
  githubResult: (r) => (r.ok ? 'ok' : r.error)
}
export function setMarketTexts(next: MarketTexts): void {
  texts = next
}

export const usePluginMarketStore = create<PluginMarketState>((set, get) => ({
  market: null,
  loading: false,
  refreshing: false,
  installing: null,
  codeOpen: false,
  github: null,
  buy: null,

  load: async () => {
    set({ loading: true })
    try {
      set({ market: await window.infra.pluginsV2.marketplace() })
    } catch (error) {
      toast(errorMessage(error))
    } finally {
      set({ loading: false })
    }
  },

  refresh: async () => {
    if (get().refreshing) return
    set({ refreshing: true })
    try {
      set({ market: await window.infra.pluginsV2.refreshSources() })
      await usePluginsV2Store.getState().load()
    } catch (error) {
      toast(errorMessage(error))
    } finally {
      set({ refreshing: false })
    }
  },

  install: async (sourceId, pluginId) => {
    if (get().installing) return null
    set({ installing: `${sourceId}:${pluginId}` })
    try {
      const r = await window.infra.pluginsV2.install(sourceId, pluginId)
      set({ market: r.marketplace })
      if (!r.ok) {
        toast(texts.install(r))
        return r
      }
      usePluginsV2Store.getState().apply(r.overview)
      const p = r.overview.plugins.find((x) => x.id === pluginId)
      toast(texts.installed(p?.name ?? pluginId, p?.version ?? '', r.updated), 'info')
      // Cài mới: mở luôn hộp "Cho phép plugin…" (bật = đồng ý quyền + script). Cập nhật thì plugin
      // đang bật chạy tiếp nếu quyền / script không đổi; đổi thì thẻ plugin báo cần duyệt lại.
      if (!r.updated && p && !p.enabled) await usePluginsV2Store.getState().setEnabled(pluginId, true)
      return r
    } catch (error) {
      toast(errorMessage(error))
      return null
    } finally {
      set({ installing: null })
    }
  },

  addCode: async (text) => {
    try {
      const r = await window.infra.pluginsV2.addCode(text)
      set({ market: r.marketplace })
      return r
    } catch (error) {
      toast(errorMessage(error))
      return null
    }
  },

  removeSource: async (sourceId) => {
    try {
      set({ market: await window.infra.pluginsV2.removeSource(sourceId) })
      await usePluginsV2Store.getState().load()
    } catch (error) {
      toast(errorMessage(error))
    }
  },

  removeLicense: async (lid) => {
    try {
      set({ market: await window.infra.pluginsV2.removeLicense(lid) })
      await usePluginsV2Store.getState().load()
    } catch (error) {
      toast(errorMessage(error))
    }
  },

  githubStart: async (sourceId) => {
    try {
      const start = await window.infra.pluginsV2.githubStart(sourceId)
      if (!start.ok) {
        toast(texts.githubStart(start.error, start.detail))
        return
      }
      set({ github: { sourceId, userCode: start.userCode, expiresAt: start.expiresAt, error: null } })
      const r = await window.infra.pluginsV2.githubWait(sourceId)
      set({ market: r.marketplace })
      // Người dùng đã đóng hộp / bắt đầu lại cho nguồn khác: kết quả này không còn ai chờ
      if (get().github?.sourceId !== sourceId || get().github?.userCode !== start.userCode) return
      if (r.ok) {
        set({ github: null })
        toast(texts.githubResult(r), 'info')
        await usePluginsV2Store.getState().load()
      } else if (r.error === 'canceled') set({ github: null })
      else set({ github: { sourceId, userCode: start.userCode, expiresAt: start.expiresAt, error: texts.githubResult(r) } })
    } catch (error) {
      set({ github: null })
      toast(errorMessage(error))
    }
  },

  githubCancel: () => {
    const flow = get().github
    if (flow && flow.error === null) window.infra.pluginsV2.githubCancel(flow.sourceId)
    set({ github: null })
  },

  githubSignOut: async (sourceId) => {
    try {
      set({ market: await window.infra.pluginsV2.githubSignOut(sourceId) })
      await usePluginsV2Store.getState().load()
    } catch (error) {
      toast(errorMessage(error))
    }
  },

  setCodeOpen: (open) => set({ codeOpen: open }),
  openBuy: (sourceId, pluginId) => set({ buy: { sourceId, pluginId } }),
  closeBuy: () => set({ buy: null })
}))
