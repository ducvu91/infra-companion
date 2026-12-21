import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import type { CatalogPluginEntry, CatalogV1 } from './catalog'
import { machineCodeFromRaw, sourceIdOf, type LicenseV1 } from './license'
import {
  GITHUB_OFFLINE_GRACE_MS,
  GITHUB_TOKEN_REFRESH_SKEW_MS,
  addSource,
  applyFeaturedSources,
  githubTokenAction,
  githubTokenFromResponse,
  parseGithubTokenSet,
  serializeGithubTokenSet,
  availableUpdate,
  buildMarketplace,
  chooseInstallRoute,
  emptySourcesState,
  installedAccessStatus,
  parseSourcesState,
  recordCatalog,
  recordInstall,
  recordSourceError,
  removeSource,
  serializeSourcesState,
  type GithubRecord,
  type InstallRecord,
  type RouteContext
} from './sources'

const newKey = (): string => generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string
const KEY = newKey()
const OFFICIAL_KEY = newKey()
const SRC = sourceIdOf(KEY)
const OFFICIAL = sourceIdOf(OFFICIAL_KEY)
const NOW = Date.UTC(2026, 11, 18)
const MACHINE = machineCodeFromRaw('machine-a')
const URL_A = 'https://example.com/plugins-dist/catalog.json'

function entry(over: Partial<CatalogPluginEntry> = {}): CatalogPluginEntry {
  return {
    id: 'log-tool',
    name: 'Log tool',
    version: '1.2.0',
    description: null,
    author: null,
    category: 'tools',
    tags: [],
    permissions: ['hosts.exec'],
    minAppVersion: null,
    access: 'restricted',
    package: { url: 'https://example.com/p.ipkg', sha256: 'a'.repeat(64), size: 1000 },
    ck: null,
    keys: {},
    price: null,
    buyUrl: null,
    ...over
  }
}

function catalog(plugins: CatalogPluginEntry[], over: Partial<CatalogV1> = {}): CatalogV1 {
  return { name: 'Example Publisher', key: KEY, sequence: 4, issuedAt: '', github: null, contact: null, revoked: [], plugins, dropped: [], featured: [], ...over }
}

function lic(over: Partial<LicenseV1> = {}): LicenseV1 {
  return {
    lid: 'LIC0000000000001',
    source: { catalogUrl: URL_A, key: KEY, name: 'Example Publisher' },
    holder: 'Tester',
    machine: MACHINE.replace(/-/g, ''),
    plugins: ['log-tool'],
    issuedAt: NOW - 1000,
    expiresAt: null,
    licenseKey: Buffer.alloc(32),
    code: 'IPL1.x.y',
    ...over
  }
}

const gh = (over: Partial<GithubRecord> = {}): GithubRecord => ({ login: 'octo', lastOkAt: NOW - 1000, lastCheckAt: NOW - 1000, lost: false, ...over })

function ctx(over: Partial<RouteContext> = {}): RouteContext {
  return { licenses: [], vaultUnlocked: true, githubSignedIn: false, github: null, machine: MACHINE, now: NOW, ...over }
}

describe('sources-v2.json', () => {
  test('ghi rồi đọc lại giữ nguyên', () => {
    let s = addSource(emptySourcesState(), { catalogUrl: URL_A, key: KEY, name: 'Example Publisher' }, NOW)
    s = recordInstall(s, 'log-tool', { sourceId: SRC, version: '1.2.0', via: 'license', lid: 'LIC0000000000001', installedAt: NOW })
    expect(parseSourcesState(serializeSourcesState(s))).toEqual(s)
  })

  test('phần hỏng bị bỏ, phần đúng giữ lại; không bao giờ throw', () => {
    const raw = JSON.stringify({
      sources: {
        [SRC]: { catalogUrl: URL_A, key: KEY, name: 'ok' },
        badid: { catalogUrl: URL_A, key: KEY },
        // id không khớp khoá → bỏ (ai đó sửa tay để mạo danh nguồn)
        [OFFICIAL]: { catalogUrl: URL_A, key: KEY },
        aaaaaaaaaaaa: { catalogUrl: 'http://example.com/c.json', key: KEY }
      },
      installs: {
        'log-tool': { sourceId: SRC, version: '1.0.0', via: 'license' },
        'ok-one': { sourceId: SRC, version: '1.0.0', via: 'public' },
        'BAD ID': { sourceId: SRC, version: '1.0.0', via: 'public' }
      }
    })
    const s = parseSourcesState(raw)
    expect(Object.keys(s.sources)).toEqual([SRC])
    expect(Object.keys(s.installs)).toEqual(['ok-one'])
    expect(parseSourcesState('{oops')).toEqual(emptySourcesState())
    expect(parseSourcesState(null)).toEqual(emptySourcesState())
  })

  test('thêm lại cùng khoá với địa chỉ mới → cập nhật địa chỉ, không thêm nguồn thứ hai', () => {
    const a = addSource(emptySourcesState(), { catalogUrl: URL_A, key: KEY, name: 'A' }, NOW)
    const b = addSource(a, { catalogUrl: 'https://example.net/catalog.json', key: KEY, name: 'A' }, NOW + 1)
    expect(Object.keys(b.sources)).toEqual([SRC])
    expect(b.sources[SRC]!.catalogUrl).toBe('https://example.net/catalog.json')
    expect(addSource(a, { catalogUrl: URL_A, key: KEY, name: 'A' }, NOW + 1)).toBe(a)
  })

  test('nguồn cài sẵn: mã dán vào không đổi được địa chỉ, không gỡ được', () => {
    const a = addSource(emptySourcesState(), { catalogUrl: URL_A, key: OFFICIAL_KEY, name: 'Official' }, NOW, true)
    const b = addSource(a, { catalogUrl: 'https://evil.example.net/c.json', key: OFFICIAL_KEY, name: 'x' }, NOW)
    expect(b.sources[OFFICIAL]!.catalogUrl).toBe(URL_A)
    expect(removeSource(b, OFFICIAL)).toBe(b)
  })

  test('sequence chỉ tăng; lỗi tải giữ lại để báo', () => {
    let s = addSource(emptySourcesState(), { catalogUrl: URL_A, key: KEY, name: 'A' }, NOW)
    s = recordCatalog(s, SRC, catalog([], { sequence: 7 }), NOW)
    s = recordCatalog(s, SRC, catalog([], { sequence: 5 }), NOW)
    expect(s.sources[SRC]!.lastSequence).toBe(7)
    s = recordSourceError(s, SRC, 'network', 'offline')
    expect(s.sources[SRC]).toMatchObject({ error: 'network', errorDetail: 'offline', fetchedAt: NOW })
  })
})

describe('chooseInstallRoute', () => {
  test('gói công khai: ai cũng cài được', () => {
    expect(chooseInstallRoute(entry({ access: 'public' }), catalog([]), ctx())).toEqual({ via: 'public' })
  })

  test('mã đúng + danh mục có bản bọc → cài bằng mã', () => {
    const l = lic()
    const e = entry({ keys: { [l.lid]: 'wrapped' } })
    expect(chooseInstallRoute(e, catalog([e]), ctx({ licenses: [l] }))).toEqual({ via: 'license', license: l })
  })

  test('mã đúng nhưng danh mục chưa có bản bọc → pending-catalog (người phát hành chưa đăng lại)', () => {
    expect(chooseInstallRoute(entry(), catalog([]), ctx({ licenses: [lic()] }))).toEqual({ via: null, reason: 'pending-catalog' })
  })

  test('mã của nguồn khác không tính', () => {
    const other = lic({ source: { catalogUrl: URL_A, key: OFFICIAL_KEY, name: 'x' } })
    expect(chooseInstallRoute(entry({ keys: { [other.lid]: 'w' } }), catalog([]), ctx({ licenses: [other] }))).toEqual({ via: null, reason: 'no-code' })
  })

  test('GitHub: còn quyền → cài; mất quyền → github-lost; quá hạn offline → không dùng', () => {
    const c = catalog([], { github: { repo: 'example/plugins', clientId: 'Iv1', keysTag: 'plugin-keys' } })
    expect(chooseInstallRoute(entry(), c, ctx({ githubSignedIn: true, github: gh() }))).toEqual({ via: 'github' })
    expect(chooseInstallRoute(entry(), c, ctx({ githubSignedIn: true, github: gh({ lost: true }) }))).toEqual({ via: null, reason: 'github-lost' })
    expect(chooseInstallRoute(entry(), c, ctx({ githubSignedIn: true, github: gh({ lastOkAt: NOW - GITHUB_OFFLINE_GRACE_MS - 1 }) }))).toEqual({
      via: null,
      reason: 'no-code'
    })
    // Nguồn không bật GitHub thì token có cũng không tính
    expect(chooseInstallRoute(entry(), catalog([]), ctx({ githubSignedIn: true, github: gh() }))).toEqual({ via: null, reason: 'no-code' })
  })

  test('lý do khoá theo mức nặng: thu hồi > hết hạn > máy khác > ngoài phạm vi', () => {
    const revoked = lic({ lid: 'LIC000000000000R' })
    const expired = lic({ lid: 'LIC000000000000E', expiresAt: NOW - 1 })
    const machine = lic({ lid: 'LIC000000000000M', machine: machineCodeFromRaw('machine-b').replace(/-/g, '') })
    const c = catalog([], { revoked: [revoked.lid] })
    expect(chooseInstallRoute(entry(), c, ctx({ licenses: [machine, expired, revoked] }))).toEqual({ via: null, reason: 'revoked' })
    expect(chooseInstallRoute(entry(), c, ctx({ licenses: [machine, expired] }))).toEqual({ via: null, reason: 'expired' })
    expect(chooseInstallRoute(entry(), c, ctx({ licenses: [machine] }))).toEqual({ via: null, reason: 'machine' })
    expect(chooseInstallRoute(entry({ id: 'other' }), c, ctx({ licenses: [lic()] }))).toEqual({ via: null, reason: 'not-covered' })
  })

  test('vault khoá, chưa đọc được mã → vault-locked thay vì "chưa có mã"', () => {
    expect(chooseInstallRoute(entry(), catalog([]), ctx({ vaultUnlocked: false }))).toEqual({ via: null, reason: 'vault-locked' })
  })
})

describe('installedAccessStatus', () => {
  const base = {
    pluginId: 'log-tool',
    install: { sourceId: SRC, version: '1.2.0', via: 'license', lid: 'LIC0000000000001', installedAt: NOW } as InstallRecord,
    license: lic(),
    revoked: [] as string[],
    githubSignedIn: false,
    github: null,
    machine: MACHINE,
    now: NOW,
    vaultUnlocked: true,
    hasKey: true
  }

  test('mã kích hoạt: ok / vault khoá / mất khoá / mất mã / thu hồi / máy khác / ngoài phạm vi', () => {
    expect(installedAccessStatus(base)).toBe('ok')
    expect(installedAccessStatus({ ...base, vaultUnlocked: false })).toBe('vault-locked')
    expect(installedAccessStatus({ ...base, hasKey: false })).toBe('no-key')
    expect(installedAccessStatus({ ...base, license: null })).toBe('no-license')
    expect(installedAccessStatus({ ...base, revoked: ['LIC0000000000001'] })).toBe('revoked')
    expect(installedAccessStatus({ ...base, machine: machineCodeFromRaw('machine-b') })).toBe('machine')
    expect(installedAccessStatus({ ...base, license: lic({ plugins: ['other'] }) })).toBe('not-covered')
  })

  test('GitHub: còn quyền / mất quyền / đăng xuất / quá hạn offline', () => {
    const g = { ...base, install: { ...base.install, via: 'github' as const, lid: null }, license: null, githubSignedIn: true, github: gh() }
    expect(installedAccessStatus(g)).toBe('ok')
    expect(installedAccessStatus({ ...g, github: gh({ lost: true }) })).toBe('github-lost')
    expect(installedAccessStatus({ ...g, githubSignedIn: false })).toBe('github-signed-out')
    expect(installedAccessStatus({ ...g, github: null })).toBe('github-signed-out')
    expect(installedAccessStatus({ ...g, github: gh({ lastOkAt: NOW - GITHUB_OFFLINE_GRACE_MS - 1 }) })).toBe('github-stale')
  })

  test('mất quyền báo đúng lý do dù khoá đã bị xoá (không báo "thiếu khoá, cài lại")', () => {
    // Thu hồi / mất quyền GitHub thì app xoá luôn khoá nội dung: lý do phải là thu hồi, vì cài lại
    // cũng không được
    expect(installedAccessStatus({ ...base, hasKey: false, revoked: ['LIC0000000000001'] })).toBe('revoked')
    expect(installedAccessStatus({ ...base, hasKey: false, license: null })).toBe('no-license')
    const g = { ...base, install: { ...base.install, via: 'github' as const, lid: null }, license: null, githubSignedIn: true, github: gh({ lost: true }), hasKey: false }
    expect(installedAccessStatus(g)).toBe('github-lost')
    expect(installedAccessStatus({ ...g, github: gh() })).toBe('no-key')
  })

  test('gói công khai luôn chạy được, kể cả khi vault khoá', () => {
    expect(installedAccessStatus({ ...base, install: { ...base.install, via: 'public', lid: null }, vaultUnlocked: false, hasKey: false })).toBe('ok')
  })
})

describe('buildMarketplace', () => {
  const state = (() => {
    let s = addSource(emptySourcesState(), { catalogUrl: URL_A, key: KEY, name: 'Example Publisher' }, NOW)
    s = addSource(s, { catalogUrl: 'https://example.net/official.json', key: OFFICIAL_KEY, name: 'Official' }, NOW + 5, true)
    return recordInstall(s, 'log-tool', { sourceId: SRC, version: '1.1.0', via: 'license', lid: 'LIC0000000000001', installedAt: NOW })
  })()

  const run = (over: Partial<Parameters<typeof buildMarketplace>[0]> = {}) =>
    buildMarketplace({
      state,
      catalogs: {
        [SRC]: catalog([entry({ keys: { LIC0000000000001: 'w' } }), entry({ id: 'hello', access: 'public', ck: 'x', minAppVersion: '9.0.0' })]),
        [OFFICIAL]: catalog([entry({ id: 'hello', access: 'public', ck: 'x' })], { key: OFFICIAL_KEY, name: 'Official' })
      },
      licenses: [lic()],
      vaultUnlocked: true,
      githubSignedIn: {},
      installed: [
        { id: 'log-tool', version: '1.1.0' },
        { id: 'hello', version: '0.1.0' }
      ],
      machine: MACHINE,
      now: NOW,
      appVersion: '0.13.0',
      ...over
    })

  test('nguồn cài sẵn đứng đầu; mã hiện dưới đúng nguồn của nó', () => {
    const m = run()
    expect(m.map((s) => s.id)).toEqual([OFFICIAL, SRC])
    expect(m[0]!.licenses).toEqual([])
    expect(m[1]!.licenses).toEqual([{ lid: 'LIC0000000000001', holder: 'Tester', plugins: ['log-tool'], issuedAt: NOW - 1000, expiresAt: null, status: 'ok' }])
  })

  test('bản đã cài chỉ tính khi cài từ chính nguồn đó; trùng id từ chỗ khác → conflict', () => {
    const src = run()[1]!
    const log = src.plugins.find((p) => p.id === 'log-tool')!
    expect(log).toMatchObject({ installedVersion: '1.1.0', via: 'license', conflict: false, restricted: true })
    const hello = src.plugins.find((p) => p.id === 'hello')!
    expect(hello).toMatchObject({ installedVersion: null, conflict: true, compatible: false })
  })

  test('nguồn có GitHub: trạng thái đăng nhập', () => {
    const m = run({
      catalogs: { [SRC]: catalog([entry()], { github: { repo: 'example/plugins', clientId: 'Iv1', keysTag: 'plugin-keys' } }) },
      githubSignedIn: { [SRC]: false }
    })
    expect(m[1]!.github).toEqual({ repo: 'example/plugins', login: null, status: 'signed-out' })
  })

  test('giá + nút liên hệ: buyUrl của plugin hoặc contact của nguồn; URL không đi vào DTO', () => {
    const contact = { url: 'https://example.com/buy?m={machine}', label: 'Trang mua' }
    const plugins = [entry({ price: '199.000đ / năm' }), entry({ id: 'solo', buyUrl: 'mailto:user@example.com' }), entry({ id: 'hello', access: 'public', ck: 'x' })]
    const withContact = run({ catalogs: { [SRC]: catalog(plugins, { contact }) } })[1]!
    expect(withContact.contact).toEqual({ label: 'Trang mua' })
    expect(withContact.plugins.map((p) => [p.id, p.price, p.hasContact])).toEqual([
      ['log-tool', '199.000đ / năm', true],
      ['solo', null, true],
      ['hello', null, true]
    ])
    expect(JSON.stringify(withContact)).not.toContain('example.com/buy')
    const without = run({ catalogs: { [SRC]: catalog(plugins) } })[1]!
    expect(without.contact).toBeNull()
    expect(without.plugins.map((p) => [p.id, p.hasContact])).toEqual([
      ['log-tool', false],
      ['solo', true],
      ['hello', false]
    ])
  })

  test('availableUpdate: chỉ khi danh mục của đúng nguồn có bản mới hơn', () => {
    const catalogs = { [SRC]: catalog([entry({ version: '1.2.0' })]) }
    expect(availableUpdate('log-tool', state.installs['log-tool'], '1.1.0', catalogs)).toBe('1.2.0')
    expect(availableUpdate('log-tool', state.installs['log-tool'], '1.2.0', catalogs)).toBeNull()
    expect(availableUpdate('log-tool', undefined, '1.1.0', catalogs)).toBeNull()
  })
})

describe('token GitHub (làm mới trước khi hết hạn)', () => {
  // Giá trị mẫu, không phải token thật (định dạng tự đặt)
  const ACCESS = 'test-access-0001'
  const REFRESH = 'test-refresh-0001'

  test('đọc câu trả lời device flow / refresh: tính giờ hết hạn, bỏ giá trị lạ', () => {
    const t = githubTokenFromResponse({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 28800, refresh_token_expires_in: 15897600 }, NOW)
    expect(t).toEqual({ access: ACCESS, refresh: REFRESH, accessExpiresAt: NOW + 28_800_000, refreshExpiresAt: NOW + 15_897_600_000 })
    // GitHub App đã tắt hết hạn token: không có expires_in / refresh_token
    expect(githubTokenFromResponse({ access_token: ACCESS }, NOW)).toEqual({ access: ACCESS, refresh: null, accessExpiresAt: null, refreshExpiresAt: null })
    expect(githubTokenFromResponse({ error: 'bad_refresh_token' }, NOW)).toBeNull()
    expect(githubTokenFromResponse({ access_token: 'có dấu cách' }, NOW)).toBeNull()
    expect(githubTokenFromResponse({ access_token: ACCESS, expires_in: -5, refresh_token: 42 }, NOW)).toEqual({ access: ACCESS, refresh: null, accessExpiresAt: null, refreshExpiresAt: null })
  })

  test('lưu rồi đọc lại y nguyên; giá trị hỏng = chưa đăng nhập', () => {
    const t = githubTokenFromResponse({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 28800, refresh_token_expires_in: 100 }, NOW)!
    expect(parseGithubTokenSet(serializeGithubTokenSet(t))).toEqual(t)
    expect(parseGithubTokenSet(null)).toBeNull()
    expect(parseGithubTokenSet('{hỏng')).toBeNull()
    expect(parseGithubTokenSet(JSON.stringify({ refresh: REFRESH }))).toBeNull()
  })

  test('khi nào dùng / làm mới / phải đăng nhập lại', () => {
    const t = githubTokenFromResponse({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 28800, refresh_token_expires_in: 15897600 }, NOW)!
    expect(githubTokenAction(t, NOW)).toBe('use')
    // Sắp hết hạn: làm mới sớm
    expect(githubTokenAction(t, t.accessExpiresAt! - GITHUB_TOKEN_REFRESH_SKEW_MS + 1)).toBe('refresh')
    expect(githubTokenAction(t, t.accessExpiresAt! + 1)).toBe('refresh')
    // GitHub vừa trả 401 dù chưa tới giờ
    expect(githubTokenAction(t, NOW, true)).toBe('refresh')
    // Refresh token cũng hết hạn: phải đăng nhập lại
    expect(githubTokenAction(t, t.refreshExpiresAt! + 1)).toBe('expired')
    // Không có refresh token: còn hạn thật thì vẫn dùng nốt, hết hạn thì đăng nhập lại
    const noRefresh = { ...t, refresh: null }
    expect(githubTokenAction(noRefresh, t.accessExpiresAt! - 1000)).toBe('use')
    expect(githubTokenAction(noRefresh, t.accessExpiresAt! + 1)).toBe('expired')
    // Token không hết hạn: chỉ 401 mới làm nó chết
    const forever = { access: ACCESS, refresh: null, accessExpiresAt: null, refreshExpiresAt: null }
    expect(githubTokenAction(forever, NOW + 10 * 365 * 86_400_000)).toBe('use')
    expect(githubTokenAction(forever, NOW, true)).toBe('expired')
  })
})

describe('nguồn đề xuất của Marketplace chính thức', () => {
  const FEAT_KEY = newKey()
  const FEAT = sourceIdOf(FEAT_KEY)
  const featured = [{ name: 'Example Plugins', catalogUrl: URL_A, key: FEAT_KEY }]
  const install: InstallRecord = { sourceId: FEAT, version: '1.0.0', via: 'license', lid: 'L1', installedAt: NOW }

  test('thêm nguồn chưa có, đánh dấu featured, báo id để tải danh mục', () => {
    const { state, added } = applyFeaturedSources(emptySourcesState(), featured, NOW)
    expect(added).toEqual([FEAT])
    expect(state.sources[FEAT]).toMatchObject({ featured: true, builtin: false, catalogUrl: URL_A, name: 'Example Plugins' })
    // Áp lại lần nữa: không đổi gì
    const again = applyFeaturedSources(state, featured, NOW + 1)
    expect(again.added).toEqual([])
    expect(again.state).toBe(state)
  })

  test('nguồn người dùng đã tự thêm: không đụng, không gắn cờ đề xuất', () => {
    const own = addSource(emptySourcesState(), { catalogUrl: URL_A, key: FEAT_KEY, name: 'Của tôi' }, NOW)
    const { state, added } = applyFeaturedSources(own, featured, NOW)
    expect(added).toEqual([])
    expect(state.sources[FEAT]!.featured).toBe(false)
    // Danh mục chính thức thôi đề xuất: nguồn của người dùng vẫn còn
    expect(applyFeaturedSources(state, [], NOW).state.sources[FEAT]).toBeDefined()
  })

  test('người dùng ẩn nguồn đề xuất → không tự thêm lại; tự dán link / mã thì hiện lại và thành của họ', () => {
    const withFeat = applyFeaturedSources(emptySourcesState(), featured, NOW).state
    const hidden = removeSource(withFeat, FEAT)
    expect(hidden.sources[FEAT]).toBeUndefined()
    expect(hidden.hiddenFeatured).toEqual([FEAT])
    expect(applyFeaturedSources(hidden, featured, NOW).added).toEqual([])
    const readded = addSource(hidden, { catalogUrl: URL_A, key: FEAT_KEY, name: 'Example Plugins' }, NOW)
    expect(readded.hiddenFeatured).toEqual([])
    expect(readded.sources[FEAT]!.featured).toBe(false)
  })

  test('nhập mã của nguồn đang là đề xuất → nguồn thành của người dùng (không bị gỡ theo danh mục chính thức)', () => {
    const withFeat = applyFeaturedSources(emptySourcesState(), featured, NOW).state
    const adopted = addSource(withFeat, { catalogUrl: URL_A, key: FEAT_KEY, name: 'Example Plugins' }, NOW)
    expect(adopted.sources[FEAT]!.featured).toBe(false)
    expect(applyFeaturedSources(adopted, [], NOW).state.sources[FEAT]).toBeDefined()
  })

  test('danh mục chính thức rút đề xuất: gỡ nếu chưa cài gì, giữ nếu đã cài plugin từ nó', () => {
    const withFeat = applyFeaturedSources(emptySourcesState(), featured, NOW).state
    expect(applyFeaturedSources(withFeat, [], NOW).state.sources[FEAT]).toBeUndefined()
    // Rút đề xuất không tính là người dùng ẩn
    expect(applyFeaturedSources(withFeat, [], NOW).state.hiddenFeatured).toEqual([])
    const installed = recordInstall(withFeat, 'log-tool', install)
    expect(applyFeaturedSources(installed, [], NOW).state.sources[FEAT]).toBeDefined()
  })

  test('đổi chỗ đặt danh mục của nguồn đề xuất thì theo; nguồn người dùng tự thêm thì không', () => {
    const URL_B = 'https://example.net/moved/catalog.json'
    const withFeat = applyFeaturedSources(emptySourcesState(), featured, NOW).state
    expect(applyFeaturedSources(withFeat, [{ ...featured[0]!, catalogUrl: URL_B }], NOW).state.sources[FEAT]!.catalogUrl).toBe(URL_B)
    const own = addSource(emptySourcesState(), { catalogUrl: URL_A, key: FEAT_KEY, name: 'Của tôi' }, NOW)
    expect(applyFeaturedSources(own, [{ ...featured[0]!, catalogUrl: URL_B }], NOW).state.sources[FEAT]!.catalogUrl).toBe(URL_A)
  })

  test('cờ featured và danh sách đã ẩn sống qua lưu / đọc; dữ liệu cũ không có thì mặc định', () => {
    const withFeat = applyFeaturedSources(emptySourcesState(), featured, NOW).state
    const other = newKey()
    const st = { ...withFeat, hiddenFeatured: [sourceIdOf(other), 'BAD!', sourceIdOf(other)] }
    const back = parseSourcesState(serializeSourcesState(st))
    expect(back.sources[FEAT]!.featured).toBe(true)
    expect(back.hiddenFeatured).toEqual([sourceIdOf(other)])
    const legacy = parseSourcesState(JSON.stringify({ version: 1, sources: { [SRC]: { catalogUrl: URL_A, key: KEY, name: 'Cũ', builtin: false } } }))
    expect(legacy.sources[SRC]!.featured).toBe(false)
    expect(legacy.hiddenFeatured).toEqual([])
  })

  test('nguồn đề xuất hiện cờ featured trong DTO của Marketplace', () => {
    const withFeat = applyFeaturedSources(emptySourcesState(), featured, NOW).state
    const m = buildMarketplace({ state: withFeat, catalogs: { [FEAT]: catalog([entry()], { key: FEAT_KEY }) }, licenses: [], vaultUnlocked: true, githubSignedIn: {}, installed: [], machine: MACHINE, now: NOW, appVersion: '0.15.2' })
    expect(m.find((s) => s.id === FEAT)?.featured).toBe(true)
    expect(m.find((s) => s.id === FEAT)?.plugins.map((p) => p.id)).toEqual(['log-tool'])
  })
})
