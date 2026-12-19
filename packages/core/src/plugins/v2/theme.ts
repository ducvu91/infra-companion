import { createHash } from 'node:crypto'
import { THEME_ASSET_EXTENSIONS, assetExtension, normalizeAssetPath } from './assets'
import type { PluginManifestV2, PluginThemeV2 } from './manifest'

/**
 * Theme plugin cho chính giao diện app (docs/PLUGIN-V2.md, mục "Theme"). Thuần → test được.
 *
 * CSS của theme là tự do (người dùng đã chọn vậy), nên thứ chặn nằm ở chỗ khác, và mỗi chỗ là một
 * hàm ở đây:
 * - trang app chỉ nạp được file trong THƯ MỤC của file style của theme ĐANG DÙNG (`isThemeAssetAllowed`,
 *   `appMayLoadPluginFile`), không phải cả gói;
 * - mọi file đó được ghim bằng một digest (`themeDigest`) giống script: bản cập nhật đổi một byte CSS,
 *   font hay ảnh là theme tắt chờ người dùng duyệt lại.
 */

/** Một file CSS của theme hiện nguyên văn trong hộp đồng ý: quá cỡ này thì không ai đọc nổi. */
export const THEME_STYLE_MAX_BYTES = 512 * 1024
/** Trần số file / tổng byte trong phạm vi một theme (quét gói đọc hết để tính digest). */
export const THEME_SCOPE_MAX_FILES = 64
export const THEME_SCOPE_MAX_BYTES = 16 * 1024 * 1024

/** Một file trong phạm vi theme, kèm sha256 nội dung lúc quét. */
export interface ThemeFileEntry {
  path: string
  size: number
  sha256: string
}

/** Kiểu request của trang app (Electron `resourceType`) được nạp file theme. */
const THEME_REQUEST_TYPES = ['stylesheet', 'font', 'image', 'other'] as const

/** Thư mục chứa file style, kèm `/` ở cuối; '' = gốc gói. */
export function themeScopeDir(style: string): string {
  const i = style.lastIndexOf('/')
  return i < 0 ? '' : style.slice(0, i + 1)
}

/**
 * File `path` (đường dẫn tương đối đã chuẩn hoá) có thuộc theme này không: chính file style, ảnh xem
 * trước, hoặc CSS / font / ảnh nằm trong thư mục của file style (kể cả thư mục con).
 */
export function isThemeAssetAllowed(theme: Pick<PluginThemeV2, 'style' | 'preview'>, path: string): boolean {
  if (normalizeAssetPath(path) !== path) return false
  if (path === theme.style || (theme.preview !== null && path === theme.preview)) return true
  if (!(THEME_ASSET_EXTENSIONS as readonly string[]).includes(assetExtension(path))) return false
  return path.startsWith(themeScopeDir(theme.style))
}

/** Lọc danh sách file trong gói ra những file thuộc theme, đã sắp xếp. */
export function themeScopeFiles(theme: Pick<PluginThemeV2, 'style' | 'preview'>, files: readonly string[]): string[] {
  return [...new Set(files.filter((f) => isThemeAssetAllowed(theme, f)))].sort()
}

/** Dấu của cả theme: đổi nội dung, thêm hay bớt một file trong phạm vi đều ra dấu khác. */
export function themeDigest(entries: readonly ThemeFileEntry[]): string {
  const rows = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((e) => [e.path, e.sha256])
  return createHash('sha256').update(JSON.stringify(rows), 'utf8').digest('hex')
}

/** Icon của plugin và của từng tab: Plugin Center hiện chúng kể cả khi plugin đang tắt. */
export function pluginIconPaths(manifest: Pick<PluginManifestV2, 'icon' | 'contributes'>): string[] {
  const out: string[] = []
  if (manifest.icon?.kind === 'file') out.push(manifest.icon.value)
  for (const t of manifest.contributes.tabs) if (t.icon?.kind === 'file') out.push(t.icon.value)
  return out
}

export interface AppPluginRequest {
  /** `resourceType` của Electron (`stylesheet`, `font`, `image`, `script`, `xhr`…). */
  resourceType: string
  /** Đường dẫn tương đối đã chuẩn hoá (`pluginAssetPathOf`). */
  path: string
  manifest: Pick<PluginManifestV2, 'icon' | 'contributes'>
  /**
   * Theme của plugin này dùng được: plugin bật, hợp phiên bản app, đồng ý còn hiệu lực và có quyền
   * `theme`, chạy được trên máy này (plugin hạn chế: đã mở khoá).
   */
  themesUsable: boolean
  /** Id theme của plugin này đang được dùng; null = plugin này không có theme đang dùng. */
  activeThemeId: string | null
  /**
   * File đã ghim của theme đang dùng (lúc quét). File nằm trong thư mục theme mà không có trong danh
   * sách (vừa chép vào sau lần quét) thì không nạp: chưa ai duyệt nó.
   */
  activeThemeFiles: readonly string[]
}

/**
 * Trang app (KHÔNG phải iframe plugin) có được nạp file này của plugin không. Icon luôn được (Plugin
 * Center); ảnh xem trước khi theme dùng được (Cài đặt → Giao diện); còn lại chỉ file đã ghim của theme
 * đang dùng. Script, fetch, media… của trang app tới gói plugin thì không bao giờ.
 */
export function appMayLoadPluginFile(req: AppPluginRequest): boolean {
  if (normalizeAssetPath(req.path) !== req.path) return false
  const themes = req.manifest.contributes.themes
  if (req.resourceType === 'image' && pluginIconPaths(req.manifest).includes(req.path)) return true
  if (!req.themesUsable) return false
  if (req.resourceType === 'image' && themes.some((t) => t.preview === req.path)) return true
  if (!(THEME_REQUEST_TYPES as readonly string[]).includes(req.resourceType)) return false
  const theme = req.activeThemeId === null ? undefined : themes.find((t) => t.id === req.activeThemeId)
  return theme !== undefined && isThemeAssetAllowed(theme, req.path) && req.activeThemeFiles.includes(req.path)
}
