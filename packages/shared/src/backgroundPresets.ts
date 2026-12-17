/**
 * Ảnh nền có sẵn trong app (Cài đặt → Ảnh nền).
 *
 * Ở đây chỉ có MÃ và thứ tự; file ảnh nằm trong renderer (`lib/backgroundArt.ts`). Lưu mã chứ không
 * lưu đường dẫn: tên file ảnh mang hash của bản build, bản sau là đường dẫn cũ chết.
 */
export const BG_PRESET_IDS = [
  'moonlit-desk',
  'neon-datacenter',
  'gothic-library',
  'violet-server-room',
  'castle-night',
  // Bốn tấm SÁNG, hợp theme sáng (các tấm trên đều tối)
  'blossom-room',
  'sunny-desk',
  'wisteria-lab',
  'crystal-lab'
] as const

export type BgPresetId = (typeof BG_PRESET_IDS)[number]

/** Giá trị khoá lưu khi user TẮT ảnh nền mà vẫn còn giữ ảnh riêng đã tải lên. */
export const BG_PRESET_OFF = 'off'

export type BackgroundChoice = { kind: 'preset'; id: BgPresetId } | { kind: 'custom' } | { kind: 'none' }

export function isBgPresetId(v: string | null): v is BgPresetId {
  return v !== null && (BG_PRESET_IDS as readonly string[]).includes(v)
}

/**
 * Đang hiện ảnh nào, từ 2 khoá đã lưu: mã ảnh có sẵn và ảnh riêng của user.
 *
 * Hai thứ lưu TÁCH nhau để bấm thử ảnh có sẵn không làm mất ảnh riêng (user có thể đã xoá file gốc).
 * Mã lạ (ảnh bị gỡ ở bản sau, hoặc hạ phiên bản) coi như chưa chọn ảnh có sẵn → về ảnh riêng nếu có.
 */
export function resolveBackground(storedPreset: string | null, hasCustom: boolean): BackgroundChoice {
  if (isBgPresetId(storedPreset)) return { kind: 'preset', id: storedPreset }
  if (storedPreset === BG_PRESET_OFF) return { kind: 'none' }
  return hasCustom ? { kind: 'custom' } : { kind: 'none' }
}
