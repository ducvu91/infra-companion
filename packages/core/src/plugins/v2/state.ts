import { PLUGIN_PERMISSIONS, type PluginPermission } from './manifest'
import { grantHost, type PluginConsent } from './permissions'

/**
 * Trạng thái plugin v2 lưu ở main (`plugins/state-v2.json`): bật/tắt, đánh dấu sao, bản đồng ý,
 * ngày cài/cập nhật, và nhật ký "Hoạt động gần đây" của Plugin Center. Hàm thuần, không đổi đối
 * số (trả state mới) → test được. Không chứa bí mật: id host là UUID, không có địa chỉ hay key.
 *
 * File có thể hỏng (sửa tay, mất điện giữa lúc ghi): `parsePluginsState` bỏ phần sai, giữ phần
 * đúng, không bao giờ throw. Đọc sai thì tệ nhất là plugin về trạng thái tắt + chưa đồng ý — tức
 * an toàn, người dùng bật lại là xong.
 */

export type PluginActivityKind = 'installed' | 'updated' | 'enabled' | 'disabled' | 'consented' | 'removed'

export interface PluginActivity {
  ts: number
  pluginId: string
  /** Tên lúc xảy ra — plugin đã gỡ vẫn hiện được tên. */
  name: string
  kind: PluginActivityKind
  version: string
}

export interface PluginEntryState {
  enabled: boolean
  favorite: boolean
  installedAt: number
  updatedAt: number
  /** Version thấy lần quét trước — khác version hiện tại tức là vừa cập nhật. */
  version: string
  consent: PluginConsent | null
}

export interface PluginsV2State {
  version: 1
  plugins: Record<string, PluginEntryState>
  activity: PluginActivity[]
}

export const PLUGIN_ACTIVITY_MAX = 100
const KINDS: readonly PluginActivityKind[] = ['installed', 'updated', 'enabled', 'disabled', 'consented', 'removed']
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const HOST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const SHA_RE = /^[0-9a-f]{64}$/

export function emptyPluginsState(): PluginsV2State {
  return { version: 1, plugins: {}, activity: [] }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '')

function parseConsent(raw: unknown): PluginConsent | null {
  if (!isObject(raw)) return null
  if (!Array.isArray(raw.permissions) || !isObject(raw.scripts) || !Array.isArray(raw.hosts)) return null
  const permissions = raw.permissions.filter((p): p is PluginPermission => (PLUGIN_PERMISSIONS as readonly unknown[]).includes(p))
  const scripts: Record<string, string> = {}
  for (const [id, digest] of Object.entries(raw.scripts)) {
    if (ID_RE.test(id) && typeof digest === 'string' && SHA_RE.test(digest)) scripts[id] = digest
  }
  const hosts = [...new Set(raw.hosts.filter((h): h is string => typeof h === 'string' && HOST_ID_RE.test(h)))]
  // Bản đồng ý từ trước khi app có theme plugin không có trường này: để trống, không phải lỗi
  const themes: Record<string, string> = {}
  if (isObject(raw.themes)) {
    for (const [id, digest] of Object.entries(raw.themes)) {
      if (ID_RE.test(id) && id.length <= 40 && typeof digest === 'string' && SHA_RE.test(digest)) themes[id] = digest
    }
  }
  return {
    version: str(raw.version, 64),
    permissions: [...new Set(permissions)],
    scripts,
    hosts,
    ...(Object.keys(themes).length > 0 ? { themes } : {})
  }
}

/** Đọc file trạng thái. null/rỗng/hỏng → trạng thái trống. */
export function parsePluginsState(text: string | null): PluginsV2State {
  if (!text) return emptyPluginsState()
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return emptyPluginsState()
  }
  if (!isObject(raw) || raw.version !== 1) return emptyPluginsState()
  const plugins: Record<string, PluginEntryState> = {}
  if (isObject(raw.plugins)) {
    for (const [id, e] of Object.entries(raw.plugins)) {
      if (!ID_RE.test(id) || id.length > 64 || !isObject(e)) continue
      plugins[id] = {
        enabled: e.enabled === true,
        favorite: e.favorite === true,
        installedAt: num(e.installedAt),
        updatedAt: num(e.updatedAt),
        version: str(e.version, 64),
        consent: parseConsent(e.consent)
      }
    }
  }
  const activity: PluginActivity[] = []
  if (Array.isArray(raw.activity)) {
    for (const a of raw.activity) {
      if (!isObject(a) || typeof a.pluginId !== 'string' || !ID_RE.test(a.pluginId)) continue
      if (!(KINDS as readonly unknown[]).includes(a.kind)) continue
      activity.push({ ts: num(a.ts), pluginId: a.pluginId, name: str(a.name, 100), kind: a.kind as PluginActivityKind, version: str(a.version, 64) })
    }
  }
  return { version: 1, plugins, activity: activity.slice(0, PLUGIN_ACTIVITY_MAX) }
}

export function serializePluginsState(state: PluginsV2State): string {
  return JSON.stringify(state, null, 2)
}

function withActivity(state: PluginsV2State, entry: PluginActivity): PluginActivity[] {
  return [entry, ...state.activity].slice(0, PLUGIN_ACTIVITY_MAX)
}

/**
 * Đồng bộ với kết quả quét đĩa: plugin mới → ghi "đã cài" (mặc định TẮT, chưa đồng ý); version
 * khác lần trước → "đã cập nhật"; thư mục đã mất → bỏ khỏi trạng thái (cài lại thì phải đồng ý lại)
 * và ghi "đã gỡ". Không có gì đổi thì trả lại đúng object cũ (người gọi khỏi ghi file).
 */
export function syncDiscovered(
  state: PluginsV2State,
  discovered: readonly { id: string; name: string; version: string }[],
  now: number
): PluginsV2State {
  let changed = false
  const plugins: Record<string, PluginEntryState> = { ...state.plugins }
  let activity = state.activity
  const push = (a: PluginActivity): void => {
    activity = [a, ...activity].slice(0, PLUGIN_ACTIVITY_MAX)
    changed = true
  }
  const seen = new Set<string>()
  for (const d of discovered) {
    seen.add(d.id)
    const prev = plugins[d.id]
    if (!prev) {
      plugins[d.id] = { enabled: false, favorite: false, installedAt: now, updatedAt: now, version: d.version, consent: null }
      push({ ts: now, pluginId: d.id, name: d.name, kind: 'installed', version: d.version })
    } else if (prev.version !== d.version) {
      plugins[d.id] = { ...prev, version: d.version, updatedAt: now }
      push({ ts: now, pluginId: d.id, name: d.name, kind: 'updated', version: d.version })
    }
  }
  for (const id of Object.keys(plugins)) {
    if (seen.has(id)) continue
    const prev = plugins[id]!
    delete plugins[id]
    const lastName = state.activity.find((a) => a.pluginId === id)?.name ?? id
    push({ ts: now, pluginId: id, name: lastName, kind: 'removed', version: prev.version })
  }
  return changed ? { version: 1, plugins, activity } : state
}

function update(
  state: PluginsV2State,
  id: string,
  patch: (e: PluginEntryState) => PluginEntryState,
  activity?: Omit<PluginActivity, 'pluginId' | 'version'>
): PluginsV2State {
  const prev = state.plugins[id]
  if (!prev) return state
  const next = patch(prev)
  return {
    version: 1,
    plugins: { ...state.plugins, [id]: next },
    activity: activity ? withActivity(state, { ...activity, pluginId: id, version: next.version }) : state.activity
  }
}

export function setPluginEnabled(state: PluginsV2State, id: string, enabled: boolean, name: string, now: number): PluginsV2State {
  if (state.plugins[id]?.enabled === enabled) return state
  return update(state, id, (e) => ({ ...e, enabled }), { ts: now, name, kind: enabled ? 'enabled' : 'disabled' })
}

export function setPluginFavorite(state: PluginsV2State, id: string, favorite: boolean): PluginsV2State {
  if (state.plugins[id]?.favorite === favorite) return state
  return update(state, id, (e) => ({ ...e, favorite }))
}

/** Người dùng bấm "Cho phép" (lúc cài, lúc bật, hoặc duyệt lại sau cập nhật). */
export function setPluginConsent(state: PluginsV2State, id: string, consent: PluginConsent, name: string, now: number): PluginsV2State {
  return update(state, id, (e) => ({ ...e, consent }), { ts: now, name, kind: 'consented' })
}

/** Người dùng chọn một host cho plugin trong hộp chọn host. Không ghi nhật ký (việc nhỏ, hay lặp). */
export function grantPluginHost(state: PluginsV2State, id: string, hostId: string): PluginsV2State {
  const prev = state.plugins[id]
  if (!prev?.consent || prev.consent.hosts.includes(hostId)) return state
  return update(state, id, (e) => ({ ...e, consent: grantHost(e.consent!, hostId) }))
}

/** Số plugin cài trong khoảng `since` → `now` (thẻ "Tổng plugin · +1 tuần này"). */
export function pluginsInstalledSince(state: PluginsV2State, since: number): number {
  return Object.values(state.plugins).filter((e) => e.installedAt >= since).length
}
