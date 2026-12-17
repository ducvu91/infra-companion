import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { BG_PRESET_IDS, BG_PRESET_OFF, isBgPresetId, resolveBackground } from '@infra/shared'

/** Ảnh nền có sẵn: logic ở `packages/shared` (renderer không import được core). */

describe('resolveBackground', () => {
  test('chưa chọn ảnh có sẵn: dùng ảnh riêng nếu có (người nâng cấp từ bản cũ giữ nguyên ảnh)', () => {
    expect(resolveBackground(null, true)).toEqual({ kind: 'custom' })
    expect(resolveBackground(null, false)).toEqual({ kind: 'none' })
  })

  test('ảnh có sẵn được ưu tiên dù vẫn còn giữ ảnh riêng', () => {
    expect(resolveBackground('moonlit-desk', true)).toEqual({ kind: 'preset', id: 'moonlit-desk' })
    expect(resolveBackground('moonlit-desk', false)).toEqual({ kind: 'preset', id: 'moonlit-desk' })
  })

  test('tắt ảnh nền thì không tự hiện lại ảnh riêng', () => {
    expect(resolveBackground(BG_PRESET_OFF, true)).toEqual({ kind: 'none' })
  })

  test('mã lạ (ảnh đã gỡ ở bản khác) không làm hỏng: về ảnh riêng hoặc không có ảnh', () => {
    expect(resolveBackground('khong-con-nua', true)).toEqual({ kind: 'custom' })
    expect(resolveBackground('khong-con-nua', false)).toEqual({ kind: 'none' })
  })
})

describe('danh sách ảnh có sẵn', () => {
  test('mã không trùng nhau và không đụng giá trị "tắt"', () => {
    expect(new Set(BG_PRESET_IDS).size).toBe(BG_PRESET_IDS.length)
    expect(isBgPresetId(BG_PRESET_OFF)).toBe(false)
  })

  test('mỗi mã có đủ file ảnh lớn và ảnh thu nhỏ', () => {
    const dir = resolve(__dirname, '../../../../apps/desktop/src/renderer/src/assets/backgrounds')
    for (const id of BG_PRESET_IDS) {
      expect(existsSync(resolve(dir, `${id}.webp`)), id).toBe(true)
      expect(existsSync(resolve(dir, `${id}-thumb.webp`)), `${id}-thumb`).toBe(true)
    }
  })
})
