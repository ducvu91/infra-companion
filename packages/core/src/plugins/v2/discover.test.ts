import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { discoverPluginsV2, pluginFilePath } from './discover'
import { scriptDigest } from './script'

const roots: string[] = []
function newDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'infra-plugins-v2-'))
  roots.push(dir)
  return dir
}
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

function write(root: string, rel: string, content: string): void {
  const full = join(root, ...rel.split('/'))
  mkdirSync(dirname(full), { recursive: true })
  writeFileSync(full, content)
}

function manifest(id: string, over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    apiVersion: 2,
    id,
    name: 'Disk report',
    version: '1.0.0',
    permissions: ['hosts.exec'],
    contributes: {
      tabs: [{ id: 'main', title: 'Disk report', entry: 'index.html' }],
      scripts: [{ id: 'du', file: 'scripts/du.sh', interpreter: 'sh', description: 'du' }]
    },
    ...over
  })
}

describe('discoverPluginsV2', () => {
  test('plugin đủ file: hợp lệ, có digest script', () => {
    const root = newDir()
    write(root, 'disk-report/manifest.json', manifest('disk-report'))
    write(root, 'disk-report/index.html', '<!doctype html>')
    write(root, 'disk-report/scripts/du.sh', 'du -sh /')
    const res = discoverPluginsV2(root)
    expect(res.invalid).toEqual([])
    expect(res.valid).toHaveLength(1)
    expect(res.valid[0]!.scriptDigests).toEqual({ du: scriptDigest('du -sh /') })
    expect(res.valid[0]!.modifiedAt).toBeGreaterThan(0)
  })

  test('bỏ qua plugin v1 và thư mục không có manifest; không đụng file lẻ', () => {
    const root = newDir()
    write(root, 'old-plugin/manifest.json', JSON.stringify({ id: 'old-plugin', name: 'Old', version: '1.0.0' }))
    mkdirSync(join(root, 'empty-dir'))
    write(root, 'state.json', '{}')
    expect(discoverPluginsV2(root)).toEqual({ valid: [], invalid: [] })
  })

  test('thiếu file entry hoặc script → không hợp lệ, nói rõ file nào', () => {
    const root = newDir()
    write(root, 'disk-report/manifest.json', manifest('disk-report'))
    const res = discoverPluginsV2(root)
    expect(res.valid).toEqual([])
    expect(res.invalid[0]!.errors.join('\n')).toContain('index.html')
    expect(res.invalid[0]!.errors.join('\n')).toContain('scripts/du.sh')
  })

  test('apiVersion lạ → báo, không lặng lẽ bỏ', () => {
    const root = newDir()
    write(root, 'future/manifest.json', JSON.stringify({ apiVersion: 3, id: 'future' }))
    expect(discoverPluginsV2(root).invalid).toEqual([expect.objectContaining({ id: 'future' })])
  })

  test('manifest sai → không hợp lệ kèm lỗi của manifest', () => {
    const root = newDir()
    write(root, 'disk-report/manifest.json', manifest('other-id'))
    expect(discoverPluginsV2(root).invalid[0]!.errors.join('\n')).toContain('trùng tên thư mục')
  })

  test('thư mục plugins không tồn tại → rỗng, không throw', () => {
    expect(discoverPluginsV2(join(newDir(), 'nope'))).toEqual({ valid: [], invalid: [] })
  })
})

describe('pluginFilePath', () => {
  test('nằm trong thư mục plugin', () => {
    const root = newDir()
    expect(pluginFilePath(root, 'scripts/du.sh')).toBe(join(root, 'scripts', 'du.sh'))
    expect(pluginFilePath(root, '../x')).toBeNull()
  })
})
