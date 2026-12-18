import { afterAll, describe, expect, test } from 'vitest'
import { PLUGIN_STORAGE_MAX_BYTES, PluginStorageQuotaError } from '../plugins/v2/rpc'
import type { VaultService as VaultServiceType } from './VaultService'
import { vaultTemplate } from './testVaultTemplate'

/**
 * Plugin v2 — kho dữ liệu riêng của từng plugin (vault v25). Cần `node:sqlite` nên tự skip trên
 * Node 20; chạy đủ bằng Node của Electron (xem CLAUDE.md mục Test).
 */
let VaultService: typeof VaultServiceType | null = null
try {
  await import('node:sqlite')
  VaultService = (await import('./VaultService')).VaultService
} catch {
  // node:sqlite không có trên runtime này
}

const vaults = VaultService ? vaultTemplate(VaultService, 'plugindata') : null
afterAll(() => vaults?.dispose())

type RawDb = { prepare(sql: string): { all(...a: unknown[]): unknown[] } }
const rawDb = (v: VaultServiceType): RawDb => (v as unknown as { ensureDb(): RawDb }).ensureDb()

describe.skipIf(VaultService === null)('vault — kho dữ liệu plugin v2', () => {
  test('ghi, đọc, ghi đè, xoá; giá trị JSON giữ nguyên hình', () => {
    const vault = vaults!.make()
    const value = { runs: [1, 2], note: 'Nhật ký tiếng Việt ✓', nested: { ok: true, n: null } }
    vault.pluginDataSet('disk-report', 'history:app-01', value)
    expect(vault.pluginDataGet('disk-report', 'history:app-01')).toEqual(value)
    vault.pluginDataSet('disk-report', 'history:app-01', 'v2')
    expect(vault.pluginDataGet('disk-report', 'history:app-01')).toBe('v2')
    vault.pluginDataDelete('disk-report', 'history:app-01')
    expect(vault.pluginDataGet('disk-report', 'history:app-01')).toBeUndefined()
  })

  test('giá trị nằm trên đĩa ở dạng mã hoá, khoá thì để trần', () => {
    const vault = vaults!.make()
    vault.pluginDataSet('disk-report', 'note', 'chuoi-bi-mat-de-tim')
    const rows = rawDb(vault).prepare('SELECT key, value_enc FROM plugin_data').all() as Array<{ key: string; value_enc: string }>
    expect(rows).toHaveLength(1)
    expect(rows[0]!.key).toBe('note')
    expect(rows[0]!.value_enc).not.toContain('chuoi-bi-mat-de-tim')
  })

  test('kho tách theo plugin; xoá sạch chỉ xoá của plugin đó', () => {
    const vault = vaults!.make()
    vault.pluginDataSet('disk-report', 'k', 1)
    vault.pluginDataSet('other', 'k', 2)
    expect(vault.pluginDataGet('other', 'k')).toBe(2)
    vault.pluginDataClear('disk-report')
    expect(vault.pluginDataKeys('disk-report', null)).toEqual([])
    expect(vault.pluginDataKeys('other', null)).toEqual(['k'])
  })

  test('liệt kê theo tiền tố: "_" là ký tự thường, không phải ký tự đại diện', () => {
    const vault = vaults!.make()
    for (const k of ['a_b', 'axb', 'a_c', 'b']) vault.pluginDataSet('disk-report', k, k)
    expect(vault.pluginDataKeys('disk-report', 'a_')).toEqual(['a_b', 'a_c'])
    expect(vault.pluginDataKeys('disk-report', null)).toEqual(['a_b', 'a_c', 'axb', 'b'])
  })

  test(`trần ${PLUGIN_STORAGE_MAX_BYTES / 1024 / 1024} MiB mỗi plugin; ghi đè khoá cũ không bị tính hai lần`, () => {
    const vault = vaults!.make()
    const big = 'x'.repeat(Math.floor(PLUGIN_STORAGE_MAX_BYTES * 0.6))
    vault.pluginDataSet('disk-report', 'big', big)
    expect(() => vault.pluginDataSet('disk-report', 'big2', big)).toThrow(PluginStorageQuotaError)
    expect(vault.pluginDataKeys('disk-report', null)).toEqual(['big'])
    vault.pluginDataSet('disk-report', 'big', 'small')
    vault.pluginDataSet('other', 'big', 'kho plugin khác không bị ảnh hưởng')
    expect(vault.pluginDataGet('disk-report', 'big')).toBe('small')
  })

  test('vault khoá → mọi thao tác ném, kể cả liệt kê (không trả kho "rỗng" giả)', () => {
    const vault = vaults!.make()
    vault.pluginDataSet('disk-report', 'k', 1)
    vault.lock()
    expect(() => vault.pluginDataGet('disk-report', 'k')).toThrow()
    expect(() => vault.pluginDataSet('disk-report', 'k', 2)).toThrow()
    expect(() => vault.pluginDataKeys('disk-report', null)).toThrow()
    expect(() => vault.pluginDataDelete('disk-report', 'k')).toThrow()
  })
})

describe.skipIf(VaultService === null)('vault — bí mật phân phối plugin v2 (v26)', () => {
  test('ghi, đọc, liệt kê theo loại, xoá; các loại không lẫn nhau', () => {
    const vault = vaults!.make()
    vault.pluginSecretSet('license', 'LIC0000000000001', 'IPL1.ma-kich-hoat')
    vault.pluginSecretSet('ck', 'log-tool', '{"version":"1.0.0"}')
    vault.pluginSecretSet('license', 'LIC0000000000001', 'IPL1.ma-moi')
    expect(vault.pluginSecretGet('license', 'LIC0000000000001')).toBe('IPL1.ma-moi')
    expect(vault.pluginSecretKeys('license')).toEqual(['LIC0000000000001'])
    expect(vault.pluginSecretKeys('github')).toEqual([])
    vault.pluginSecretDelete('license', 'LIC0000000000001')
    expect(vault.pluginSecretGet('license', 'LIC0000000000001')).toBeNull()
    expect(vault.pluginSecretGet('ck', 'log-tool')).toBe('{"version":"1.0.0"}')
  })

  test('giá trị nằm trong DB ở dạng mã hoá', () => {
    const vault = vaults!.make()
    vault.pluginSecretSet('github', 'abcdefabcdef', 'ghu_token-de-tim-trong-db')
    const rows = rawDb(vault).prepare('SELECT value_enc FROM plugin_secrets').all() as Array<{ value_enc: string }>
    expect(rows.length).toBe(1)
    expect(rows[0]!.value_enc).not.toContain('ghu_token-de-tim-trong-db')
  })

  test('KHÔNG đi theo sync: snapshot không chứa giá trị nào của bảng này', () => {
    const vault = vaults!.make()
    vault.pluginSecretSet('ck', 'log-tool', 'khoa-noi-dung-khong-duoc-sync')
    expect(JSON.stringify(vault.exportSnapshot())).not.toContain('khoa-noi-dung-khong-duoc-sync')
  })

  test('vault khoá → ném', () => {
    const vault = vaults!.make()
    vault.lock()
    expect(() => vault.pluginSecretGet('license', 'x')).toThrow()
    expect(() => vault.pluginSecretSet('license', 'x', 'y')).toThrow()
    expect(() => vault.pluginSecretKeys('license')).toThrow()
  })
})
