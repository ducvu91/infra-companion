import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { catalogHasUpdate, contentKeyFromCatalog, parseCatalog, type CatalogV1 } from './catalog'
import { decryptPackageFile, extractPackage, PACKAGE_FILE_NAME, parsePackageHeader, verifyPackage } from './container'
import { discoverPluginsV2 } from './discover'
import { b64urlDecode, crockford32, groupCode, keyFingerprint, normalizeGroupedCode, unwrapContentKey } from './distCodec'
import { evaluateLicense, isAllowedCatalogUrl, machineCodeFromRaw, normalizeMachineCode, parseDistCode, sourceIdOf, type LicenseV1 } from './license'
import { scriptDigest } from './script'

/**
 * Phân phối plugin: công cụ phát hành (`packages/plugin-sdk/publish/infra-publish.mjs`, viết độc lập)
 * tạo khoá, gói, danh mục, mã kích hoạt; phía app (các module ở đây) phải đọc đúng từng thứ. Hai bên
 * là hai bản cài đặt riêng của cùng một định dạng — lệch một byte là test đỏ.
 */

const SDK_DIR = resolve(__dirname, '../../../../plugin-sdk')
const EXAMPLE = join(SDK_DIR, 'examples', 'access-log-analyzer')

interface Publisher {
  keysDir: string
  state: { key: string; catalogUrl: string; sequence: number; licenses: Array<{ lid: string }> }
}
interface Tool {
  initPublisher(dir: string, opts: Record<string, unknown>): Publisher
  loadPublisher(dir: string): Publisher
  packPlugin(pub: Publisher, dir: string, opts?: Record<string, unknown>): { id: string; version: string; file: string; ckFile: string | null }
  buildCatalog(pub: Publisher, opts?: Record<string, unknown>, now?: number): string
  issueLicense(pub: Publisher, opts: Record<string, unknown>, now?: number): { lid: string; code: string }
  revokeLicense(pub: Publisher, lid: string): void
  sourceLink(pub: Publisher): string
}

const NOW = Date.UTC(2026, 11, 18)
const MACHINE = machineCodeFromRaw('5f1c2d3e-0000-4000-8000-1234567890ab')
const OTHER_MACHINE = machineCodeFromRaw('5f1c2d3e-0000-4000-8000-ffffffffffff')

let tool: Tool
let work: string
let pub: Publisher
let packed: { id: string; version: string; file: string; ckFile: string | null }
let pkg: Buffer
let catalogText: string
let license: LicenseV1
let licenseCode: string

function catalogOf(text = catalogText, min = 0): CatalogV1 {
  const r = parseCatalog(text, pub.state.key, min)
  if (!r.ok) throw new Error(`catalog: ${r.error} ${r.detail ?? ''}`)
  return r.catalog
}

beforeAll(async () => {
  tool = (await import(pathToFileURL(join(SDK_DIR, 'publish', 'infra-publish.mjs')).href)) as Tool
  work = mkdtempSync(join(tmpdir(), 'infra-dist-'))
  pub = tool.initPublisher(join(work, 'keys'), {
    name: 'Example Publisher',
    distRepo: 'example/plugins-dist',
    githubRepo: 'example/plugins',
    githubClientId: 'Iv23liExample'
  })
  packed = tool.packPlugin(pub, EXAMPLE, { out: join(work, 'out') })
  pkg = readFileSync(packed.file)
  const issued = tool.issueLicense(pub, { name: 'Tester', machine: MACHINE, plugins: packed.id, days: 30 }, NOW)
  licenseCode = issued.code
  catalogText = readFileSync(tool.buildCatalog(pub, { out: join(work, 'out') }, NOW), 'utf8')
  const parsed = parseDistCode(licenseCode)
  if (!parsed.ok || parsed.kind !== 'license') throw new Error('license did not parse')
  license = parsed.license
})

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true })
})

describe('distCodec', () => {
  test('base64url chặt: ký tự lạ hay padding thì từ chối, không lặng lẽ bỏ qua', () => {
    expect(b64urlDecode('AQID')?.toString('hex')).toBe('010203')
    expect(b64urlDecode('AQI=')).toBeNull()
    expect(b64urlDecode('AQ+D')).toBeNull()
    expect(b64urlDecode('A')).toBeNull()
    expect(b64urlDecode(42)).toBeNull()
  })

  test('Crockford base32 + chuẩn hoá mã gõ lại', () => {
    expect(crockford32(Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]))).toBe('ZZZZZZZZ')
    expect(crockford32(Buffer.from([0, 0, 0, 0, 0]))).toBe('00000000')
    expect(groupCode('ABCDEFGH')).toBe('ABCD-EFGH')
    expect(normalizeGroupedCode(' abcd-oil1 ')).toBe('ABCD0111')
  })

  test('dấu khoá ổn định, khác khoá thì khác dấu', () => {
    expect(keyFingerprint(pub.state.key)).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/)
    expect(keyFingerprint(pub.state.key)).toBe(keyFingerprint(pub.state.key))
    expect(sourceIdOf(pub.state.key)).toMatch(/^[0-9a-z]{12}$/)
  })
})

describe('mã máy', () => {
  test('16 ký tự nhóm 4, cùng định danh cùng mã, không phân biệt hoa thường / khoảng trắng', () => {
    expect(MACHINE).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/)
    expect(machineCodeFromRaw(' 5F1C2D3E-0000-4000-8000-1234567890AB\n')).toBe(MACHINE)
    expect(OTHER_MACHINE).not.toBe(MACHINE)
  })

  test('mã gõ lại có O/I/L lẫn lộn vẫn khớp', () => {
    const typed = MACHINE.toLowerCase().replace(/0/g, 'o').replace(/1/g, 'l')
    expect(normalizeMachineCode(typed)).toBe(MACHINE.replace(/-/g, ''))
    expect(normalizeMachineCode('ABC')).toBeNull()
  })
})

describe('link nguồn + mã kích hoạt', () => {
  test('link nguồn của công cụ đọc được', () => {
    const r = parseDistCode(tool.sourceLink(pub))
    expect(r).toMatchObject({ ok: true, kind: 'source', source: { catalogUrl: pub.state.catalogUrl, key: pub.state.key, name: 'Example Publisher' } })
  })

  test('mã kích hoạt: đúng người, đúng máy, đúng plugin, hạn 30 ngày', () => {
    expect(license.holder).toBe('Tester')
    expect(license.machine).toBe(MACHINE.replace(/-/g, ''))
    expect(license.plugins).toEqual([packed.id])
    expect(license.expiresAt).toBe(NOW + 30 * 86400_000)
    expect(license.source.key).toBe(pub.state.key)
    expect(license.licenseKey.length).toBe(32)
  })

  test('mã bị ngắt dòng / thừa khoảng trắng khi dán từ chat vẫn đọc được', () => {
    const wrapped = licenseCode.replace(/(.{60})/g, '$1\n  ')
    expect(parseDistCode(wrapped)).toMatchObject({ ok: true, kind: 'license' })
  })

  test('sửa một ký tự trong phần nội dung → sai chữ ký', () => {
    const [head, sig] = licenseCode.slice(5).split('.') as [string, string]
    const body = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as Record<string, unknown>
    body.machine = OTHER_MACHINE
    const forged = `IPL1.${Buffer.from(JSON.stringify(body)).toString('base64url')}.${sig}`
    expect(parseDistCode(forged)).toEqual({ ok: false, error: 'signature' })
  })

  test('thứ không phải mã → format', () => {
    expect(parseDistCode('xin chào')).toEqual({ ok: false, error: 'format' })
    expect(parseDistCode('IPL1.abc')).toEqual({ ok: false, error: 'format' })
    expect(parseDistCode('')).toEqual({ ok: false, error: 'format' })
  })

  test('địa chỉ danh mục: https, hoặc http chỉ tới chính máy này', () => {
    expect(isAllowedCatalogUrl('https://example.com/catalog.json')).toBe(true)
    expect(isAllowedCatalogUrl('http://127.0.0.1:8080/catalog.json')).toBe(true)
    expect(isAllowedCatalogUrl('http://example.com/catalog.json')).toBe(false)
    expect(isAllowedCatalogUrl('https://user:pw@example.com/c.json')).toBe(false)
    expect(isAllowedCatalogUrl('file:///etc/passwd')).toBe(false)
  })

  test('evaluateLicense: máy khác, thu hồi, hết hạn, ngoài phạm vi — theo thứ tự đó', () => {
    const ctx = { machine: MACHINE, now: NOW, revoked: [] as string[] }
    expect(evaluateLicense(license, { ...ctx, pluginId: packed.id })).toBe('ok')
    expect(evaluateLicense(license, { ...ctx, machine: OTHER_MACHINE })).toBe('machine')
    expect(evaluateLicense(license, { ...ctx, revoked: [license.lid] })).toBe('revoked')
    expect(evaluateLicense(license, { ...ctx, now: NOW + 31 * 86400_000 })).toBe('expired')
    expect(evaluateLicense(license, { ...ctx, pluginId: 'other-plugin' })).toBe('not-covered')
    expect(evaluateLicense({ ...license, plugins: ['*'] }, { ...ctx, pluginId: 'other-plugin' })).toBe('ok')
  })
})

describe('danh mục', () => {
  test('đọc được, có GitHub, plugin hạn chế có bản bọc cho đúng giấy phép', () => {
    const c = catalogOf()
    expect(c.name).toBe('Example Publisher')
    expect(c.github).toEqual({ repo: 'example/plugins', clientId: 'Iv23liExample', keysTag: 'plugin-keys' })
    const entry = c.plugins.find((p) => p.id === packed.id)!
    expect(entry.access).toBe('restricted')
    expect(entry.ck).toBeNull()
    expect(Object.keys(entry.keys)).toEqual([license.lid])
    expect(entry.package.url).toBe(`https://github.com/example/plugins-dist/releases/download/${packed.id}-v${packed.version}/${packed.id}-${packed.version}.ipkg`)
    expect(c.dropped).toEqual([])
  })

  test('khoá nội dung mở bằng giấy phép giải mã được gói', () => {
    const entry = catalogOf().plugins[0]!
    const ck = contentKeyFromCatalog(entry, license)
    expect(ck).not.toBeNull()
    const h = parsePackageHeader(pkg)
    if (!h.ok) throw new Error(h.error)
    expect(verifyPackage(pkg, h.header, ck!)).toEqual({ ok: true })
  })

  test('giấy phép khác (không có trong danh mục) không mở được', () => {
    const entry = catalogOf().plugins[0]!
    expect(contentKeyFromCatalog(entry, { ...license, lid: 'ZZZZZZZZZZZZZZZZ' })).toBeNull()
    expect(contentKeyFromCatalog(entry, null)).toBeNull()
    // Đúng lid nhưng sai khoá giấy phép (mã giả) → GCM từ chối
    expect(contentKeyFromCatalog(entry, { ...license, licenseKey: Buffer.alloc(32, 7) })).toBeNull()
  })

  test('bản bọc không bê sang plugin / version khác được (AAD)', () => {
    const entry = catalogOf().plugins[0]!
    const wrapped = entry.keys[license.lid]!
    expect(unwrapContentKey(license.licenseKey, wrapped, entry.id, entry.version, license.lid)).not.toBeNull()
    expect(unwrapContentKey(license.licenseKey, wrapped, entry.id, '9.9.9', license.lid)).toBeNull()
    expect(unwrapContentKey(license.licenseKey, wrapped, 'other', entry.version, license.lid)).toBeNull()
  })

  test('chữ ký sai, khoá nguồn khác, sequence lùi → bỏ cả danh mục', () => {
    const env = JSON.parse(catalogText) as { payload: string; signature: string }
    const tampered = JSON.stringify({ ...env, payload: env.payload.replace('Example Publisher', 'Evil Publisher') })
    expect(parseCatalog(tampered, pub.state.key)).toMatchObject({ ok: false, error: 'signature' })
    const other = tool.initPublisher(join(work, 'keys-other'), { name: 'Other', distRepo: 'example/other' })
    expect(parseCatalog(catalogText, other.state.key)).toMatchObject({ ok: false, error: 'signature' })
    const seq = catalogOf().sequence
    expect(parseCatalog(catalogText, pub.state.key, seq + 1)).toMatchObject({ ok: false, error: 'version' })
    expect(parseCatalog(catalogText, pub.state.key, seq)).toMatchObject({ ok: true })
    expect(parseCatalog('not json', pub.state.key)).toMatchObject({ ok: false, error: 'json' })
  })

  test('thu hồi: lid vào danh sách revoked và mất bản bọc ở danh mục mới', () => {
    const before = catalogOf()
    tool.revokeLicense(pub, license.lid)
    const after = catalogOf(readFileSync(tool.buildCatalog(pub, { out: join(work, 'out-revoked') }, NOW), 'utf8'), before.sequence + 1)
    expect(after.revoked).toEqual([license.lid])
    expect(after.plugins[0]!.keys).toEqual({})
    expect(evaluateLicense(license, { machine: MACHINE, now: NOW, revoked: after.revoked })).toBe('revoked')
  })

  test('catalogHasUpdate so semver', () => {
    expect(catalogHasUpdate({ version: '1.2.0' }, '1.1.9')).toBe(true)
    expect(catalogHasUpdate({ version: '1.2.0' }, '1.2.0')).toBe(false)
    expect(catalogHasUpdate({ version: '1.10.0' }, '1.9.0')).toBe(true)
  })
})

describe('gói mã hoá', () => {
  const ckOf = (): Buffer => contentKeyFromCatalog(catalogOf().plugins[0]!, license)!

  test('file giải mã ra đúng byte của bản gốc', () => {
    const h = parsePackageHeader(pkg)
    if (!h.ok) throw new Error(h.error)
    expect(h.header.id).toBe(packed.id)
    expect(h.header.manifest).toBe(readFileSync(join(EXAMPLE, 'manifest.json'), 'utf8'))
    const script = decryptPackageFile(pkg, h.header, 'scripts/analyze.sh', ckOf())
    expect(script?.equals(readFileSync(join(EXAMPLE, 'scripts', 'analyze.sh')))).toBe(true)
    expect(extractPackage(pkg, h.header, ckOf())?.map((f) => f.path)).toContain('index.html')
  })

  test('sai khoá, sửa manifest trong header, sửa một byte thân → không giải mã', () => {
    const h = parsePackageHeader(pkg)
    if (!h.ok) throw new Error(h.error)
    expect(decryptPackageFile(pkg, h.header, 'index.html', Buffer.alloc(32, 1))).toBeNull()
    // Thêm quyền vào manifest: header vẫn đọc được nhưng AAD đổi → mọi file hỏng
    const hacked = { ...h.header, manifestSha256: '0'.repeat(64) }
    expect(decryptPackageFile(pkg, hacked, 'index.html', ckOf())).toBeNull()
    const flipped = Buffer.from(pkg)
    flipped[flipped.length - 20] ^= 0xff
    expect(verifyPackage(flipped, h.header, ckOf()).ok).toBe(false)
  })

  test('header lạ: không phải gói, cụt, đường dẫn thoát thư mục', () => {
    expect(parsePackageHeader(Buffer.from('hello world, not a package'))).toMatchObject({ ok: false })
    expect(parsePackageHeader(pkg.subarray(0, 20))).toMatchObject({ ok: false })
    const prefixLen = 13
    const headerLen = pkg.readUInt32BE(9)
    const header = JSON.parse(pkg.subarray(prefixLen, prefixLen + headerLen).toString('utf8')) as { files: Array<{ path: string }> }
    header.files[0]!.path = '../../evil.js'
    const hb = Buffer.from(JSON.stringify(header))
    const pre = Buffer.from(pkg.subarray(0, prefixLen))
    pre.writeUInt32BE(hb.length, 9)
    const evil = Buffer.concat([pre, hb, pkg.subarray(prefixLen + headerLen)])
    expect(parsePackageHeader(evil)).toMatchObject({ ok: false })
  })

  test('quét: thư mục gói mã hoá là plugin hợp lệ, dấu script trùng với dấu tính trên script đã giải mã', () => {
    const pluginsDir = join(work, 'plugins')
    const dir = join(pluginsDir, packed.id)
    mkdirSync(dir, { recursive: true })
    copyFileSync(packed.file, join(dir, PACKAGE_FILE_NAME))
    copyFileSync(join(EXAMPLE, 'manifest.json'), join(dir, 'manifest.json'))
    const scan = discoverPluginsV2(pluginsDir)
    expect(scan.invalid).toEqual([])
    const d = scan.valid[0]!
    expect(d.encrypted).toBe(true)
    const source = readFileSync(join(EXAMPLE, 'scripts', 'analyze.sh'), 'utf8')
    expect(Object.values(d.scriptDigests)).toEqual([scriptDigest(source)])
  })

  test('quét: manifest.json để trần khác bản trong gói → plugin hỏng, không chạy', () => {
    const pluginsDir = join(work, 'plugins-mismatch')
    const dir = join(pluginsDir, packed.id)
    mkdirSync(dir, { recursive: true })
    copyFileSync(packed.file, join(dir, PACKAGE_FILE_NAME))
    const m = JSON.parse(readFileSync(join(EXAMPLE, 'manifest.json'), 'utf8')) as { permissions: string[] }
    m.permissions = [...m.permissions, 'terminal.insert']
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m, null, 2))
    const scan = discoverPluginsV2(pluginsDir)
    expect(scan.valid).toEqual([])
    expect(scan.invalid[0]?.errors[0]).toMatch(/không khớp/)
  })

  test('công cụ từ chối đóng gói lại cùng version (người dùng chỉ cập nhật lên bản mới hơn)', () => {
    expect(() => tool.packPlugin(pub, EXAMPLE, { out: join(work, 'out') })).toThrow(/packed already/)
  })

  test('gói công khai: danh mục để trần ck, ai có link nguồn cũng mở được', () => {
    const p2 = tool.initPublisher(join(work, 'keys-public'), { name: 'Public One', distRepo: 'example/public' })
    tool.packPlugin(p2, EXAMPLE, { out: join(work, 'out-public'), access: 'public' })
    const text = readFileSync(tool.buildCatalog(p2, { out: join(work, 'out-public') }, NOW), 'utf8')
    const r = parseCatalog(text, p2.state.key)
    if (!r.ok) throw new Error(r.error)
    const entry = r.catalog.plugins[0]!
    expect(entry.access).toBe('public')
    const ck = contentKeyFromCatalog(entry, null)
    const buf = readFileSync(join(work, 'out-public', `${entry.id}-${entry.version}.ipkg`))
    const h = parsePackageHeader(buf)
    if (!h.ok) throw new Error(h.error)
    expect(verifyPackage(buf, h.header, ck!)).toEqual({ ok: true })
  })

  // CI Windows checkout ra CRLF (không có .gitattributes). Dòng shebang `#!` kết thúc bằng CRLF thì
  // bộ nạp module của vitest không bỏ được, cả file test đỏ "Invalid or unexpected token" và 26 test
  // bị skip: đã chặn bản Windows của v0.13.0. `node infra-publish.mjs` thì vẫn chạy, nên chỉ test bắt được.
  test('công cụ phát hành nạp được cả khi git checkout ra CRLF (máy Windows bật autocrlf)', async () => {
    const src = readFileSync(join(SDK_DIR, 'publish', 'infra-publish.mjs'), 'utf8').replace(/\r?\n/g, '\r\n')
    const copy = join(work, 'infra-publish-crlf.mjs')
    writeFileSync(copy, src)
    const mod = (await import(pathToFileURL(copy).href)) as Partial<Tool>
    expect(typeof mod.initPublisher).toBe('function')
  })
})
