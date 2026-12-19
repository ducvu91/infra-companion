import type { PluginV2Dto, PluginV2Lang, PluginV2TerminalPalette, PluginV2ThemeDto, PluginV2ThemeProblem } from './pluginsV2'

/**
 * Theme plugin (docs/PLUGIN-V2.md, mục "Theme"): phần quyết định dùng chung cho main, renderer và
 * test. Thuần, không DOM, không Electron. Renderer không import được `@infra/core` nên mấy hàm cần ở
 * cả hai phía nằm ở đây; test ở `packages/core/src/plugins/v2/theme.test.ts`.
 */

/** Khoá bảng màu xterm một theme plugin được đặt (tên đúng như `ITheme` của xterm). */
export const TERMINAL_PALETTE_KEYS = [
  'background',
  'foreground',
  'cursor',
  'cursorAccent',
  'selectionBackground',
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite'
] as const

export type TerminalPaletteKey = (typeof TERMINAL_PALETTE_KEYS)[number]

/** Màu trong manifest theme: chỉ hex `#rgb`, `#rrggbb`, `#rrggbbaa`. */
export const THEME_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/

const REF_PART_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** `<pluginId>/<themeId>`: giá trị lưu trong cài đặt và gắn vào `data-theme-plugin`. */
export function themeRef(pluginId: string, themeId: string): string {
  return `${pluginId}/${themeId}`
}

/** Đọc lại `<pluginId>/<themeId>`. Sai dạng (sửa tay localStorage, bản cũ) → null. */
export function parseThemeRef(raw: unknown): { pluginId: string; themeId: string } | null {
  if (typeof raw !== 'string' || raw.length > 106) return null
  const parts = raw.split('/')
  if (parts.length !== 2) return null
  const [pluginId, themeId] = parts as [string, string]
  if (!REF_PART_RE.test(pluginId) || pluginId.length > 64) return null
  if (!REF_PART_RE.test(themeId) || themeId.length > 40) return null
  return { pluginId, themeId }
}

/**
 * Bảng màu terminal khi theme plugin đang dùng: lấy của theme gốc, khoá nào theme khai (và đúng dạng
 * hex) thì thay. Không đổi `base`. Khoá lạ hay giá trị sai bị bỏ qua: manifest đã kiểm, đây là lớp
 * phòng thủ cho dữ liệu đi qua IPC.
 */
export function mergeTerminalPalette<T extends object>(base: T, palette: PluginV2TerminalPalette | null | undefined): T {
  if (!palette) return base
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const key of TERMINAL_PALETTE_KEYS) {
    const value = palette[key]
    if (typeof value === 'string' && THEME_COLOR_RE.test(value)) out[key] = value
  }
  return out as T
}

/** Tên theme theo ngôn ngữ giao diện, rơi về `name` gốc. */
export function themeDisplayName(theme: Pick<PluginV2ThemeDto, 'name' | 'names'>, lang: string): string {
  return theme.names[lang as PluginV2Lang] ?? theme.name
}

/**
 * Theme `<pluginId>/<themeId>` dùng được chưa, nếu chưa thì vì sao. Main kiểm lại y vậy trước khi
 * phục vụ file theme (renderer không phải nơi quyết định).
 */
export function pluginThemeProblem(plugins: readonly PluginV2Dto[], ref: string): PluginV2ThemeProblem | null {
  const parsed = parseThemeRef(ref)
  if (!parsed) return 'missing'
  const p = plugins.find((x) => x.id === parsed.pluginId)
  if (!p || !p.themes.some((t) => t.id === parsed.themeId)) return 'missing'
  if (!p.compatible) return 'incompatible'
  // Thứ tự = việc người dùng làm được trước: bật plugin rồi mới tới hộp đồng ý, mở khoá vault
  if (!p.enabled) return 'disabled'
  if (p.consent !== 'ok') return 'needs-consent'
  if (!p.permissions.includes('theme')) return 'no-permission'
  if (p.origin && p.origin.status !== 'ok') return p.origin.status === 'vault-locked' ? 'vault-locked' : 'locked'
  return null
}

/** Theme plugin dùng được ngay (liệt kê trong Cài đặt → Giao diện). */
export function usablePluginThemes(plugins: readonly PluginV2Dto[]): { plugin: PluginV2Dto; theme: PluginV2ThemeDto; ref: string }[] {
  const out: { plugin: PluginV2Dto; theme: PluginV2ThemeDto; ref: string }[] = []
  for (const p of plugins) {
    for (const t of p.themes) {
      const ref = themeRef(p.id, t.id)
      if (pluginThemeProblem(plugins, ref) === null) out.push({ plugin: p, theme: t, ref })
    }
  }
  return out
}

/**
 * Giá trị `data-view` trên `<html>`: tab đang hiện cho theme bám vào. `home` = không tab nào (Dashboard
 * / trang chính), `terminal`, `sftp`, `vnc`, `plugin:<id>`, `tool:<loại tab công cụ>`.
 */
export function appViewOf(tab: { kind: string; pluginId?: string } | null | undefined): string {
  if (!tab) return 'home'
  if (tab.kind === 'terminal' || tab.kind === 'sftp' || tab.kind === 'vnc') return tab.kind
  if (tab.kind === 'plugin') return tab.pluginId ? `plugin:${tab.pluginId}` : 'plugin'
  return `tool:${tab.kind}`
}
