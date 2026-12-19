import { create } from 'zustand'
import type { PluginV2ActiveThemeDto, PluginV2TerminalPalette, PluginV2ThemeProblem } from '@infra/shared'
import { useSettingsStore, type ThemeMode } from './settings'

/**
 * Theme plugin đang tô giao diện app (docs/PLUGIN-V2.md, mục "Theme"). `PluginThemeHost` là nơi duy
 * nhất ghi store này: nó nạp CSS, đặt thuộc tính trên <html>, gỡ khi theme hết dùng được.
 */

interface PluginThemeState {
  /** Theme đang tô (CSS đã nạp xong). null = theme có sẵn. */
  active: PluginV2ActiveThemeDto | null
  /** Theme đã chọn trong Cài đặt mà không dùng được lúc này: vì sao (Cài đặt nói lại cho người dùng). */
  problem: PluginV2ThemeProblem | null
}

export const usePluginThemeStore = create<PluginThemeState>(() => ({ active: null, problem: null }))

/** dark / light / neon đang thật sự áp: theme gốc của theme plugin, hoặc theme có sẵn đã chọn. */
export function useEffectiveTheme(): ThemeMode {
  const base = usePluginThemeStore((s) => s.active?.base ?? null)
  const theme = useSettingsStore((s) => s.theme)
  return base ?? theme
}

/** Như `useEffectiveTheme` nhưng đọc một lần (ngoài React). */
export function effectiveTheme(): ThemeMode {
  return usePluginThemeStore.getState().active?.base ?? useSettingsStore.getState().theme
}

/** Bảng màu terminal của theme plugin đang dùng (null = theo theme gốc). */
export function useTerminalPalette(): PluginV2TerminalPalette | null {
  return usePluginThemeStore((s) => s.active?.terminal ?? null)
}
