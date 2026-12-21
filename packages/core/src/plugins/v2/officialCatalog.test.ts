import { createPublicKey } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, test } from 'vitest'
import { OFFICIAL_REGISTRY_PUBLIC_KEY_PEM } from '../signing'
import { contentKeyFromCatalog, parseCatalog } from './catalog'
import { parsePackageHeader, verifyPackage } from './container'

/**
 * Chốt chặn CI cho Marketplace chính thức: danh mục ĐÃ COMMIT (sinh bằng
 * scripts/build-official-catalog.mjs) phải là thứ app thật sự nhận. Lệch một byte giữa danh mục và
 * gói, URL lệch với OFFICIAL_CATALOG_URL, hay quên chạy lại script sau khi đổi version plugin mẫu,
 * đều cho ra Marketplace "xanh" mà cài không được, nên bắt ở đây thay vì ở máy người dùng.
 */
const ROOT = resolve(__dirname, '../../../../..')
const REGISTRY = join(ROOT, 'docs', 'landing', 'registry')
const OFFICIAL_KEY = createPublicKey(OFFICIAL_REGISTRY_PUBLIC_KEY_PEM).export({ format: 'jwk' }).x as string

const distSrc = readFileSync(join(ROOT, 'apps', 'desktop', 'src', 'main', 'plugins', 'distribution.ts'), 'utf8')
const catalogUrl = /const OFFICIAL_CATALOG_URL = '([^']+)'/.exec(distSrc)?.[1] ?? ''
const packageBase = `${catalogUrl.slice(0, catalogUrl.lastIndexOf('/') + 1)}packages/`

describe('Marketplace chính thức (docs/landing/registry/catalog.json)', () => {
  const r = parseCatalog(readFileSync(join(REGISTRY, 'catalog.json'), 'utf8'), OFFICIAL_KEY)

  test('app nhận danh mục với khoá chính chủ', () => {
    if (!r.ok) console.error(r)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.catalog.plugins.length).toBeGreaterThanOrEqual(3)
    expect(r.catalog.github).toBeNull()
  })

  test('mọi plugin công khai: gói nằm đúng chỗ Pages phục vụ, khớp sha256 + size, giải mã được', () => {
    expect(catalogUrl).toMatch(/^https:\/\/.+\/catalog\.json$/)
    if (!r.ok) return
    for (const entry of r.catalog.plugins) {
      expect(entry.access, entry.id).toBe('public')
      expect(entry.package.url.startsWith(packageBase), `${entry.id}: URL gói phải nằm dưới ${packageBase}`).toBe(true)
      const file = join(REGISTRY, 'packages', entry.package.url.slice(packageBase.length))
      expect(existsSync(file), `thiếu ${file} — chạy lại node scripts/build-official-catalog.mjs`).toBe(true)
      const buf = readFileSync(file)
      expect(buf.length, entry.id).toBe(entry.package.size)
      const h = parsePackageHeader(buf)
      expect(h.ok, entry.id).toBe(true)
      if (!h.ok) continue
      expect([h.header.id, h.header.version]).toEqual([entry.id, entry.version])
      const ck = contentKeyFromCatalog(entry, null)
      expect(ck, `${entry.id}: plugin công khai phải mở được không cần mã`).not.toBeNull()
      if (ck) expect(verifyPackage(buf, h.header, ck), entry.id).toEqual({ ok: true })
    }
  })

  test('version trong danh mục khớp plugin mẫu (đổi version mà quên chạy lại script → đỏ)', () => {
    if (!r.ok) return
    for (const entry of r.catalog.plugins) {
      const manifest = JSON.parse(readFileSync(join(ROOT, 'packages', 'plugin-sdk', 'examples', entry.id, 'manifest.json'), 'utf8'))
      expect(entry.version, `${entry.id}: chạy lại node scripts/build-official-catalog.mjs`).toBe(manifest.version)
    }
  })

  test('nguồn đề xuất trong danh mục khớp scripts/official-featured.json (sửa file mà quên chạy lại script → đỏ)', () => {
    if (!r.ok) return
    const wanted = JSON.parse(readFileSync(join(ROOT, 'scripts', 'official-featured.json'), 'utf8')) as unknown[]
    // Mọi entry trong file phải sống sót qua bộ đọc của app (entry sai bị app bỏ im lặng)
    expect(r.catalog.featured, 'chạy lại node scripts/build-official-catalog.mjs').toEqual(wanted)
    for (const f of r.catalog.featured) expect(f.catalogUrl.startsWith('https://'), f.name).toBe(true)
  })
})
