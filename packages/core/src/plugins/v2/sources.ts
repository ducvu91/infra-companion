import type {
  MarketplaceV2LicenseDto,
  MarketplaceV2LicenseStatus,
  MarketplaceV2PluginDto,
  MarketplaceV2SourceDto,
  MarketplaceV2SourceError,
  PluginV2AccessStatus,
  PluginV2InstallVia,
  PluginV2LockReason
} from '@infra/shared'
import { catalogHasUpdate, type CatalogFeaturedSource, type CatalogPluginEntry, type CatalogV1 } from './catalog'
import { ed25519PublicKey, keyFingerprint } from './distCodec'
import { evaluateLicense, isAllowedCatalogUrl, sourceIdOf, type LicenseStatus, type LicenseV1, type SourceRef } from './license'
import { isCompatibleWithApp } from './manifest'

/**
 * Nguồn plugin ở main (`plugins/sources-v2.json`): nguồn đã thêm, plugin nào cài từ nguồn nào bằng
 * đường nào, trạng thái đăng nhập GitHub (phần không bí mật). Bí mật (mã kích hoạt, token GitHub,
 * khoá nội dung) nằm trong vault, KHÔNG ở đây.
 *
 * Cùng kiểu với `state.ts`: hàm thuần, không đổi đối số, parse không throw và bỏ phần hỏng. File
 * hỏng thì tệ nhất là mất danh sách nguồn — plugin đã cài vẫn còn trên đĩa, plugin hạn chế thì
 * khoá lại cho tới khi thêm lại nguồn (an toàn).
 */

/** Không kiểm lại được quyền GitHub (mất mạng) quá chừng này thì plugin hạn chế tạm khoá. */
export const GITHUB_OFFLINE_GRACE_MS = 30 * 24 * 60 * 60 * 1000
/** Quyền GitHub được kiểm lại sau chừng này (lúc mở app / làm mới nguồn). */
export const GITHUB_RECHECK_MS = 12 * 60 * 60 * 1000

export interface SourceRecord {
  id: string
  catalogUrl: string
  key: string
  name: string
  builtin: boolean
  /**
   * Nguồn do danh mục chính thức đề xuất, app tự thêm (người dùng chưa tự dán link / mã của nó).
   * Danh mục chính thức thôi đề xuất thì app tự gỡ nếu chưa cài gì từ nó. Người dùng tự thêm lại
   * (link / mã) thì cờ này về false: nguồn thành của họ, không bị gỡ theo danh mục chính thức nữa.
   */
  featured: boolean
  addedAt: number
  /** `sequence` cao nhất đã thấy — danh mục thấp hơn bị từ chối (chống đưa lại danh mục cũ). */
  lastSequence: number
  fetchedAt: number | null
  error: MarketplaceV2SourceError | null
  errorDetail: string | null
}

export interface InstallRecord {
  sourceId: string
  version: string
  via: PluginV2InstallVia
  /** Mã giấy phép dùng để cài (via = license). */
  lid: string | null
  installedAt: number
}

export interface GithubRecord {
  login: string | null
  /** Lần cuối GitHub xác nhận còn quyền đọc repo. */
  lastOkAt: number | null
  lastCheckAt: number | null
  /** GitHub trả lời rõ là không còn quyền (khác mất mạng). */
  lost: boolean
}

/**
 * Token GitHub của một nguồn (giá trị cất trong vault, scope `github`). Token người dùng của GitHub
 * App mặc định sống 8 giờ, refresh token sống 6 tháng và ĐỔI MỚI sau mỗi lần dùng. Thiếu bước làm
 * mới thì 8 giờ sau đăng nhập, lần kiểm quyền nhận 401 và plugin khoá lại.
 */
export interface GithubTokenSet {
  access: string
  refresh: string | null
  /** null = token không hết hạn (GitHub App đã tắt hết hạn token). */
  accessExpiresAt: number | null
  refreshExpiresAt: number | null
}

/** Làm mới sớm chừng này trước giờ hết hạn, để lời gọi đang dở không rơi đúng lúc token chết. */
export const GITHUB_TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000

const TOKEN_RE = /^[\x21-\x7e]{8,512}$/

/** Từ câu trả lời của `login/oauth/access_token` (device flow hay refresh). Thiếu / sai thì null. */
export function githubTokenFromResponse(r: Record<string, unknown>, now: number): GithubTokenSet | null {
  if (typeof r.access_token !== 'string' || !TOKEN_RE.test(r.access_token)) return null
  const refresh = typeof r.refresh_token === 'string' && TOKEN_RE.test(r.refresh_token) ? r.refresh_token : null
  const secs = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null)
  const accessIn = secs(r.expires_in)
  const refreshIn = secs(r.refresh_token_expires_in)
  return {
    access: r.access_token,
    refresh,
    accessExpiresAt: accessIn === null ? null : now + accessIn * 1000,
    refreshExpiresAt: refresh === null || refreshIn === null ? null : now + refreshIn * 1000
  }
}

/** Đọc giá trị trong vault. Không throw; hỏng thì null (= chưa đăng nhập). */
export function parseGithubTokenSet(text: string | null): GithubTokenSet | null {
  if (!text) return null
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObj(raw) || typeof raw.access !== 'string' || !TOKEN_RE.test(raw.access)) return null
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  return {
    access: raw.access,
    refresh: typeof raw.refresh === 'string' && TOKEN_RE.test(raw.refresh) ? raw.refresh : null,
    accessExpiresAt: num(raw.accessExpiresAt),
    refreshExpiresAt: num(raw.refreshExpiresAt)
  }
}

export function serializeGithubTokenSet(t: GithubTokenSet): string {
  return JSON.stringify({ access: t.access, refresh: t.refresh, accessExpiresAt: t.accessExpiresAt, refreshExpiresAt: t.refreshExpiresAt })
}

/**
 * Bước tiếp theo trước khi gọi GitHub: dùng token đang có, làm mới, hay token đã chết hẳn (phải
 * đăng nhập lại). `force` = GitHub vừa trả 401 cho token đang có.
 */
export function githubTokenAction(t: GithubTokenSet, now: number, force = false): 'use' | 'refresh' | 'expired' {
  const accessDead = force || (t.accessExpiresAt !== null && now >= t.accessExpiresAt - GITHUB_TOKEN_REFRESH_SKEW_MS)
  if (!accessDead) return 'use'
  if (t.refresh === null || (t.refreshExpiresAt !== null && now >= t.refreshExpiresAt)) {
    // Không làm mới được. Token chưa tới giờ hết hạn thật thì vẫn thử dùng (chỉ trong khoảng sớm)
    return !force && t.accessExpiresAt !== null && now < t.accessExpiresAt ? 'use' : 'expired'
  }
  return 'refresh'
}

export interface SourcesState {
  version: 1
  sources: Record<string, SourceRecord>
  installs: Record<string, InstallRecord>
  github: Record<string, GithubRecord>
  /** Nguồn đề xuất người dùng đã gỡ: không tự thêm lại. Tự dán link / mã thì bỏ khỏi đây. */
  hiddenFeatured: string[]
}

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SOURCE_ID_RE = /^[0-9a-z]{12}$/
const LICENSE_ID_RE = /^[0-9A-Z]{8,26}$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?$/
const ERRORS: readonly MarketplaceV2SourceError[] = ['network', 'http', 'too-large', 'json', 'format', 'signature', 'key', 'version']
const VIAS: readonly PluginV2InstallVia[] = ['public', 'license', 'github']

export function emptySourcesState(): SourcesState {
  return { version: 1, sources: {}, installs: {}, github: {}, hiddenFeatured: [] }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null)

export function parseSourcesState(raw: string | null): SourcesState {
  const state = emptySourcesState()
  if (!raw) return state
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return state
  }
  if (!isObj(data)) return state
  if (isObj(data.sources)) {
    for (const [id, s] of Object.entries(data.sources)) {
      if (!isObj(s) || !SOURCE_ID_RE.test(id)) continue
      if (!isAllowedCatalogUrl(s.catalogUrl) || !ed25519PublicKey(s.key) || sourceIdOf(s.key as string) !== id) continue
      state.sources[id] = {
        id,
        catalogUrl: s.catalogUrl,
        key: s.key as string,
        name: text(s.name, 80) ?? id,
        builtin: s.builtin === true,
        featured: s.builtin !== true && s.featured === true,
        addedAt: num(s.addedAt) ?? 0,
        lastSequence: num(s.lastSequence) ?? 0,
        fetchedAt: num(s.fetchedAt),
        error: (ERRORS as readonly unknown[]).includes(s.error) ? (s.error as MarketplaceV2SourceError) : null,
        errorDetail: text(s.errorDetail, 200)
      }
    }
  }
  if (isObj(data.installs)) {
    for (const [pluginId, i] of Object.entries(data.installs)) {
      if (!isObj(i) || !ID_RE.test(pluginId) || typeof i.sourceId !== 'string' || !SOURCE_ID_RE.test(i.sourceId)) continue
      if (typeof i.version !== 'string' || !SEMVER_RE.test(i.version) || !(VIAS as readonly unknown[]).includes(i.via)) continue
      const lid = typeof i.lid === 'string' && LICENSE_ID_RE.test(i.lid) ? i.lid : null
      if (i.via === 'license' && !lid) continue
      state.installs[pluginId] = { sourceId: i.sourceId, version: i.version, via: i.via as PluginV2InstallVia, lid, installedAt: num(i.installedAt) ?? 0 }
    }
  }
  if (isObj(data.github)) {
    for (const [sourceId, g] of Object.entries(data.github)) {
      if (!isObj(g) || !SOURCE_ID_RE.test(sourceId)) continue
      state.github[sourceId] = { login: text(g.login, 39), lastOkAt: num(g.lastOkAt), lastCheckAt: num(g.lastCheckAt), lost: g.lost === true }
    }
  }
  if (Array.isArray(data.hiddenFeatured)) {
    state.hiddenFeatured = [...new Set(data.hiddenFeatured.filter((x): x is string => typeof x === 'string' && SOURCE_ID_RE.test(x)))].slice(0, 200)
  }
  return state
}

export function serializeSourcesState(state: SourcesState): string {
  return `${JSON.stringify(state, null, 2)}\n`
}

/**
 * Thêm nguồn (hoặc cập nhật địa chỉ danh mục nếu đã có cùng khoá). Nguồn cài sẵn không bị đổi
 * địa chỉ bởi mã người dùng dán vào.
 */
export function addSource(state: SourcesState, ref: SourceRef, now: number, builtin = false): SourcesState {
  const id = sourceIdOf(ref.key)
  const existing = state.sources[id]
  // Người dùng tự thêm (link / mã): nguồn thành của họ — bỏ cờ đề xuất và bỏ khỏi danh sách đã ẩn
  const hiddenFeatured = state.hiddenFeatured.filter((x) => x !== id)
  const adopted = hiddenFeatured.length !== state.hiddenFeatured.length || (existing?.featured ?? false)
  if (existing && (existing.builtin || existing.catalogUrl === ref.catalogUrl) && existing.builtin === builtin && !adopted) return state
  const record: SourceRecord = existing
    ? { ...existing, catalogUrl: existing.builtin ? existing.catalogUrl : ref.catalogUrl, builtin: existing.builtin || builtin, featured: false }
    : { id, catalogUrl: ref.catalogUrl, key: ref.key, name: ref.name, builtin, featured: false, addedAt: now, lastSequence: 0, fetchedAt: null, error: null, errorDetail: null }
  return { ...state, sources: { ...state.sources, [id]: record }, hiddenFeatured }
}

function dropSource(state: SourcesState, sourceId: string): SourcesState {
  const sources = { ...state.sources }
  delete sources[sourceId]
  const github = { ...state.github }
  delete github[sourceId]
  return { ...state, sources, github }
}

/** Gỡ nguồn người dùng bấm gỡ. Nguồn đề xuất thì ghi nhớ để không tự thêm lại. */
export function removeSource(state: SourcesState, sourceId: string): SourcesState {
  const src = state.sources[sourceId]
  if (!src || src.builtin) return state
  const next = dropSource(state, sourceId)
  return src.featured && !next.hiddenFeatured.includes(sourceId) ? { ...next, hiddenFeatured: [...next.hiddenFeatured, sourceId] } : next
}

/**
 * Áp danh sách nguồn đề xuất của danh mục CHÍNH THỨC (nơi gọi phải bảo đảm điều đó): thêm nguồn
 * chưa có và chưa bị người dùng ẩn; nguồn đề xuất mà danh mục thôi ghi thì gỡ nếu chưa cài plugin
 * nào từ nó (đề xuất nhầm / nguồn bị lộ khoá thì rút được). Nguồn người dùng tự thêm không bị đụng.
 * `added` = id nguồn mới thêm, để nơi gọi tải danh mục của chúng.
 */
export function applyFeaturedSources(state: SourcesState, featured: readonly CatalogFeaturedSource[], now: number): { state: SourcesState; added: string[] } {
  let next = state
  const added: string[] = []
  const listed = new Set<string>()
  for (const f of featured) {
    const id = sourceIdOf(f.key)
    listed.add(id)
    const existing = next.sources[id]
    if (existing) {
      // Nguồn chính thức đổi chỗ đặt danh mục của nguồn đề xuất: theo (chỉ khi app tự thêm nó)
      if (existing.featured && existing.catalogUrl !== f.catalogUrl) next = { ...next, sources: { ...next.sources, [id]: { ...existing, catalogUrl: f.catalogUrl } } }
      continue
    }
    if (next.hiddenFeatured.includes(id)) continue
    const record: SourceRecord = { id, catalogUrl: f.catalogUrl, key: f.key, name: f.name, builtin: false, featured: true, addedAt: now, lastSequence: 0, fetchedAt: null, error: null, errorDetail: null }
    next = { ...next, sources: { ...next.sources, [id]: record } }
    added.push(id)
  }
  for (const src of Object.values(next.sources)) {
    if (!src.featured || listed.has(src.id)) continue
    if (Object.values(next.installs).some((i) => i.sourceId === src.id)) continue
    next = dropSource(next, src.id)
  }
  return { state: next, added }
}

export function recordCatalog(state: SourcesState, sourceId: string, catalog: CatalogV1, now: number): SourcesState {
  const s = state.sources[sourceId]
  if (!s) return state
  return {
    ...state,
    sources: {
      ...state.sources,
      [sourceId]: { ...s, name: catalog.name, lastSequence: Math.max(s.lastSequence, catalog.sequence), fetchedAt: now, error: null, errorDetail: null }
    }
  }
}

export function recordSourceError(state: SourcesState, sourceId: string, error: MarketplaceV2SourceError, detail: string | null): SourcesState {
  const s = state.sources[sourceId]
  if (!s) return state
  return { ...state, sources: { ...state.sources, [sourceId]: { ...s, error, errorDetail: detail ? detail.slice(0, 200) : null } } }
}

export function recordInstall(state: SourcesState, pluginId: string, install: InstallRecord): SourcesState {
  return { ...state, installs: { ...state.installs, [pluginId]: install } }
}

export function removeInstall(state: SourcesState, pluginId: string): SourcesState {
  if (!state.installs[pluginId]) return state
  const installs = { ...state.installs }
  delete installs[pluginId]
  return { ...state, installs }
}

export function setGithubRecord(state: SourcesState, sourceId: string, record: GithubRecord | null): SourcesState {
  const github = { ...state.github }
  if (record) github[sourceId] = record
  else delete github[sourceId]
  return { ...state, github }
}

// ---------------------------------------------------------------------------------------------
// Quyết định: cài bằng đường nào, plugin đã cài còn chạy được không
// ---------------------------------------------------------------------------------------------

export type InstallRoute =
  | { via: 'public' }
  | { via: 'license'; license: LicenseV1 }
  | { via: 'github' }
  | { via: null; reason: PluginV2LockReason }

export interface RouteContext {
  /** Mã kích hoạt đã kiểm chữ ký, của mọi nguồn (lọc theo khoá ở đây). */
  licenses: readonly LicenseV1[]
  /** Vault khoá thì chưa đọc được mã — plugin hạn chế báo "mở khoá app" thay vì "chưa có mã". */
  vaultUnlocked: boolean
  /** Có token GitHub trong vault cho nguồn này. */
  githubSignedIn: boolean
  github: GithubRecord | null
  machine: string
  now: number
}

/** Lý do "nặng" hơn đứng trước: báo đúng điều người dùng cần làm. */
const REASON_ORDER: readonly LicenseStatus[] = ['revoked', 'expired', 'machine', 'not-covered']

function githubUsable(ctx: RouteContext): boolean {
  if (!ctx.githubSignedIn || !ctx.github || ctx.github.lost) return false
  return ctx.github.lastOkAt !== null && ctx.now - ctx.github.lastOkAt <= GITHUB_OFFLINE_GRACE_MS
}

/**
 * Plugin này trong danh mục cài được bằng đường nào. Mã kích hoạt trước (chạy được không cần
 * mạng), rồi GitHub. Khoá thì trả lý do để Marketplace nói đúng việc cần làm.
 */
export function chooseInstallRoute(entry: CatalogPluginEntry, catalog: CatalogV1, ctx: RouteContext): InstallRoute {
  if (entry.access === 'public') return { via: 'public' }
  const mine = ctx.licenses.filter((l) => l.source.key === catalog.key)
  const statuses = mine.map((l) => ({ l, s: evaluateLicense(l, { machine: ctx.machine, now: ctx.now, revoked: catalog.revoked, pluginId: entry.id }) }))
  const usable = statuses.find((x) => x.s === 'ok' && entry.keys[x.l.lid] !== undefined)
  if (usable) return { via: 'license', license: usable.l }
  if (catalog.github && githubUsable(ctx)) return { via: 'github' }
  if (statuses.some((x) => x.s === 'ok')) return { via: null, reason: 'pending-catalog' }
  if (catalog.github && ctx.githubSignedIn && ctx.github?.lost) return { via: null, reason: 'github-lost' }
  for (const reason of REASON_ORDER) {
    if (statuses.some((x) => x.s === reason)) return { via: null, reason: reason as PluginV2LockReason }
  }
  return { via: null, reason: ctx.vaultUnlocked ? 'no-code' : 'vault-locked' }
}

export interface InstalledAccessInput {
  pluginId: string
  install: InstallRecord
  /** Mã ghi trong bản ghi cài (đọc từ vault, đã kiểm chữ ký); null = không còn trong vault. */
  license: LicenseV1 | null
  /** `revoked` của danh mục mới nhất đã kiểm, [] nếu chưa tải được. */
  revoked: readonly string[]
  githubSignedIn: boolean
  github: GithubRecord | null
  machine: string
  now: number
  vaultUnlocked: boolean
  /** Có khoá nội dung của plugin trong vault. */
  hasKey: boolean
}

/** Plugin hạn chế đã cài còn được chạy không. Gói công khai (thư mục thường) luôn `ok`. */
export function installedAccessStatus(input: InstalledAccessInput): PluginV2AccessStatus {
  const { install } = input
  if (install.via === 'public') return 'ok'
  if (!input.vaultUnlocked) return 'vault-locked'
  // Lý do mất quyền đứng trước "thiếu khoá": thu hồi / mất quyền GitHub thì app xoá luôn khoá, và
  // báo "thiếu khoá, cài lại" lúc đó là chỉ người dùng đi một đường không dẫn tới đâu.
  if (install.via === 'license') {
    if (!input.license) return 'no-license'
    // Mã cấp lại có thể đổi phạm vi: plugin không còn trong mã → khoá
    const status = evaluateLicense(input.license, { machine: input.machine, now: input.now, revoked: input.revoked, pluginId: input.pluginId })
    if (status !== 'ok') return status
  } else {
    // Chưa / không còn đăng nhập (đăng xuất, token hết hạn hẳn): khoá, nhưng KHÔNG phải mất quyền —
    // đăng nhập lại là chạy, khoá nội dung giữ nguyên trong vault
    if (!input.githubSignedIn || !input.github) return 'github-signed-out'
    if (input.github.lost) return 'github-lost'
    if (input.github.lastOkAt === null || input.now - input.github.lastOkAt > GITHUB_OFFLINE_GRACE_MS) return 'github-stale'
  }
  return input.hasKey ? 'ok' : 'no-key'
}

// ---------------------------------------------------------------------------------------------
// Marketplace
// ---------------------------------------------------------------------------------------------

export interface MarketplaceInput {
  state: SourcesState
  /** Danh mục đã kiểm của từng nguồn (bản tải mới nhất hoặc bản lưu tạm); null = chưa có. */
  catalogs: Readonly<Record<string, CatalogV1 | null>>
  licenses: readonly LicenseV1[]
  vaultUnlocked: boolean
  /** sourceId → có token GitHub trong vault. */
  githubSignedIn: Readonly<Record<string, boolean>>
  /** Plugin v2 đang có trên đĩa (mọi nguồn + chép tay). */
  installed: ReadonlyArray<{ id: string; version: string }>
  machine: string
  now: number
  appVersion: string
}

function licenseDto(l: LicenseV1, catalog: CatalogV1 | null, machine: string, now: number): MarketplaceV2LicenseDto {
  const s = evaluateLicense(l, { machine, now, revoked: catalog?.revoked ?? [] })
  const status: MarketplaceV2LicenseStatus = s === 'not-covered' ? 'ok' : s
  return { lid: l.lid, holder: l.holder, plugins: [...l.plugins], issuedAt: l.issuedAt, expiresAt: l.expiresAt, status }
}

function githubStatus(record: GithubRecord | null, signedIn: boolean, now: number): 'signed-out' | 'ok' | 'lost' | 'stale' {
  if (!signedIn || !record) return 'signed-out'
  if (record.lost) return 'lost'
  if (record.lastOkAt === null || now - record.lastOkAt > GITHUB_OFFLINE_GRACE_MS) return 'stale'
  return 'ok'
}

/** Nguồn cài sẵn trước, rồi theo thứ tự thêm. */
export function buildMarketplace(input: MarketplaceInput): MarketplaceV2SourceDto[] {
  const installedVersion = new Map(input.installed.map((p) => [p.id, p.version]))
  return Object.values(input.state.sources)
    .sort((a, b) => Number(b.builtin) - Number(a.builtin) || a.addedAt - b.addedAt)
    .map((src) => {
      const catalog = input.catalogs[src.id] ?? null
      const signedIn = input.githubSignedIn[src.id] === true
      const record = input.state.github[src.id] ?? null
      const ctx: RouteContext = {
        licenses: input.licenses,
        vaultUnlocked: input.vaultUnlocked,
        githubSignedIn: signedIn,
        github: record,
        machine: input.machine,
        now: input.now
      }
      const plugins: MarketplaceV2PluginDto[] = (catalog?.plugins ?? []).map((e) => {
        const route = chooseInstallRoute(e, catalog!, ctx)
        const install = input.state.installs[e.id]
        const onDisk = installedVersion.get(e.id) ?? null
        const fromHere = install?.sourceId === src.id && onDisk !== null
        return {
          sourceId: src.id,
          id: e.id,
          name: e.name,
          version: e.version,
          description: e.description,
          author: e.author,
          category: e.category,
          tags: [...e.tags],
          permissions: [...e.permissions],
          minAppVersion: e.minAppVersion,
          size: e.package.size,
          restricted: e.access === 'restricted',
          via: route.via,
          lockReason: route.via === null ? route.reason : null,
          installedVersion: fromHere ? onDisk : null,
          conflict: onDisk !== null && !fromHere,
          compatible: isCompatibleWithApp(e, input.appVersion),
          price: e.price,
          hasContact: (e.buyUrl ?? catalog!.contact?.url ?? null) !== null
        }
      })
      return {
        id: src.id,
        name: src.name,
        catalogUrl: src.catalogUrl,
        fingerprint: keyFingerprint(src.key),
        builtin: src.builtin,
        featured: src.featured,
        fetchedAt: src.fetchedAt,
        error: src.error,
        errorDetail: src.errorDetail,
        github: catalog?.github ? { repo: catalog.github.repo, login: signedIn ? (record?.login ?? null) : null, status: githubStatus(record, signedIn, input.now) } : null,
        contact: catalog?.contact ? { label: catalog.contact.label } : null,
        licenses: input.licenses.filter((l) => l.source.key === src.key).map((l) => licenseDto(l, catalog, input.machine, input.now)),
        plugins,
        dropped: catalog?.dropped.length ?? 0
      }
    })
}

/** Bản mới hơn cho plugin đã cài từ nguồn (null = không có / chưa tải được danh mục). */
export function availableUpdate(
  pluginId: string,
  install: InstallRecord | undefined,
  installedVersion: string,
  catalogs: Readonly<Record<string, CatalogV1 | null>>
): string | null {
  if (!install) return null
  const entry = catalogs[install.sourceId]?.plugins.find((p) => p.id === pluginId)
  return entry && catalogHasUpdate(entry, installedVersion) ? entry.version : null
}
