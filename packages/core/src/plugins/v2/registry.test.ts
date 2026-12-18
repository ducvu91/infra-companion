import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { signPluginEntry, verifyPluginEntry } from '../signing'
import type { RegistryPluginEntry } from '../registry'
import { validateManifestV2 } from './manifest'
import {
  entryMatchesManifest,
  parseRegistryV2,
  pluginSigningPayloadV2,
  signPluginEntryV2,
  validateRegistryV2,
  verifyPluginEntryV2,
  type RegistryPluginEntryV2
} from './registry'

// Khoá sinh lúc chạy — không nhúng PEM mẫu vào repo
function makeKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    pub: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  }
}

const SHA = (c: string) => c.repeat(64)

function rawEntry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'disk-report',
    name: 'Disk report',
    version: '1.0.0',
    apiVersion: 2,
    author: 'Someone',
    category: 'tools',
    permissions: ['hosts.exec'],
    files: [
      { path: 'manifest.json', url: 'https://example.com/p/manifest.json', sha256: SHA('a') },
      { path: 'index.html', url: 'https://example.com/p/index.html', sha256: SHA('b') },
      { path: 'scripts/du-top.sh', url: 'https://example.com/p/scripts/du-top.sh', sha256: SHA('c') }
    ],
    ...over
  }
}

function entryOf(raw: Record<string, unknown>): RegistryPluginEntryV2 {
  const res = validateRegistryV2({ version: 2, plugins: [raw] })
  if (!res.ok || res.plugins.length !== 1) throw new Error(JSON.stringify(res))
  return res.plugins[0]!
}

describe('validateRegistryV2', () => {
  test('entry hợp lệ', () => {
    const e = entryOf(rawEntry())
    expect(e.files.map((f) => f.path)).toEqual(['manifest.json', 'index.html', 'scripts/du-top.sh'])
    expect(e.minAppVersion).toBeNull()
    expect(e.signature).toBeNull()
  })

  test('một entry hỏng chỉ bị bỏ riêng nó', () => {
    const res = validateRegistryV2({ version: 2, plugins: [rawEntry(), rawEntry({ id: 'bad', apiVersion: 1 })] })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.plugins.map((p) => p.id)).toEqual(['disk-report'])
    expect(res.errors).toHaveLength(1)
  })

  test('id trùng: giữ entry đầu', () => {
    const res = validateRegistryV2({ version: 2, plugins: [rawEntry(), rawEntry({ name: 'Impostor' })] })
    expect(res.ok && res.plugins.map((p) => p.name)).toEqual(['Disk report'])
  })

  test.each([
    ['thiếu manifest.json', { files: [{ path: 'index.html', url: 'https://example.com/i.html', sha256: SHA('b') }] }],
    ['đường dẫn thoát gói', { files: [{ path: '../x.js', url: 'https://example.com/x.js', sha256: SHA('b') }] }],
    ['đuôi không được phép', { files: [{ path: 'manifest.json', url: 'https://example.com/m', sha256: SHA('a') }, { path: 'x.exe', url: 'https://example.com/x', sha256: SHA('b') }] }],
    ['trùng file khác hoa thường (Windows)', { files: [{ path: 'manifest.json', url: 'https://example.com/m', sha256: SHA('a') }, { path: 'MANIFEST.json', url: 'https://example.com/m2', sha256: SHA('a') }] }],
    ['URL http', { files: [{ path: 'manifest.json', url: 'http://example.com/m', sha256: SHA('a') }] }],
    ['sha256 sai', { files: [{ path: 'manifest.json', url: 'https://example.com/m', sha256: 'xyz' }] }],
    ['quyền lạ', { permissions: ['network'] }],
    ['minAppVersion sai dạng', { minAppVersion: '>=1.0.0' }]
  ])('bỏ entry: %s', (_name, over) => {
    const res = validateRegistryV2({ version: 2, plugins: [rawEntry(over)] })
    expect(res.ok && res.plugins).toEqual([])
  })

  test('lỗi cấp file làm hỏng cả registry', () => {
    expect(validateRegistryV2({ version: 1, plugins: [] }).ok).toBe(false)
    expect(validateRegistryV2({ version: 2 }).ok).toBe(false)
    expect(parseRegistryV2('{').ok).toBe(false)
  })
})

describe('chữ ký v2', () => {
  const keys = makeKeys()

  test('ký rồi verify được; đổi bất kỳ file nào là hỏng chữ ký', () => {
    const e = entryOf(rawEntry())
    const signed = { ...e, signature: signPluginEntryV2(e, keys.priv) }
    expect(verifyPluginEntryV2(signed, keys.pub)).toBe(true)
    const tampered = { ...signed, files: signed.files.map((f) => (f.path === 'index.html' ? { ...f, sha256: SHA('d') } : f)) }
    expect(verifyPluginEntryV2(tampered, keys.pub)).toBe(false)
    expect(verifyPluginEntryV2({ ...signed, version: '1.0.1' }, keys.pub)).toBe(false)
  })

  test('thứ tự file trong JSON không ảnh hưởng chữ ký', () => {
    const e = entryOf(rawEntry())
    const reversed = { ...e, files: [...e.files].reverse() }
    expect(pluginSigningPayloadV2(e).equals(pluginSigningPayloadV2(reversed))).toBe(true)
  })

  test('khoá khác hoặc thiếu chữ ký → false, không throw', () => {
    const e = entryOf(rawEntry())
    const signed = { ...e, signature: signPluginEntryV2(e, keys.priv) }
    expect(verifyPluginEntryV2(signed, makeKeys().pub)).toBe(false)
    expect(verifyPluginEntryV2(e, keys.pub)).toBe(false)
    expect(verifyPluginEntryV2(signed, 'not a pem')).toBe(false)
  })

  test('chữ ký v1 không dùng được cho v2 và ngược lại', () => {
    const v1: RegistryPluginEntry = {
      id: 'disk-report',
      name: 'Disk report',
      version: '1.0.0',
      description: null,
      author: null,
      files: [{ name: 'manifest.json', url: 'https://example.com/m', sha256: SHA('a') }],
      signature: null
    }
    const v1sig = signPluginEntry(v1, keys.priv)
    const v2 = entryOf(rawEntry({ files: [{ path: 'manifest.json', url: 'https://example.com/m', sha256: SHA('a') }] }))
    expect(verifyPluginEntryV2({ ...v2, signature: v1sig }, keys.pub)).toBe(false)
    expect(verifyPluginEntry({ ...v1, signature: signPluginEntryV2(v2, keys.priv) }, keys.pub)).toBe(false)
  })
})

describe('entryMatchesManifest', () => {
  const manifestRes = validateManifestV2(
    {
      apiVersion: 2,
      id: 'disk-report',
      name: 'Disk report',
      version: '1.0.0',
      permissions: ['hosts.exec'],
      contributes: {
        tabs: [{ id: 'main', title: 'Disk report', entry: 'index.html' }],
        scripts: [{ id: 'du-top', file: 'scripts/du-top.sh', interpreter: 'sh', description: 'du' }]
      }
    },
    'disk-report'
  )
  if (!manifestRes.ok) throw new Error(manifestRes.errors.join('; '))
  const manifest = manifestRes.manifest

  test('khớp', () => {
    expect(entryMatchesManifest(entryOf(rawEntry()), manifest)).toEqual([])
  })

  test('manifest đòi thêm quyền so với registry → dừng cài', () => {
    const errs = entryMatchesManifest(entryOf(rawEntry({ permissions: [] })), manifest)
    expect(errs.join('\n')).toContain('quyền lệch')
  })

  test('manifest cần file registry không có', () => {
    const files = (rawEntry().files as { path: string }[]).filter((f) => f.path !== 'scripts/du-top.sh')
    const errs = entryMatchesManifest(entryOf(rawEntry({ files })), manifest)
    expect(errs.join('\n')).toContain('scripts/du-top.sh')
  })

  test('version lệch', () => {
    expect(entryMatchesManifest(entryOf(rawEntry({ version: '1.0.1' })), manifest).join('\n')).toContain('version lệch')
  })
})

describe('validateRegistryV2 — danh mục và nhãn', () => {
  test('nhãn đi theo entry; danh mục lạ (registry mới hơn app) về "other" thay vì bỏ entry', () => {
    const e = entryOf(rawEntry({ tags: ['log', 'Log', 'nginx'], category: 'future-category' }))
    expect(e.tags).toEqual(['log', 'nginx'])
    expect(e.category).toBe('other')
  })

  test('nhãn chứa HTML → bỏ riêng entry đó', () => {
    const res = validateRegistryV2({ version: 2, plugins: [rawEntry({ tags: ['<script>'] })] })
    expect(res.ok && res.plugins).toEqual([])
    expect(res.ok && res.errors[0]).toContain('tags')
  })
})
