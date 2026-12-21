import { createPublicKey, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { clipboard, net, shell } from 'electron'
import {
  CATALOG_MAX_BYTES,
  GITHUB_RECHECK_MS,
  OFFICIAL_REGISTRY_PUBLIC_KEY_PEM,
  PACKAGE_FILE_NAME,
  addSource,
  applyFeaturedSources,
  availableUpdate,
  b64urlDecode,
  b64urlEncode,
  buildMarketplace,
  chooseInstallRoute,
  contentKeyAssetName,
  contentKeyFromCatalog,
  decryptPackageFile,
  evaluateLicense,
  extractPackage,
  githubTokenAction,
  githubTokenFromResponse,
  installedAccessStatus,
  isAllowedCatalogUrl,
  isCompatibleWithApp,
  machineCodeFromRaw,
  parseCatalog,
  parseDistCode,
  parseGithubTokenSet,
  parsePackageHeader,
  parseSourcesState,
  recordCatalog,
  recordInstall,
  recordSourceError,
  removeInstall,
  removeSource,
  resolveContact,
  serializeGithubTokenSet,
  serializeSourcesState,
  setGithubRecord,
  sha256Hex,
  sourceIdOf,
  validateManifestV2,
  verifyPackage,
  type CatalogPluginEntry,
  type CatalogV1,
  type DiscoveredPluginV2,
  type GithubRecord,
  type GithubTokenSet,
  type LicenseV1,
  type PackageHeader,
  type SourcesState,
  type VaultService
} from '@infra/core'
import type {
  MarketplaceV2Dto,
  MarketplaceV2SourceError,
  PluginV2CodeResult,
  PluginV2ContactOpenResult,
  PluginV2ContactPreview,
  PluginV2GithubResult,
  PluginV2GithubStart,
  PluginV2InstallError,
  PluginV2OriginDto,
  PluginsV2OverviewDto
} from '@infra/shared'
import { readRawMachineId } from './machineId'

/**
 * Phân phối plugin v2 ở main (docs/PLUGIN-V2.md, mục "Phân phối"): nguồn, danh mục, cài / cập nhật,
 * mã kích hoạt, đăng nhập GitHub, và khoá nội dung để chạy plugin hạn chế (gói mã hoá trên đĩa).
 *
 * Mọi quyết định ("cài bằng đường nào", "plugin này còn chạy được không", danh mục / mã / gói có
 * hợp lệ không) nằm ở core và có test. Ở đây là I/O: mạng, đĩa, vault.
 *
 * Bí mật (mã kích hoạt, token GitHub, khoá nội dung) chỉ nằm trong vault và trong bộ nhớ main —
 * không bao giờ trong DTO gửi renderer, không bao giờ trong log.
 */

const FETCH_TIMEOUT_MS = 30_000
const BACKGROUND_EVERY_MS = 6 * 60 * 60 * 1000
const BACKGROUND_FIRST_MS = 20_000
const GITHUB_API = 'https://api.github.com'
const GITHUB_UA = 'infra-companion-plugins'
const GITHUB_DEVICE_URL = 'https://github.com/login/device'

/** Marketplace chính thức (cài sẵn). Khoá = khoá ký registry v1, đã nhúng trong app. */
const OFFICIAL_CATALOG_URL = 'https://xshiroenguyenx.github.io/infra-companion/registry/catalog.json'

class DistError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

function officialSource(): { catalogUrl: string; key: string; name: string } | null {
  try {
    const key = createPublicKey(OFFICIAL_REGISTRY_PUBLIC_KEY_PEM).export({ format: 'jwk' }).x
    const override = process.env.INFRA_CATALOG_URL
    const catalogUrl = override && isAllowedCatalogUrl(override) ? override : OFFICIAL_CATALOG_URL
    return typeof key === 'string' ? { catalogUrl, key, name: 'Infra Companion' } : null
  } catch {
    return null
  }
}

/**
 * Tải qua mạng của Chromium (theo proxy hệ thống), có hết giờ và trần dung lượng đọc dần — không
 * nạp cả file lạ vào bộ nhớ rồi mới thấy quá lớn.
 */
async function download(url: string, maxBytes: number): Promise<Buffer> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    let res: Response
    try {
      res = await net.fetch(url, { signal: ctrl.signal, cache: 'no-store' })
    } catch (e) {
      throw new DistError('network', (e as Error).name === 'AbortError' ? 'hết thời gian chờ' : (e as Error).message)
    }
    if (!res.ok) throw new DistError('http', `HTTP ${res.status}`)
    const declared = Number(res.headers.get('content-length') ?? '0')
    if (declared > maxBytes) throw new DistError('too-large', `${declared} > ${maxBytes}`)
    const reader = res.body?.getReader()
    if (!reader) return Buffer.alloc(0)
    const chunks: Buffer[] = []
    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
      if (total > maxBytes) {
        ctrl.abort()
        throw new DistError('too-large', `> ${maxBytes}`)
      }
      chunks.push(Buffer.from(value))
    }
    return Buffer.concat(chunks)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Gọi API GitHub bằng fetch của Node (không phải net.fetch): tải file đính kèm release cần
 * `redirect: 'manual'` để tự đi theo URL đã ký của GitHub mà KHÔNG mang theo token.
 */
async function githubFetch(path: string, token: string | null, init: { accept?: string; redirect?: 'manual' | 'follow' } = {}): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    return await fetch(path.startsWith('https://') ? path : `${GITHUB_API}${path}`, {
      headers: {
        Accept: init.accept ?? 'application/vnd.github+json',
        'User-Agent': GITHUB_UA,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      redirect: init.redirect ?? 'follow',
      signal: ctrl.signal
    })
  } catch (e) {
    throw new DistError('network', (e as Error).name === 'AbortError' ? 'hết thời gian chờ' : (e as Error).message)
  } finally {
    clearTimeout(timer)
  }
}

async function githubForm(url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': GITHUB_UA },
      body: new URLSearchParams(form).toString(),
      signal: ctrl.signal
    })
    const body = (await res.json().catch(() => ({}))) as unknown
    if (typeof body !== 'object' || body === null) throw new DistError('network', `HTTP ${res.status}`)
    if (!res.ok && !('error' in body)) throw new DistError('rejected', `HTTP ${res.status}`)
    return body as Record<string, unknown>
  } catch (e) {
    if (e instanceof DistError) throw e
    throw new DistError('network', (e as Error).name === 'AbortError' ? 'hết thời gian chờ' : (e as Error).message)
  } finally {
    clearTimeout(timer)
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Kết quả trước khi main gắn Marketplace mới nhất vào (Omit thường làm mất nhánh của union). */
type WithoutMarketplace<T> = T extends unknown ? Omit<T, 'marketplace'> : never

interface StoredKey {
  version: string
  ck: string
}

interface PendingDevice {
  sourceId: string
  clientId: string
  repo: string
  deviceCode: string
  intervalMs: number
  expiresAt: number
  canceled: boolean
}

export interface DistributionDeps {
  pluginsDir: string
  /** Thư mục làm việc ngoài `plugins/` (staging cài đặt, danh mục lưu tạm). */
  workDir: string
  appVersion: string
  getVault: () => VaultService
  /** Plugin trên đĩa (kết quả quét gần nhất). */
  scanned: () => readonly DiscoveredPluginV2[]
  /** Nguồn / quyền đổi → main quét lại, đồng bộ broker, báo renderer. */
  onChanged: () => void
}

export class PluginDistribution {
  private readonly statePath: string
  private readonly catalogDir: string
  private readonly stagingDir: string
  private state: SourcesState
  private readonly catalogs: Record<string, CatalogV1 | null> = {}
  /** id plugin → khoá nội dung đang dùng (chỉ trong bộ nhớ, xoá khi vault khoá). */
  private readonly keyring = new Map<string, { version: string; ck: Buffer }>()
  private readonly packages = new Map<string, { mtimeMs: number; size: number; buf: Buffer; header: PackageHeader }>()
  private machine: string | null = null
  private machineReady: Promise<void>
  private installing = false
  private readonly devices = new Map<string, PendingDevice>()
  /** Lượt làm mới token GitHub đang chạy, theo nguồn (refresh token chỉ dùng được một lần). */
  private readonly tokenRefresh = new Map<string, Promise<string | null>>()
  private timer: NodeJS.Timeout | null = null
  private backgroundRunning = false

  constructor(private readonly deps: DistributionDeps) {
    this.statePath = join(deps.pluginsDir, 'sources-v2.json')
    this.catalogDir = join(deps.workDir, 'plugin-catalogs')
    this.stagingDir = join(deps.workDir, 'plugin-staging')
    for (const dir of [this.catalogDir, this.stagingDir]) {
      try {
        mkdirSync(dir, { recursive: true })
      } catch {
        /* sẽ báo lỗi lúc ghi */
      }
    }
    this.state = (() => {
      try {
        return parseSourcesState(readFileSync(this.statePath, 'utf8'))
      } catch {
        return parseSourcesState(null)
      }
    })()
    const official = officialSource()
    if (official) this.saveState(addSource(this.state, official, Date.now(), true))
    // Danh mục lưu tạm: kiểm lại chữ ký mỗi lần nạp (file trên đĩa ai cũng sửa được)
    for (const src of Object.values(this.state.sources)) {
      try {
        const r = parseCatalog(readFileSync(join(this.catalogDir, `${src.id}.json`), 'utf8'), src.key, 0)
        this.catalogs[src.id] = r.ok ? r.catalog : null
      } catch {
        this.catalogs[src.id] = null
      }
    }
    this.cleanStaging()
    this.machineReady = readRawMachineId().then((raw) => {
      this.machine = raw ? machineCodeFromRaw(raw) : null
      if (!raw) console.error('[plugins-dist] cannot read the machine id: activation codes will not work on this machine')
    })
  }

  // ------------------------------------------------------------------ state & secrets

  private saveState(next: SourcesState): void {
    if (next === this.state) return
    this.state = next
    try {
      writeFileSync(`${this.statePath}.tmp`, serializeSourcesState(next))
      renameSync(`${this.statePath}.tmp`, this.statePath)
    } catch (e) {
      console.error('[plugins-dist] cannot write sources-v2.json', e instanceof Error ? e.message : e)
    }
  }

  private vaultUnlocked(): boolean {
    return this.deps.getVault().state() === 'unlocked'
  }

  /** Mã kích hoạt trong vault (đã kiểm chữ ký). Vault khoá → []. */
  private licenses(): LicenseV1[] {
    if (!this.vaultUnlocked()) return []
    const vault = this.deps.getVault()
    const out: LicenseV1[] = []
    for (const lid of vault.pluginSecretKeys('license')) {
      const r = parseDistCode(vault.pluginSecretGet('license', lid) ?? '')
      if (r.ok && r.kind === 'license' && r.license.lid === lid) out.push(r.license)
    }
    return out
  }

  private githubTokenSet(sourceId: string): GithubTokenSet | null {
    if (!this.vaultUnlocked()) return null
    return parseGithubTokenSet(this.deps.getVault().pluginSecretGet('github', sourceId))
  }

  /**
   * Token dùng được cho lời gọi GitHub tiếp theo; làm mới khi sắp / đã hết hạn (`force` = GitHub vừa
   * trả 401 cho token đang có). null = không còn đăng nhập (đã chuyển về "cần đăng nhập lại").
   * Mất mạng lúc làm mới thì throw DistError('network'): không phải hết đăng nhập.
   */
  private async githubAccess(sourceId: string, force = false): Promise<string | null> {
    const set = this.githubTokenSet(sourceId)
    if (!set) return null
    const action = githubTokenAction(set, Date.now(), force)
    if (action === 'use') return set.access
    if (action === 'expired') {
      this.githubExpired(sourceId)
      return null
    }
    // Refresh token đổi mới sau mỗi lần dùng: hai lượt làm mới song song thì lượt sau cầm token đã
    // chết và bị coi là hết đăng nhập. Mỗi nguồn một lượt, ai đến sau thì chờ chung.
    let pending = this.tokenRefresh.get(sourceId)
    if (!pending) {
      pending = this.githubRefresh(sourceId, set).finally(() => this.tokenRefresh.delete(sourceId))
      this.tokenRefresh.set(sourceId, pending)
    }
    return pending
  }

  private async githubRefresh(sourceId: string, set: GithubTokenSet): Promise<string | null> {
    const gh = this.catalogs[sourceId]?.github
    if (!gh || !set.refresh) return null
    // Device flow: GitHub không đòi client secret khi làm mới
    const r = await githubForm('https://github.com/login/oauth/access_token', {
      client_id: gh.clientId,
      grant_type: 'refresh_token',
      refresh_token: set.refresh
    })
    const next = githubTokenFromResponse(r, Date.now())
    if (!next) {
      // bad_refresh_token: hết hạn (6 tháng), đã dùng, hoặc người dùng thu hồi quyền của app
      console.warn(`[plugins-dist] GitHub token refresh refused (${typeof r.error === 'string' ? r.error : 'no token'})`)
      this.githubExpired(sourceId)
      return null
    }
    if (!this.vaultUnlocked()) return null
    this.deps.getVault().pluginSecretSet('github', sourceId, serializeGithubTokenSet(next))
    return next.access
  }

  /** Token chết hẳn: bỏ token, plugin khoá ở trạng thái "cần đăng nhập lại". Khoá nội dung GIỮ NGUYÊN. */
  private githubExpired(sourceId: string): void {
    if (this.vaultUnlocked()) this.deps.getVault().pluginSecretDelete('github', sourceId)
    this.saveState(setGithubRecord(this.state, sourceId, null))
    this.deps.onChanged()
  }

  private githubSignedInMap(): Record<string, boolean> {
    if (!this.vaultUnlocked()) return {}
    const ids = this.deps.getVault().pluginSecretKeys('github')
    return Object.fromEntries(ids.map((id) => [id, true]))
  }

  private storedKey(pluginId: string): StoredKey | null {
    if (!this.vaultUnlocked()) return null
    try {
      const raw = JSON.parse(this.deps.getVault().pluginSecretGet('ck', pluginId) ?? 'null') as unknown
      if (raw && typeof raw === 'object' && typeof (raw as StoredKey).version === 'string' && typeof (raw as StoredKey).ck === 'string') return raw as StoredKey
    } catch {
      /* bản ghi hỏng = không có khoá */
    }
    return null
  }

  private purgeKey(pluginId: string): void {
    this.keyring.delete(pluginId)
    if (this.vaultUnlocked()) this.deps.getVault().pluginSecretDelete('ck', pluginId)
  }

  /** Vault vừa khoá: khoá nội dung trong bộ nhớ cũng đi theo. */
  onVaultLocked(): void {
    this.keyring.clear()
    this.packages.clear()
  }

  async machineCode(): Promise<string | null> {
    await this.machineReady
    return this.machine
  }

  // ------------------------------------------------------------------ chạy plugin hạn chế

  private accessStatusOf(pluginId: string, version: string): PluginV2OriginDto['status'] {
    const install = this.state.installs[pluginId]
    if (!install) return 'no-key'
    const licenses = install.via === 'license' ? this.licenses() : []
    const stored = install.via === 'public' ? null : this.storedKey(pluginId)
    return installedAccessStatus({
      pluginId,
      install,
      license: licenses.find((l) => l.lid === install.lid) ?? null,
      revoked: this.catalogs[install.sourceId]?.revoked ?? [],
      githubSignedIn: this.githubSignedInMap()[install.sourceId] === true,
      github: this.state.github[install.sourceId] ?? null,
      machine: this.machine ?? '',
      now: Date.now(),
      vaultUnlocked: this.vaultUnlocked(),
      hasKey: stored !== null && stored.version === version
    })
  }

  /** Plugin này được nạp và nhận lời gọi không. Thư mục thường (cài tay / gói công khai) luôn được. */
  isRunnable(d: DiscoveredPluginV2): boolean {
    if (!d.encrypted) return true
    return this.contentKey(d) !== null
  }

  private contentKey(d: DiscoveredPluginV2): Buffer | null {
    const cached = this.keyring.get(d.id)
    if (cached && cached.version === d.manifest.version && this.vaultUnlocked()) return cached.ck
    if (this.accessStatusOf(d.id, d.manifest.version) !== 'ok') return null
    const stored = this.storedKey(d.id)
    const ck = stored ? b64urlDecode(stored.ck) : null
    if (!ck || ck.length !== 32) return null
    this.keyring.set(d.id, { version: d.manifest.version, ck })
    return ck
  }

  private packageOf(d: DiscoveredPluginV2): { buf: Buffer; header: PackageHeader } | null {
    const path = join(d.dir, PACKAGE_FILE_NAME)
    let st: { mtimeMs: number; size: number }
    try {
      st = statSync(path)
    } catch {
      return null
    }
    const cached = this.packages.get(d.id)
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached
    try {
      const buf = readFileSync(path)
      const h = parsePackageHeader(buf)
      if (!h.ok) return null
      const entry = { mtimeMs: st.mtimeMs, size: st.size, buf, header: h.header }
      this.packages.set(d.id, entry)
      return entry
    } catch {
      return null
    }
  }

  /** File trong gói mã hoá. null = không có khoá / không có file / file hỏng. */
  readEncryptedFile(d: DiscoveredPluginV2, rel: string): Buffer | null {
    const ck = this.contentKey(d)
    const pkg = ck ? this.packageOf(d) : null
    return ck && pkg ? decryptPackageFile(pkg.buf, pkg.header, rel, ck) : null
  }

  /**
   * Icon của plugin hạn chế được cài kèm ở dạng thường (không bí mật), để Plugin Center hiện được
   * cả khi chưa mở khoá. Chỉ những đường dẫn icon khai trong manifest.
   */
  isPublicIcon(d: DiscoveredPluginV2, rel: string): boolean {
    const m = d.manifest
    const icons = [m.icon, ...m.contributes.tabs.map((t) => t.icon)].flatMap((i) => (i?.kind === 'file' ? [i.value] : []))
    return icons.includes(rel)
  }

  // ------------------------------------------------------------------ overview

  /** Gắn nguồn + trạng thái quyền vào DTO của Plugin Center. */
  decorate(overview: PluginsV2OverviewDto): PluginsV2OverviewDto {
    const encrypted = new Set(this.deps.scanned().filter((d) => d.encrypted).map((d) => d.id))
    return {
      ...overview,
      plugins: overview.plugins.map((p) => {
        const install = this.state.installs[p.id]
        const src = install ? this.state.sources[install.sourceId] : undefined
        if (!install || !src || install.version !== p.version) {
          if (!encrypted.has(p.id)) return p
          // Gói mã hoá không có bản ghi cài khớp (đã gỡ nguồn, chép tay sang): không có khoá nên
          // main không nạp. Báo ra để trang không tưởng plugin đang chạy.
          return {
            ...p,
            origin: { sourceId: src?.id ?? '', sourceName: src?.name ?? '', restricted: true, via: install?.via ?? 'license', status: 'no-key' as const, update: null }
          }
        }
        return {
          ...p,
          origin: {
            sourceId: src.id,
            sourceName: src.name,
            restricted: install.via !== 'public',
            via: install.via,
            status: this.accessStatusOf(p.id, p.version),
            update: availableUpdate(p.id, install, p.version, this.catalogs)
          }
        }
      })
    }
  }

  async marketplace(): Promise<MarketplaceV2Dto> {
    await this.machineReady
    return {
      machineCode: this.machine,
      vaultUnlocked: this.vaultUnlocked(),
      sources: buildMarketplace({
        state: this.state,
        catalogs: this.catalogs,
        licenses: this.licenses(),
        vaultUnlocked: this.vaultUnlocked(),
        githubSignedIn: this.githubSignedInMap(),
        installed: this.deps.scanned().map((d) => ({ id: d.id, version: d.manifest.version })),
        machine: this.machine ?? '',
        now: Date.now(),
        appVersion: this.deps.appVersion
      })
    }
  }

  // ------------------------------------------------------------------ danh mục

  /** Tải lại danh mục. Trả true nếu có gì đổi ảnh hưởng tới plugin đã cài (thu hồi, quyền). */
  async refresh(sourceIds?: string[]): Promise<void> {
    const ids = sourceIds ?? Object.keys(this.state.sources)
    await Promise.all(ids.map((id) => this.refreshOne(id)))
    this.applyAccessLoss()
    this.deps.onChanged()
  }

  private async refreshOne(sourceId: string): Promise<void> {
    const src = this.state.sources[sourceId]
    if (!src) return
    let text: string
    try {
      text = (await download(src.catalogUrl, CATALOG_MAX_BYTES)).toString('utf8')
    } catch (e) {
      const code = e instanceof DistError ? e.code : 'network'
      // Marketplace chính thức chưa đăng danh mục v2 nào: không phải lỗi, chỉ là chưa có gì
      if (src.builtin && code === 'http' && /404/.test((e as Error).message)) {
        this.catalogs[sourceId] = null
        this.saveState({ ...this.state, sources: { ...this.state.sources, [sourceId]: { ...src, error: null, errorDetail: null, fetchedAt: Date.now() } } })
        return
      }
      const error: MarketplaceV2SourceError = code === 'http' || code === 'too-large' ? code : 'network'
      this.saveState(recordSourceError(this.state, sourceId, error, (e as Error).message))
      return
    }
    const r = parseCatalog(text, src.key, src.lastSequence)
    if (!r.ok) {
      this.saveState(recordSourceError(this.state, sourceId, r.error, r.detail ?? null))
      return
    }
    this.catalogs[sourceId] = r.catalog
    this.saveState(recordCatalog(this.state, sourceId, r.catalog, Date.now()))
    try {
      writeFileSync(join(this.catalogDir, `${sourceId}.json`), text)
    } catch {
      /* không lưu tạm được: lần sau tải lại */
    }
    // Chỉ danh mục CHÍNH THỨC (khoá ghim trong app) được đề xuất nguồn khác; nguồn khác ghi thì bỏ qua
    if (src.builtin) await this.applyFeatured(r.catalog.featured)
  }

  /**
   * Thêm nguồn đề xuất mới (rồi tải danh mục của chúng) và gỡ nguồn đề xuất danh mục chính thức đã
   * rút. Logic quyết định nằm ở `applyFeaturedSources` (core, có test).
   */
  private async applyFeatured(featured: Parameters<typeof applyFeaturedSources>[1]): Promise<void> {
    const before = Object.keys(this.state.sources)
    const { state, added } = applyFeaturedSources(this.state, featured, Date.now())
    if (state === this.state) return
    this.saveState(state)
    for (const id of before) {
      if (state.sources[id]) continue
      delete this.catalogs[id]
      rmSync(join(this.catalogDir, `${id}.json`), { force: true })
      if (this.vaultUnlocked()) this.deps.getVault().pluginSecretDelete('github', id)
    }
    await Promise.all(added.map((id) => this.refreshOne(id)))
  }

  /**
   * Mất quyền dứt khoát (mã bị thu hồi, GitHub trả lời không còn quyền) → xoá khoá nội dung khỏi
   * vault ngay. Hết hạn / máy khác thì chỉ khoá (cấp mã mới rồi cài lại là chạy).
   */
  private applyAccessLoss(): void {
    if (!this.vaultUnlocked()) return
    for (const [pluginId, install] of Object.entries(this.state.installs)) {
      if (install.via === 'public') continue
      const status = this.accessStatusOf(pluginId, install.version)
      if (status === 'revoked' || status === 'github-lost') {
        if (this.storedKey(pluginId)) console.warn(`[plugins-dist] ${pluginId}: access lost (${status}), content key removed`)
        this.purgeKey(pluginId)
      }
    }
  }

  // ------------------------------------------------------------------ mã / nguồn

  async addCode(input: string): Promise<WithoutMarketplace<PluginV2CodeResult>> {
    const parsed = parseDistCode(input)
    if (!parsed.ok) return { ok: false, error: parsed.error }
    if (parsed.kind === 'source') {
      const id = sourceIdOf(parsed.source.key)
      if (this.state.sources[id]?.builtin) return { ok: true, kind: 'source', sourceId: id, holder: null }
      this.saveState(addSource(this.state, parsed.source, Date.now()))
      await this.refreshOne(id)
      this.deps.onChanged()
      return this.catalogs[id] ? { ok: true, kind: 'source', sourceId: id, holder: null } : { ok: false, error: 'catalog' }
    }
    const license = parsed.license
    await this.machineReady
    const status = evaluateLicense(license, { machine: this.machine ?? '', now: Date.now(), revoked: [] })
    if (status === 'machine' || status === 'expired') return { ok: false, error: status }
    if (!this.vaultUnlocked()) return { ok: false, error: 'vault-locked' }
    const id = sourceIdOf(license.source.key)
    this.saveState(addSource(this.state, license.source, Date.now()))
    this.deps.getVault().pluginSecretSet('license', license.lid, license.code)
    await this.refreshOne(id)
    this.applyAccessLoss()
    this.deps.onChanged()
    return this.catalogs[id] ? { ok: true, kind: 'license', sourceId: id, holder: license.holder } : { ok: false, error: 'catalog' }
  }

  removeSource(sourceId: string): boolean {
    const src = this.state.sources[sourceId]
    if (!src || src.builtin) return false
    // Plugin đã cài từ nguồn này vẫn ở trên đĩa; plugin hạn chế mất khoá nên khoá lại
    for (const [pluginId, install] of Object.entries(this.state.installs)) {
      if (install.sourceId !== sourceId) continue
      if (install.via !== 'public') this.purgeKey(pluginId)
      this.saveState(removeInstall(this.state, pluginId))
    }
    if (this.vaultUnlocked()) {
      const vault = this.deps.getVault()
      vault.pluginSecretDelete('github', sourceId)
      for (const l of this.licenses()) if (l.source.key === src.key) vault.pluginSecretDelete('license', l.lid)
    }
    delete this.catalogs[sourceId]
    rmSync(join(this.catalogDir, `${sourceId}.json`), { force: true })
    this.saveState(removeSource(this.state, sourceId))
    this.deps.onChanged()
    return true
  }

  removeLicense(lid: string): boolean {
    if (!this.vaultUnlocked()) return false
    this.deps.getVault().pluginSecretDelete('license', lid)
    for (const [pluginId, install] of Object.entries(this.state.installs)) {
      if (install.via === 'license' && install.lid === lid) this.purgeKey(pluginId)
    }
    this.deps.onChanged()
    return true
  }

  onPluginRemoved(pluginId: string): void {
    this.purgeKey(pluginId)
    this.packages.delete(pluginId)
    this.saveState(removeInstall(this.state, pluginId))
  }

  // ------------------------------------------------------------------ mua / xin mã

  /**
   * URL trang mua / xin mã của plugin (hoặc của nguồn khi `pluginId` = null), dựng từ danh mục đã
   * kiểm chữ ký đang giữ trong bộ nhớ. Renderer không bao giờ đưa URL vào đây.
   */
  async contactPreview(sourceId: string, pluginId: string | null): Promise<PluginV2ContactPreview> {
    await this.machineReady
    const r = resolveContact(this.catalogs[sourceId] ?? null, pluginId, this.machine)
    if (!r.ok) return r
    return { ok: true, url: r.url, scheme: r.scheme, kind: r.kind, label: r.label, price: r.price, machineCode: this.machine }
  }

  /**
   * Chép mã máy vào clipboard (ở main, đọc lại để chắc đã vào) rồi mở trang bằng trình duyệt / ứng
   * dụng email của hệ thống. Dựng lại URL ngay lúc bấm: danh mục có thể vừa đổi sau lúc xem trước.
   */
  async openContact(sourceId: string, pluginId: string | null): Promise<PluginV2ContactOpenResult> {
    const r = await this.contactPreview(sourceId, pluginId)
    if (!r.ok) return { ok: false, error: r.error, detail: null }
    let copied = false
    if (this.machine) {
      clipboard.writeText(this.machine)
      copied = clipboard.readText() === this.machine
    }
    try {
      await shell.openExternal(r.url)
    } catch (e) {
      console.warn(`[plugins-dist] cannot open the ${r.scheme} contact page`, e instanceof Error ? e.message.slice(0, 200) : e)
      return { ok: false, error: 'open-failed', detail: e instanceof Error ? e.message.slice(0, 200) : null }
    }
    return { ok: true, url: r.url, copied }
  }

  // ------------------------------------------------------------------ cài đặt

  async install(sourceId: string, pluginId: string): Promise<{ ok: true; updated: boolean } | { ok: false; error: PluginV2InstallError; detail: string | null }> {
    if (this.installing) return { ok: false, error: 'busy', detail: null }
    this.installing = true
    try {
      return await this.installInner(sourceId, pluginId)
    } catch (e) {
      const code = e instanceof DistError ? e.code : 'io'
      const error: PluginV2InstallError = code === 'network' || code === 'http' || code === 'too-large' ? 'download' : code === 'integrity' ? 'integrity' : code === 'locked' ? 'locked' : 'io'
      console.error(`[plugins-dist] install ${pluginId} failed (${code})`, e instanceof Error ? e.message : e)
      return { ok: false, error, detail: e instanceof Error ? e.message.slice(0, 200) : null }
    } finally {
      this.installing = false
    }
  }

  private async installInner(sourceId: string, pluginId: string): Promise<{ ok: true; updated: boolean } | { ok: false; error: PluginV2InstallError; detail: string | null }> {
    await this.machineReady
    const catalog = this.catalogs[sourceId]
    const entry = catalog?.plugins.find((p) => p.id === pluginId)
    if (!catalog || !entry) return { ok: false, error: 'not-found', detail: null }
    if (!isCompatibleWithApp(entry, this.deps.appVersion)) return { ok: false, error: 'incompatible', detail: entry.minAppVersion }
    const onDisk = this.deps.scanned().find((d) => d.id === pluginId)
    const previous = this.state.installs[pluginId]
    const dirExists = existsSync(join(this.deps.pluginsDir, pluginId))
    if ((onDisk || dirExists) && previous?.sourceId !== sourceId) return { ok: false, error: 'conflict', detail: null }

    const route = chooseInstallRoute(entry, catalog, {
      licenses: this.licenses(),
      vaultUnlocked: this.vaultUnlocked(),
      githubSignedIn: this.githubSignedInMap()[sourceId] === true,
      github: this.state.github[sourceId] ?? null,
      machine: this.machine ?? '',
      now: Date.now()
    })
    if (route.via === null) return { ok: false, error: route.reason === 'vault-locked' ? 'vault-locked' : 'locked', detail: route.reason }
    if (route.via !== 'public' && !this.vaultUnlocked()) return { ok: false, error: 'vault-locked', detail: null }

    const ck = route.via === 'github' ? await this.githubContentKey(sourceId, entry) : contentKeyFromCatalog(entry, route.via === 'license' ? route.license : null)
    if (!ck) throw new DistError('locked', 'không mở được khoá nội dung')

    const buf = await download(entry.package.url, entry.package.size)
    if (buf.length !== entry.package.size || sha256Hex(buf) !== entry.package.sha256) throw new DistError('integrity', 'gói tải về khác danh mục (sha256)')
    const h = parsePackageHeader(buf)
    if (!h.ok) throw new DistError('integrity', h.error)
    const header = h.header
    if (header.id !== entry.id || header.version !== entry.version) throw new DistError('integrity', 'id / version trong gói khác danh mục')
    let manifestRaw: unknown
    try {
      manifestRaw = JSON.parse(header.manifest)
    } catch {
      throw new DistError('integrity', 'manifest trong gói hỏng')
    }
    const mv = validateManifestV2(manifestRaw, entry.id)
    if (!mv.ok) throw new DistError('integrity', `manifest: ${mv.errors[0] ?? ''}`)
    // Người dùng quyết định cài dựa trên quyền hiện trong danh mục → gói phải đúng đúng chừng đó
    const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x))
    if (!same(mv.manifest.permissions, entry.permissions)) throw new DistError('integrity', 'quyền trong gói khác danh mục')
    const verified = verifyPackage(buf, header, ck)
    if (!verified.ok) throw new DistError('integrity', verified.error)

    // Dựng thư mục mới ngoài plugins/ rồi đổi chỗ — quét plugin không bao giờ thấy thư mục dở dang
    const stage = join(this.stagingDir, `${pluginId}-${randomBytes(4).toString('hex')}`)
    mkdirSync(stage, { recursive: true })
    try {
      writeFileSync(join(stage, 'manifest.json'), header.manifest)
      if (route.via === 'public') {
        const files = extractPackage(buf, header, ck)
        if (!files) throw new DistError('integrity', 'không giải mã được gói')
        for (const f of files) this.writeInto(stage, f.path, f.data)
      } else {
        writeFileSync(join(stage, PACKAGE_FILE_NAME), buf)
        const m = mv.manifest
        const icons = [m.icon, ...m.contributes.tabs.map((t) => t.icon)].flatMap((i) => (i?.kind === 'file' ? [i.value] : []))
        for (const rel of new Set(icons)) {
          const data = decryptPackageFile(buf, header, rel, ck)
          if (data) this.writeInto(stage, rel, data)
        }
      }
      this.swapInto(stage, pluginId)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }

    this.packages.delete(pluginId)
    this.keyring.delete(pluginId)
    if (route.via !== 'public') {
      const stored: StoredKey = { version: entry.version, ck: b64urlEncode(ck) }
      this.deps.getVault().pluginSecretSet('ck', pluginId, JSON.stringify(stored))
    } else this.purgeKey(pluginId)
    this.saveState(
      recordInstall(this.state, pluginId, {
        sourceId,
        version: entry.version,
        via: route.via,
        lid: route.via === 'license' ? route.license.lid : null,
        installedAt: Date.now()
      })
    )
    this.deps.onChanged()
    return { ok: true, updated: previous !== undefined }
  }

  private writeInto(root: string, rel: string, data: Buffer): void {
    const full = resolve(root, ...rel.split('/'))
    if (!full.startsWith(resolve(root) + sep)) throw new DistError('integrity', `đường dẫn lạ ${rel}`)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, data)
  }

  /** Đổi thư mục mới vào chỗ; hỏng giữa chừng thì trả bản cũ về. */
  private swapInto(stage: string, pluginId: string): void {
    const target = join(this.deps.pluginsDir, pluginId)
    const old = join(this.stagingDir, `${pluginId}-old-${randomBytes(4).toString('hex')}`)
    const hadOld = existsSync(target)
    if (hadOld) renameSync(target, old)
    try {
      renameSync(stage, target)
    } catch (e) {
      if (hadOld) renameSync(old, target)
      throw new DistError('io', (e as Error).message)
    }
    if (hadOld) rmSync(old, { recursive: true, force: true })
  }

  private cleanStaging(): void {
    try {
      rmSync(this.stagingDir, { recursive: true, force: true })
      mkdirSync(this.stagingDir, { recursive: true })
    } catch {
      /* không dọn được thư mục tạm: không ảnh hưởng plugin */
    }
  }

  // ------------------------------------------------------------------ GitHub

  private async githubContentKey(sourceId: string, entry: CatalogPluginEntry): Promise<Buffer | null> {
    const gh = this.catalogs[sourceId]?.github
    if (!gh) return null
    let token = await this.githubAccess(sourceId)
    if (!token) throw new DistError('locked', 'cần đăng nhập GitHub lại')
    const relPath = `/repos/${gh.repo}/releases/tags/${encodeURIComponent(gh.keysTag)}`
    let rel = await githubFetch(relPath, token)
    if (rel.status === 401) {
      // Token bị thu hồi / hết hạn sớm hơn ghi nhận: làm mới một lần rồi thử lại
      token = await this.githubAccess(sourceId, true)
      if (!token) throw new DistError('locked', 'cần đăng nhập GitHub lại')
      rel = await githubFetch(relPath, token)
    }
    if (rel.status === 401 || rel.status === 403) throw new DistError('locked', `GitHub ${rel.status}`)
    if (rel.status === 404) {
      // 404 có hai nghĩa: mất quyền đọc repo, hoặc người phát hành chưa tạo release chứa khoá
      if (!(await this.githubCheck(sourceId))) throw new DistError('locked', 'tài khoản GitHub không còn quyền đọc repo')
      throw new DistError('locked', `chưa có release "${gh.keysTag}" chứa khoá`)
    }
    if (!rel.ok) throw new DistError('network', `GitHub ${rel.status}`)
    const body = (await rel.json()) as { assets?: Array<{ id: number; name: string }> }
    const asset = body.assets?.find((a) => a.name === contentKeyAssetName(entry.id, entry.version))
    if (!asset) throw new DistError('locked', `thiếu ${contentKeyAssetName(entry.id, entry.version)} trong release "${gh.keysTag}"`)
    const first = await githubFetch(`/repos/${gh.repo}/releases/assets/${asset.id}`, token, { accept: 'application/octet-stream', redirect: 'manual' })
    let res = first
    if (first.status >= 300 && first.status < 400) {
      const location = first.headers.get('location')
      if (!location || !location.startsWith('https://')) throw new DistError('network', 'GitHub redirect lạ')
      res = await githubFetch(location, null, { accept: 'application/octet-stream' })
    }
    if (!res.ok) throw new DistError('network', `GitHub asset ${res.status}`)
    const ck = b64urlDecode((await res.text()).trim())
    return ck && ck.length === 32 ? ck : null
  }

  async githubStart(sourceId: string): Promise<PluginV2GithubStart> {
    const gh = this.catalogs[sourceId]?.github
    if (!gh) return { ok: false, error: 'no-github', detail: null }
    if (!this.vaultUnlocked()) return { ok: false, error: 'vault-locked', detail: null }
    try {
      const r = await githubForm('https://github.com/login/device/code', { client_id: gh.clientId })
      const deviceCode = typeof r.device_code === 'string' ? r.device_code : null
      const userCode = typeof r.user_code === 'string' ? r.user_code : null
      if (!deviceCode || !userCode) return { ok: false, error: 'rejected', detail: typeof r.error_description === 'string' ? r.error_description : typeof r.error === 'string' ? r.error : null }
      const expiresAt = Date.now() + (typeof r.expires_in === 'number' ? r.expires_in : 900) * 1000
      const old = this.devices.get(sourceId)
      if (old) old.canceled = true
      this.devices.set(sourceId, {
        sourceId,
        clientId: gh.clientId,
        repo: gh.repo,
        deviceCode,
        intervalMs: Math.max(5, typeof r.interval === 'number' ? r.interval : 5) * 1000,
        expiresAt,
        canceled: false
      })
      // Chỉ mở trang device của GitHub, không bao giờ URL lấy từ phản hồi
      return { ok: true, userCode, verificationUri: GITHUB_DEVICE_URL, expiresAt }
    } catch (e) {
      return { ok: false, error: e instanceof DistError && e.code === 'rejected' ? 'rejected' : 'network', detail: (e as Error).message }
    }
  }

  async githubWait(sourceId: string): Promise<WithoutMarketplace<PluginV2GithubResult>> {
    const pending = this.devices.get(sourceId)
    if (!pending) return { ok: false, error: 'canceled', detail: null }
    try {
      for (;;) {
        await sleep(pending.intervalMs)
        if (pending.canceled) return { ok: false, error: 'canceled', detail: null }
        if (Date.now() > pending.expiresAt) return { ok: false, error: 'expired', detail: null }
        let r: Record<string, unknown>
        try {
          r = await githubForm('https://github.com/login/oauth/access_token', {
            client_id: pending.clientId,
            device_code: pending.deviceCode,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
          })
        } catch {
          continue // mạng chập chờn trong lúc chờ: thử lại ở nhịp sau
        }
        if (r.error === 'authorization_pending') continue
        if (r.error === 'slow_down') {
          pending.intervalMs += 5000
          continue
        }
        if (r.error === 'expired_token') return { ok: false, error: 'expired', detail: null }
        if (r.error === 'access_denied') return { ok: false, error: 'denied', detail: null }
        const token = githubTokenFromResponse(r, Date.now())
        if (!token) return { ok: false, error: 'network', detail: typeof r.error === 'string' ? r.error : null }
        if (pending.canceled) return { ok: false, error: 'canceled', detail: null }
        return await this.githubAccept(sourceId, pending.repo, token)
      }
    } finally {
      if (this.devices.get(sourceId) === pending) this.devices.delete(sourceId)
    }
  }

  /** Token vừa có: chỉ giữ nếu GitHub xác nhận đọc được repo riêng (người được thêm vào repo). */
  private async githubAccept(sourceId: string, repo: string, token: GithubTokenSet): Promise<WithoutMarketplace<PluginV2GithubResult>> {
    const res = await githubFetch(`/repos/${repo}`, token.access)
    if (res.status === 404 || res.status === 403 || res.status === 401) return { ok: false, error: 'no-access', detail: repo }
    if (!res.ok) return { ok: false, error: 'network', detail: `GitHub ${res.status}` }
    let login: string | null = null
    try {
      const me = await githubFetch('/user', token.access)
      if (me.ok) {
        const body = (await me.json()) as { login?: unknown }
        login = typeof body.login === 'string' ? body.login.slice(0, 39) : null
      }
    } catch {
      /* không có tên đăng nhập cũng không sao */
    }
    if (!this.vaultUnlocked()) return { ok: false, error: 'vault-locked', detail: null }
    this.deps.getVault().pluginSecretSet('github', sourceId, serializeGithubTokenSet(token))
    const now = Date.now()
    this.saveState(setGithubRecord(this.state, sourceId, { login, lastOkAt: now, lastCheckAt: now, lost: false }))
    this.deps.onChanged()
    return { ok: true, login }
  }

  githubCancel(sourceId: string): void {
    const pending = this.devices.get(sourceId)
    if (pending) pending.canceled = true
  }

  /**
   * Đăng xuất: plugin cài qua GitHub khoá lại (`github-signed-out`) cho tới khi đăng nhập lại. Khoá
   * nội dung giữ trong vault — không có token thì app không giải nó; xoá chỉ khi GitHub trả lời rõ
   * là mất quyền (`githubCheck`).
   */
  githubSignOut(sourceId: string): void {
    this.githubExpired(sourceId)
  }

  /** Kiểm lại quyền GitHub. true = còn quyền; mất mạng thì giữ nguyên trạng thái cũ. */
  private async githubCheck(sourceId: string): Promise<boolean> {
    const gh = this.catalogs[sourceId]?.github
    const record: GithubRecord | null = this.state.github[sourceId] ?? null
    if (!gh || !record || !this.githubTokenSet(sourceId)) return false
    const now = Date.now()
    const keep = (): boolean => {
      // Không kết luận được (mất mạng, GitHub lỗi, bị giới hạn tần suất): giữ trạng thái cũ
      this.saveState(setGithubRecord(this.state, sourceId, { ...record, lastCheckAt: now }))
      return !record.lost
    }
    const path = `/repos/${gh.repo}`
    let res: Response
    try {
      let token = await this.githubAccess(sourceId)
      if (!token) return false // token chết hẳn: đã chuyển về "cần đăng nhập lại"
      res = await githubFetch(path, token)
      if (res.status === 401) {
        token = await this.githubAccess(sourceId, true)
        if (!token) return false
        res = await githubFetch(path, token)
        if (res.status === 401) {
          // Token mới cũng bị từ chối: phải đăng nhập lại. KHÔNG phải mất quyền vào repo.
          this.githubExpired(sourceId)
          return false
        }
      }
    } catch {
      return keep()
    }
    if (res.ok) {
      this.saveState(setGithubRecord(this.state, sourceId, { ...record, lastOkAt: now, lastCheckAt: now, lost: false }))
      return true
    }
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') return keep()
    if (res.status === 403 || res.status === 404) {
      // Token còn hiệu lực mà không đọc được repo: bị gỡ khỏi repo (hoặc repo không còn)
      this.saveState(setGithubRecord(this.state, sourceId, { ...record, lastCheckAt: now, lost: true }))
      return false
    }
    return keep()
  }

  // ------------------------------------------------------------------ nền

  /**
   * Định kỳ: tải lại danh mục của nguồn có plugin đã cài (thu hồi, bản mới) và kiểm lại quyền
   * GitHub. Không chạy khi chưa có gì cài từ nguồn — không gọi mạng vô cớ.
   */
  startBackground(): void {
    const run = (): void => {
      void this.backgroundCheck()
    }
    setTimeout(run, BACKGROUND_FIRST_MS).unref()
    this.timer = setInterval(run, BACKGROUND_EVERY_MS)
    this.timer.unref()
  }

  async backgroundCheck(): Promise<void> {
    if (this.backgroundRunning) return
    this.backgroundRunning = true
    try {
      const used = [...new Set(Object.values(this.state.installs).map((i) => i.sourceId))]
      if (used.length === 0) return
      await Promise.all(used.map((id) => this.refreshOne(id)))
      if (this.vaultUnlocked()) {
        const now = Date.now()
        for (const id of used) {
          const record = this.state.github[id]
          if (record && (record.lastCheckAt === null || now - record.lastCheckAt > GITHUB_RECHECK_MS)) await this.githubCheck(id)
        }
      }
      this.applyAccessLoss()
      this.deps.onChanged()
    } catch (e) {
      console.error('[plugins-dist] background check failed', e instanceof Error ? e.message : e)
    } finally {
      this.backgroundRunning = false
    }
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer)
    for (const d of this.devices.values()) d.canceled = true
  }
}
