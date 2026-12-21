import { generateKeyPairSync } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { buildContactUrl, catalogHasUpdate, contentKeyFromCatalog, isValidContactUrl, parseCatalog, resolveContact, type CatalogV1 } from './catalog'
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
  state: {
    key: string
    catalogUrl: string
    sequence: number
    licenses: Array<{ lid: string }>
    backupDir?: string
    contact?: { url: string; label: string | null }
    featured?: Array<{ name: string; catalogUrl: string; key: string }>
    plugins: Record<string, { price?: string; buyUrl?: string }>
  }
}
interface Tool {
  initPublisher(dir: string, opts: Record<string, unknown>): Publisher
  loadPublisher(dir: string): Publisher
  packPlugin(pub: Publisher, dir: string, opts?: Record<string, unknown>): { id: string; version: string; file: string; ckFile: string | null }
  buildCatalog(pub: Publisher, opts?: Record<string, unknown>, now?: number): string
  issueLicense(pub: Publisher, opts: Record<string, unknown>, now?: number): { lid: string; code: string }
  revokeLicense(pub: Publisher, lid: string): void
  sourceLink(pub: Publisher): string
  nextSequence(previous: unknown, now?: number): number
  BACKUP_KEEP: number
  setBackupDir(pub: Publisher, dir: string | null): string | null
  backupTarget(state: Publisher['state'], env?: Record<string, string | undefined>): { dir: string; from: string } | null
  snapshotPublisher(keysDir: string, backupDir: string, now?: number): { path: string; pruned: string[] }
  gitWorkTreeOf(dir: string): string | null
  checkContactUrl(url: unknown, what?: string): string
  checkCatalogText(text: unknown, max: number, what: string): string
  fillContactUrl(url: string, values?: Record<string, string | null | undefined>): string
  setContact(pub: Publisher, contact: { url?: string; label?: string | null } | null): { url: string; label: string | null } | null
  setPrice(pub: Publisher, pluginId: string, opts: { price?: string; buyUrl?: string; off?: boolean }): { price: string | null; buyUrl: string | null }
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

function catalogOf(text = catalogText, min = 0, key = pub.state.key): CatalogV1 {
  const r = parseCatalog(text, key, min)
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

describe('mua / xin mã: contact + price', () => {
  const TOOL = join(SDK_DIR, 'publish', 'infra-publish.mjs')
  const CONTACT = 'https://example.com/buy?m={machine}&p={plugin}&n={name}&v={version}'

  /** Chạy chính công cụ như người phát hành gõ (Node trên CI; Electron chạy như Node khi test chạy bằng Electron). */
  function cli(args: string[], env: Record<string, string> = {}): { status: number | null; out: string; err: string } {
    const r = spawnSync(process.execPath, [TOOL, ...args], { cwd: work, encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env } })
    return { status: r.status, out: r.stdout, err: r.stderr }
  }

  test('init --contact-url + pack --price → app đọc được, URL cuối của công cụ trùng từng ký tự với app', () => {
    const p = tool.initPublisher(join(work, 'keys-shop'), { name: 'Shop', distRepo: 'example/shop', contactUrl: CONTACT, contactLabel: 'Trang mua' })
    tool.packPlugin(p, EXAMPLE, { out: join(work, 'out-shop'), price: ' 199.000đ / năm ' })
    const c = catalogOf(readFileSync(tool.buildCatalog(p, { out: join(work, 'out-shop') }, NOW), 'utf8'), 0, p.state.key)
    expect(c.contact).toEqual({ url: CONTACT, label: 'Trang mua' })
    const entry = c.plugins[0]!
    expect(entry).toMatchObject({ access: 'restricted', price: '199.000đ / năm', buyUrl: null })
    const r = resolveContact(c, entry.id, MACHINE)
    expect(r).toMatchObject({ ok: true, kind: 'buy', price: '199.000đ / năm', label: 'Trang mua' })
    const values = { machine: MACHINE, plugin: entry.id, name: entry.name, version: entry.version }
    expect(r.ok && r.url).toBe(tool.fillContactUrl(CONTACT, values))
    expect(buildContactUrl(CONTACT, values)).toBe(tool.fillContactUrl(CONTACT, values))
  })

  test('giá + trang mua giữ qua lần đóng gói sau; price --off bỏ cả hai; nguồn không contact thì không có nút', () => {
    const p = tool.initPublisher(join(work, 'keys-price'), { name: 'Price', distRepo: 'example/price' })
    const out = join(work, 'out-price')
    tool.packPlugin(p, EXAMPLE, { out, price: '10 USD', buyUrl: 'mailto:user@example.com?subject={name}%20{version}' })
    tool.packPlugin(p, EXAMPLE, { out, force: true })
    let c = catalogOf(readFileSync(tool.buildCatalog(p, { out }, NOW), 'utf8'), 0, p.state.key)
    expect(c.contact).toBeNull()
    expect(c.plugins[0]).toMatchObject({ price: '10 USD', buyUrl: 'mailto:user@example.com?subject={name}%20{version}' })
    expect(resolveContact(c, c.plugins[0]!.id, MACHINE)).toMatchObject({ ok: true, scheme: 'mailto', url: 'mailto:user@example.com?subject=Access%20Log%20Analyzer%202.0.0' })

    expect(tool.setPrice(p, c.plugins[0]!.id, { off: true })).toEqual({ price: null, buyUrl: null })
    const text = readFileSync(tool.buildCatalog(p, { out }, NOW + 1000), 'utf8')
    c = catalogOf(text, 0, p.state.key)
    expect(c.plugins[0]).toMatchObject({ price: null, buyUrl: null })
    expect(resolveContact(c, c.plugins[0]!.id, MACHINE)).toEqual({ ok: false, error: 'no-link' })
    // Không đặt gì thì danh mục y như trước khi có tính năng này: app cũ, Marketplace chính thức không đổi
    const payload = (JSON.parse(text) as { payload: string }).payload
    expect(payload).not.toMatch(/"contact"|"price"|"buyUrl"/)
  })

  test('setContact / setPrice: đổi nhãn giữ URL, gỡ contact, plugin công khai không có giá', () => {
    const p = tool.initPublisher(join(work, 'keys-edit'), { name: 'Edit', distRepo: 'example/edit', contactUrl: 'https://example.com/a' })
    expect(tool.setContact(p, { label: 'Email' })).toEqual({ url: 'https://example.com/a', label: 'Email' })
    expect(tool.setContact(p, { url: 'mailto:user@example.com' })).toEqual({ url: 'mailto:user@example.com', label: 'Email' })
    expect(tool.loadPublisher(p.keysDir).state.contact).toEqual({ url: 'mailto:user@example.com', label: 'Email' })
    expect(tool.setContact(p, null)).toBeNull()
    expect(tool.loadPublisher(p.keysDir).state.contact).toBeUndefined()

    const packedPublic = tool.packPlugin(p, EXAMPLE, { out: join(work, 'out-edit'), access: 'public' })
    expect(() => tool.setPrice(p, packedPublic.id, { price: '5 USD' })).toThrow(/public/)
    expect(() => tool.packPlugin(p, EXAMPLE, { out: join(work, 'out-edit'), access: 'public', force: true, price: '5 USD' })).toThrow(/public/)
    expect(() => tool.setPrice(p, 'not-packed', { price: '5 USD' })).toThrow(/not been packed/)
  })

  test('công cụ kiểm giống app: thứ app bỏ thì công cụ từ chối ngay, thứ app nhận thì công cụ nhận', () => {
    const good = [
      'https://example.com/buy',
      'https://example.com/buy?m={machine}&p={plugin}',
      'https://example.com/{plugin}/{version}',
      'mailto:user@example.com?subject=Code%20{name}&body={machine}'
    ]
    const bad = [
      'http://example.com/buy',
      'http://127.0.0.1:8080/buy',
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'ms-settings:privacy',
      'https://user:pw@example.com/',
      'https://example.com@203.0.113.10/',
      'mailto:?subject=x',
      'https://example.com/?m={machin}',
      'https://example.com/?m={machine',
      'https://example.com/buy now',
      'https://example.com/\u202ebuy',
      `https://example.com/${'a'.repeat(500)}`,
      ''
    ]
    for (const url of good) {
      expect(isValidContactUrl(url), url).toBe(true)
      expect(tool.checkContactUrl(url)).toBe(url)
    }
    for (const url of bad) {
      expect(isValidContactUrl(url), url).toBe(false)
      expect(() => tool.checkContactUrl(url), url).toThrow()
    }
    expect(tool.checkCatalogText(' 199.000đ / năm ', 40, 'price')).toBe('199.000đ / năm')
    for (const text of ['x'.repeat(41), 'giá\u202e', ' ', 'a\nb']) expect(() => tool.checkCatalogText(text, 40, 'price'), JSON.stringify(text)).toThrow()
  })

  test('CLI: contact / price ký lại danh mục, in lệnh tải lên, sao lưu sau mỗi lệnh; lỗi thì không đổi gì', () => {
    const keysDir = join(work, 'keys-cli')
    const out = join(work, 'out-cli')
    const backupDir = join(work, 'backup-cli')
    mkdirSync(backupDir)
    const env = { INFRA_PUBLISHER_BACKUP: backupDir }
    const p = tool.initPublisher(keysDir, { name: 'Cli Shop', distRepo: 'example/cli-shop' })
    const packedCli = tool.packPlugin(p, EXAMPLE, { out })

    const r1 = cli(['--keys-dir', keysDir, 'contact', '--url', CONTACT, '--label', 'Trang mua', '--out', out], env)
    expect(r1.status, r1.err).toBe(0)
    expect(r1.out).toContain('gh release upload catalog')
    expect(r1.out).toMatch(/Backup: .*infra-publisher-/)
    let c = catalogOf(readFileSync(join(out, 'catalog.json'), 'utf8'), 0, p.state.key)
    expect(c.contact).toEqual({ url: CONTACT, label: 'Trang mua' })
    const seq1 = c.sequence

    const r2 = cli(['--keys-dir', keysDir, 'price', packedCli.id, '49 USD / year', '--out', out], env)
    expect(r2.status, r2.err).toBe(0)
    expect(r2.out).toContain('button "Buy"')
    c = catalogOf(readFileSync(join(out, 'catalog.json'), 'utf8'), seq1 + 1, p.state.key)
    expect(c.plugins[0]!.price).toBe('49 USD / year')
    expect(readdirSync(backupDir).filter((n) => n.startsWith('infra-publisher-')).length).toBe(2)

    // Sai: báo lý do, mã thoát 1, không ký danh mục mới, không sao lưu
    const before = readFileSync(join(out, 'catalog.json'), 'utf8')
    const r3 = cli(['--keys-dir', keysDir, 'contact', '--url', 'http://example.com/buy', '--out', out], env)
    expect(r3.status).toBe(1)
    expect(r3.err).toMatch(/https:\/\/ or mailto:/)
    expect(readFileSync(join(out, 'catalog.json'), 'utf8')).toBe(before)
    expect(readdirSync(backupDir).filter((n) => n.startsWith('infra-publisher-')).length).toBe(2)

    const r4 = cli(['--keys-dir', keysDir, 'contact', '--off', '--out', out], env)
    expect(r4.status, r4.err).toBe(0)
    expect(catalogOf(readFileSync(join(out, 'catalog.json'), 'utf8'), 0, p.state.key).contact).toBeNull()
  })
})

/** Tên thư mục bản sao lưu công cụ tạo ở thời điểm `t` (giờ UTC, tới giây). */
const snapName = (t: number): string => `infra-publisher-${new Date(t).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`

function catalogSeqOf(text: string, key: string): number {
  const r = parseCatalog(text, key)
  if (!r.ok) throw new Error(`catalog: ${r.error} ${r.detail ?? ''}`)
  return r.catalog.sequence
}

function listFiles(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? listFiles(join(dir, e.name), base) : [relative(base, join(dir, e.name)).split(sep).join('/')]))
    .sort()
}

describe('sao lưu thư mục người phát hành + sequence theo đồng hồ', () => {
  test('khôi phục publisher.json cũ từ bản sao lưu: danh mục mới vẫn cao hơn bản app đã thấy', () => {
    const keysDir = join(work, 'keys-restore')
    const backupDir = join(work, 'backup-restore')
    const out = join(work, 'out-restore')
    mkdirSync(backupDir)
    const p = tool.initPublisher(keysDir, { name: 'Restore Test', distRepo: 'example/restore' })
    tool.packPlugin(p, EXAMPLE, { out, access: 'public' })
    tool.buildCatalog(p, { out }, NOW)
    const snap = tool.snapshotPublisher(keysDir, backupDir, NOW)
    // Sau lần sao lưu: ký thêm vài danh mục, app đã tải cái mới nhất
    let seen = 0
    for (let h = 1; h <= 3; h++) seen = catalogSeqOf(readFileSync(tool.buildCatalog(p, { out }, NOW + h * 3600_000), 'utf8'), p.state.key)
    // Hỏng máy: chép publisher.json của bản sao lưu về
    copyFileSync(join(snap.path, 'publisher.json'), join(keysDir, 'publisher.json'))
    const restored = tool.loadPublisher(keysDir)
    // Cách đếm +1 cũ ra số thấp hơn bản app đã thấy → mọi app từ chối danh mục mới
    expect(restored.state.sequence + 1).toBeLessThan(seen)
    const text = readFileSync(tool.buildCatalog(restored, { out }, NOW + 4 * 3600_000), 'utf8')
    const r = parseCatalog(text, restored.state.key, seen)
    if (!r.ok) throw new Error(`catalog: ${r.error} ${r.detail ?? ''}`)
    expect(r.catalog.sequence).toBeGreaterThan(seen)
    expect(Number.isSafeInteger(r.catalog.sequence)).toBe(true)
  })

  test('nextSequence: theo giây của đồng hồ, nhiều lần trong một giây thì vẫn +1, giá trị hỏng coi như 0', () => {
    const sec = Math.floor(NOW / 1000)
    // Danh mục cũ đếm từ 0 (trước bản này) nhảy lên giờ hiện tại: app đã thấy 7 vẫn nhận
    expect(tool.nextSequence(7, NOW)).toBe(sec)
    expect(tool.nextSequence(sec, NOW)).toBe(sec + 1)
    expect(tool.nextSequence(sec + 5, NOW)).toBe(sec + 6)
    expect(tool.nextSequence(undefined, NOW)).toBe(sec)
    expect(tool.nextSequence(-3, NOW)).toBe(sec)
  })

  test('bản sao lưu chứa đủ mọi file, đúng từng byte, quyền hẹp như bản gốc', () => {
    // Tiền đề: thư mục tạm không nằm trong repo git, không thì mọi test sao lưu đỏ vì lý do khác
    expect(tool.gitWorkTreeOf(work)).toBeNull()
    const backupDir = join(work, 'backup-full')
    mkdirSync(backupDir)
    const snap = tool.snapshotPublisher(pub.keysDir, backupDir, NOW)
    expect(snap.path).toBe(join(backupDir, snapName(NOW)))
    expect(snap.pruned).toEqual([])
    const files = listFiles(pub.keysDir)
    expect(files).toEqual(expect.arrayContaining(['publisher.json', 'signing-key.pem', 'master.key', `content-keys/${packed.id}-${packed.version}.ck`]))
    expect(listFiles(snap.path)).toEqual(files)
    for (const f of files) expect(readFileSync(join(snap.path, ...f.split('/'))).equals(readFileSync(join(pub.keysDir, ...f.split('/'))))).toBe(true)
    // Bản chép dở dang không để lại; hai lần trong cùng một giây không đè nhau
    expect(readdirSync(backupDir)).toEqual([snapName(NOW)])
    expect(tool.snapshotPublisher(pub.keysDir, backupDir, NOW).path).toBe(join(backupDir, `${snapName(NOW)}-2`))
    if (process.platform !== 'win32') {
      expect(statSync(join(snap.path, 'signing-key.pem')).mode & 0o077).toBe(0)
      expect(statSync(join(snap.path, 'publisher.json')).mode & 0o077).toBe(0)
      expect(statSync(join(snap.path, 'content-keys')).mode & 0o077).toBe(0)
      expect(statSync(snap.path).mode & 0o077).toBe(0)
    }
  })

  test('giữ 20 bản mới nhất, không đụng thư mục / file khác trong thư mục sao lưu', () => {
    expect(tool.BACKUP_KEEP).toBe(20)
    const backupDir = join(work, 'backup-prune')
    mkdirSync(backupDir)
    const old = Array.from({ length: 25 }, (_, i) => snapName(Date.UTC(2025, 0, 1 + i)))
    for (const name of old) mkdirSync(join(backupDir, name))
    const unrelated = ['notes', 'infra-publisher-old', 'my-infra-publisher-20250101T000000Z', 'infra-publisher-20250101T000000Z.zip']
    for (const name of unrelated.slice(0, 3)) mkdirSync(join(backupDir, name))
    writeFileSync(join(backupDir, unrelated[3]!), 'not a snapshot')
    const snap = tool.snapshotPublisher(pub.keysDir, backupDir, NOW)
    // 25 cũ + 1 mới = 26 → bỏ 6 bản cũ nhất
    expect(snap.pruned).toEqual(old.slice(0, 6))
    expect(readdirSync(backupDir).sort()).toEqual([...old.slice(6), snapName(NOW), ...unrelated].sort())
  })

  test('--keys-dir trỏ thẳng vào một bản sao lưu cũ: dọn bản cũ không xoá chính thư mục đang dùng', () => {
    const backupDir = join(work, 'backup-live')
    mkdirSync(backupDir)
    const live = tool.snapshotPublisher(pub.keysDir, backupDir, Date.UTC(2020, 0, 1)).path
    for (let i = 0; i < 20; i++) mkdirSync(join(backupDir, snapName(Date.UTC(2021, 0, 1 + i))))
    const snap = tool.snapshotPublisher(live, backupDir, NOW)
    expect(snap.pruned).toEqual([snapName(Date.UTC(2021, 0, 1))])
    expect(existsSync(join(live, 'signing-key.pem'))).toBe(true)
  })

  test('thư mục sao lưu trong thư mục người phát hành hay trong repo git → từ chối, không tạo gì', () => {
    expect(() => tool.setBackupDir(pub, join(pub.keysDir, 'backup'))).toThrow(/inside the publisher folder/)
    expect(() => tool.setBackupDir(pub, pub.keysDir)).toThrow(/inside the publisher folder/)
    expect(() => tool.snapshotPublisher(pub.keysDir, join(pub.keysDir, 'content-keys'), NOW)).toThrow(/inside the publisher folder/)
    expect(existsSync(join(pub.keysDir, 'backup'))).toBe(false)
    const repo = join(work, 'some-repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    expect(() => tool.setBackupDir(pub, join(repo, 'backups'))).toThrow(/git repository/)
    expect(existsSync(join(repo, 'backups'))).toBe(false)
    // git worktree: `.git` là file chứ không phải thư mục
    const worktree = join(work, 'some-worktree')
    mkdirSync(worktree)
    writeFileSync(join(worktree, '.git'), 'gitdir: ../elsewhere\n')
    expect(() => tool.snapshotPublisher(pub.keysDir, join(worktree, 'a', 'b'), NOW)).toThrow(/git repository/)
    expect(tool.loadPublisher(pub.keysDir).state.backupDir).toBeUndefined()
  })

  test('cài đặt backupDir: lưu vào publisher.json, biến môi trường thắng, không lọt vào danh mục', () => {
    // Có dấu cách: không thể tình cờ xuất hiện trong chữ ký / khoá base64url của danh mục
    const dir = tool.setBackupDir(pub, join(work, 'usb drive', 'infra'))!
    expect(existsSync(dir)).toBe(true)
    expect(tool.loadPublisher(pub.keysDir).state.backupDir).toBe(dir)
    expect(tool.backupTarget(pub.state, {})).toEqual({ dir, from: 'publisher.json' })
    expect(tool.backupTarget(pub.state, { INFRA_PUBLISHER_BACKUP: join(work, 'other') })).toEqual({ dir: resolve(work, 'other'), from: 'INFRA_PUBLISHER_BACKUP' })
    // Đường dẫn máy người phát hành không được đi vào danh mục công khai
    const text = readFileSync(tool.buildCatalog(pub, { out: join(work, 'out-backup') }, NOW), 'utf8')
    expect(text).not.toContain('backupDir')
    expect(text).not.toContain('usb drive')
    tool.setBackupDir(pub, null)
    expect(tool.backupTarget(pub.state, {})).toBeNull()
    expect(tool.loadPublisher(pub.keysDir).state.backupDir).toBeUndefined()
  })

  test('thư mục sao lưu không còn (ổ đã rút) → báo lỗi, không tự tạo thư mục mới', () => {
    const gone = join(work, 'unplugged', 'backup')
    expect(() => tool.snapshotPublisher(pub.keysDir, gone, NOW)).toThrow(/does not exist/)
    expect(existsSync(join(work, 'unplugged'))).toBe(false)
  })
})

describe('công cụ phát hành: cấp mã theo plugin, nguồn đề xuất', () => {
  test('cấp mã mà không ghi --plugins thì từ chối (trước đây ngầm mở mọi plugin)', () => {
    expect(() => tool.issueLicense(pub, { name: 'Tester', machine: MACHINE }, NOW)).toThrow(/--plugins is required/)
    expect(() => tool.issueLicense(pub, { name: 'Tester', machine: MACHINE, plugins: '' }, NOW)).toThrow(/--plugins is required/)
    expect(() => tool.issueLicense(pub, { name: 'Tester', machine: MACHINE, plugins: ' , ' }, NOW)).toThrow(/no plugin id/)
  })

  test('featured trong publisher.json ra danh mục và app đọc lại đúng; sai thì từ chối trước khi ghi', () => {
    const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string
    const before = pub.state.sequence
    pub.state.featured = [{ name: 'Example Plugins', catalogUrl: 'https://example.com/dist/catalog.json', key: other }]
    try {
      const c = catalogOf(readFileSync(tool.buildCatalog(pub, { out: join(work, 'out-featured') }, NOW + 60_000), 'utf8'))
      expect(c.featured).toEqual([{ name: 'Example Plugins', catalogUrl: 'https://example.com/dist/catalog.json', key: other }])
      pub.state.featured = [{ name: 'Chính nó', catalogUrl: 'https://example.com/x/catalog.json', key: pub.state.key }]
      expect(() => tool.buildCatalog(pub, { out: join(work, 'out-featured') }, NOW + 120_000)).toThrow(/own key/)
      pub.state.featured = [{ name: 'http', catalogUrl: 'http://example.com/x/catalog.json', key: other }]
      expect(() => tool.buildCatalog(pub, { out: join(work, 'out-featured') }, NOW + 120_000)).toThrow(/https/)
    } finally {
      delete pub.state.featured
    }
    expect(pub.state.sequence).toBeGreaterThan(before)
    // Không có featured: danh mục không có trường đó (danh mục chính thức cũ giữ nguyên từng byte)
    const plain = JSON.parse(JSON.parse(readFileSync(tool.buildCatalog(pub, { out: join(work, 'out-featured') }, NOW + 180_000), 'utf8')).payload)
    expect('featured' in plain).toBe(false)
  })
})
