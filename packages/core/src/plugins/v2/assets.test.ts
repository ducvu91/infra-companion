import { join, resolve, sep } from 'node:path'
import { describe, expect, test } from 'vitest'
import { assetMime, isPackageFile, normalizeAssetPath, pluginDocumentCsp, pluginResponseHeaders, resolvePluginAsset } from './assets'

const DIR = resolve('plugins-root')

describe('normalizeAssetPath', () => {
  test.each([
    ['index.html', 'index.html'],
    ['assets/app.js', 'assets/app.js'],
    [' scripts/du.sh ', 'scripts/du.sh'],
    ['a/b/c/d.css', 'a/b/c/d.css']
  ])('nhận %s', (input, expected) => {
    expect(normalizeAssetPath(input)).toBe(expected)
  })

  test.each([
    ['../x.js'],
    ['a/../x.js'],
    ['./x.js'],
    ['.hidden.js'],
    ['a/.git/config'],
    ['/abs.js'],
    ['C:\\x.js'],
    ['a\\b.js'],
    ['a//b.js'],
    ['a/'],
    ['a/b/c/d/e.js'],
    ['x\0.js'],
    [''],
    ['a b.js'],
    ['%2e%2e/x.js']
  ])('từ chối %j', (input) => {
    expect(normalizeAssetPath(input)).toBeNull()
  })

  test('lọc theo đuôi khi được yêu cầu', () => {
    expect(normalizeAssetPath('page.html', ['.html'])).toBe('page.html')
    expect(normalizeAssetPath('page.htm', ['.html'])).toBeNull()
    expect(normalizeAssetPath('PAGE.HTML', ['.html'])).toBe('PAGE.HTML')
  })

  test('không phải chuỗi → null', () => {
    expect(normalizeAssetPath(42)).toBeNull()
    expect(normalizeAssetPath(undefined)).toBeNull()
  })
})

describe('assetMime / isPackageFile', () => {
  test('script nằm trong gói nhưng không được phục vụ cho iframe', () => {
    expect(assetMime('scripts/du.sh')).toBeNull()
    expect(assetMime('scripts/report.awk')).toBeNull()
    expect(isPackageFile('scripts/du.sh')).toBe(true)
  })

  test('file lạ không nằm trong gói', () => {
    expect(isPackageFile('evil.exe')).toBe(false)
    expect(isPackageFile('native.node')).toBe(false)
    expect(assetMime('index.html')).toBe('text/html; charset=utf-8')
  })
})

describe('resolvePluginAsset', () => {
  test('đường dẫn gốc → index.html', () => {
    const res = resolvePluginAsset(DIR, 'disk-report', '/')
    expect(res?.file).toBe(join(DIR, 'disk-report', 'index.html'))
    expect(res?.mime).toContain('text/html')
  })

  test('đường dẫn có thư mục con và ký tự mã hoá URL', () => {
    const res = resolvePluginAsset(DIR, 'disk-report', '/assets/app%2Emin.js')
    expect(res?.file).toBe(join(DIR, 'disk-report', 'assets', 'app.min.js'))
  })

  test.each([
    ['/../other/index.html'],
    ['/%2e%2e/other/index.html'],
    ['/assets/..%2F..%2Fx.js'],
    ['/%E0%A4%A'],
    ['/scripts/du.sh'],
    ['/a%5Cb.js'],
    ['/x.exe']
  ])('chặn %s', (pathname) => {
    expect(resolvePluginAsset(DIR, 'disk-report', pathname)).toBeNull()
  })

  test('id plugin sai → null', () => {
    expect(resolvePluginAsset(DIR, '../x', '/index.html')).toBeNull()
    expect(resolvePluginAsset(DIR, 'Disk', '/index.html')).toBeNull()
  })

  test('kết quả luôn nằm trong thư mục của plugin', () => {
    const res = resolvePluginAsset(DIR, 'disk-report', '/a/b/c.css')
    expect(res?.file.startsWith(join(DIR, 'disk-report') + sep)).toBe(true)
  })
})

describe('CSP', () => {
  test('không mạng, không form, nguồn ghi origin tường minh', () => {
    const csp = pluginDocumentCsp('disk-report')
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("form-action 'none'")
    expect(csp).toContain('script-src infra-plugin://disk-report')
    expect(csp).not.toContain("'self'")
    expect(csp).not.toContain('unsafe-eval')
  })

  test('chỉ HTML mới có header CSP', () => {
    expect(pluginResponseHeaders('p', 'text/html; charset=utf-8')['Content-Security-Policy']).toBeDefined()
    expect(pluginResponseHeaders('p', 'image/png')['Content-Security-Policy']).toBeUndefined()
    expect(pluginResponseHeaders('p', 'image/png')['X-Content-Type-Options']).toBe('nosniff')
  })

  test('chỉ font mới cho CORS (trình duyệt tải font ở chế độ CORS, thiếu là font bị chặn)', () => {
    expect(pluginResponseHeaders('p', assetMime('theme/fonts/brush.woff2') ?? '')['Access-Control-Allow-Origin']).toBe('*')
    for (const file of ['index.html', 'app.js', 'theme/ink.css', 'icon.svg', 'data.json', 'img.png']) {
      expect(pluginResponseHeaders('p', assetMime(file) ?? '')['Access-Control-Allow-Origin']).toBeUndefined()
    }
  })
})
