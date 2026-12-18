/**
 * Plugin v2 — dữ liệu đi giữa main và renderer (renderer không được import `@infra/core`). Thiết kế:
 * docs/PLUGIN-V2.md. Không có bí mật ở đây: host chỉ là id, không địa chỉ hay credential; script chỉ
 * hiện nội dung lúc người dùng duyệt.
 */

export type PluginV2Category = 'monitoring' | 'tools' | 'utilities' | 'system' | 'other'
export const PLUGIN_V2_CATEGORIES: readonly PluginV2Category[] = ['monitoring', 'tools', 'utilities', 'system', 'other']

export type PluginV2Permission = 'hosts.exec' | 'ai' | 'terminal.read' | 'terminal.insert'
export type PluginV2Lang = 'vi' | 'en' | 'ja'

export interface PluginV2IconDto {
  kind: 'file' | 'emoji'
  /** `file`: đường dẫn trong gói (renderer ghép `infra-plugin://<id>/<value>`); `emoji`: ký tự. */
  value: string
}

export interface PluginV2TabDto {
  id: string
  title: string
  titles: Partial<Record<PluginV2Lang, string>>
  /** Trang HTML trong gói, vd `index.html`. */
  entry: string
  icon: PluginV2IconDto | null
}

export interface PluginV2CommandDto {
  id: string
  title: string
  titles: Partial<Record<PluginV2Lang, string>>
}

/** `ok` đã đồng ý và còn hiệu lực; `never` chưa từng; `changed` bản cập nhật thêm quyền/đổi script. */
export type PluginV2ConsentState = 'ok' | 'never' | 'changed'

export interface PluginV2ConsentChangesDto {
  addedPermissions: PluginV2Permission[]
  changedScripts: string[]
  addedScripts: string[]
}

export interface PluginV2Dto {
  id: string
  name: string
  version: string
  description: string | null
  author: string | null
  category: PluginV2Category
  tags: string[]
  icon: PluginV2IconDto | null
  permissions: PluginV2Permission[]
  tabs: PluginV2TabDto[]
  commands: PluginV2CommandDto[]
  hasBackground: boolean
  /** Trang nền trong gói (iframe ẩn sống suốt lúc plugin bật), vd `background.html`. */
  background: string | null
  scriptCount: number
  enabled: boolean
  favorite: boolean
  installedAt: number
  updatedAt: number
  /** Lần sửa manifest.json trên đĩa (ms). */
  modifiedAt: number
  consent: PluginV2ConsentState
  /** Chỉ có khi `consent === 'changed'`. */
  consentChanges: PluginV2ConsentChangesDto | null
  /** Số host người dùng đã chọn cho plugin. */
  grantedHosts: number
  /** false = app này cũ hơn `minAppVersion` → không chạy. */
  compatible: boolean
  minAppVersion: string | null
}

export interface PluginV2InvalidDto {
  id: string
  errors: string[]
}

export type PluginV2ActivityKind = 'installed' | 'updated' | 'enabled' | 'disabled' | 'consented' | 'removed'

export interface PluginV2ActivityDto {
  ts: number
  pluginId: string
  name: string
  kind: PluginV2ActivityKind
  version: string
}

export interface PluginsV2OverviewDto {
  plugins: PluginV2Dto[]
  invalid: PluginV2InvalidDto[]
  /** Mới nhất trước. */
  activity: PluginV2ActivityDto[]
  /** Số plugin cài trong 7 ngày qua (thẻ "Tổng plugin · +N tuần này"). */
  installedLastWeek: number
}

export interface PluginV2ConsentScriptDto {
  id: string
  file: string
  interpreter: 'sh' | 'awk'
  description: string
  /** Nội dung script — người dùng đọc được trước khi cho phép. */
  source: string
  /** So với lần đồng ý trước: script mới / đổi nội dung. */
  added: boolean
  changed: boolean
}

/** Hộp "Cho phép plugin…" lúc bật lần đầu hoặc sau bản cập nhật đổi quyền/script. */
export interface PluginV2ConsentRequestDto {
  pluginId: string
  name: string
  version: string
  author: string | null
  /** Chưa từng đồng ý: hộp là "cho phép lần đầu", không phải "duyệt lại bản cập nhật". */
  firstTime: boolean
  permissions: PluginV2Permission[]
  /** Quyền chưa có trong lần đồng ý trước (lần đầu thì là tất cả). */
  newPermissions: PluginV2Permission[]
  scripts: PluginV2ConsentScriptDto[]
  /**
   * Dấu của đúng thứ đang hiện cho người dùng (version + quyền + digest script). Gửi lại khi bấm
   * "Cho phép": main so với gói trên đĩa lúc đó, khác (gói vừa đổi) thì không cấp.
   */
  token: string
}

export type PluginV2ActionError = 'not-found' | 'stale' | 'incompatible' | 'needs-consent' | 'io'

export type PluginV2ActionResult = { ok: true; overview: PluginsV2OverviewDto } | { ok: false; error: PluginV2ActionError; overview: PluginsV2OverviewDto }

/** main → renderer: một sự kiện cho iframe của plugin (`exec.data`, `exec.exit`, `terminal.data`…). */
export interface PluginV2EventEnvelope {
  pluginId: string
  event: { v: 2; kind: 'event'; name: string; data: unknown }
}

/** Kết quả một lời gọi — renderer chuyển nguyên cho iframe. */
export type PluginV2ResultMessage =
  | { v: 2; kind: 'result'; id: string | null; ok: true; value: unknown }
  | { v: 2; kind: 'result'; id: string | null; ok: false; error: { code: string; message: string } }

/** Hỏi người dùng chọn host cho plugin — trả lời qua `prompts.answer(requestId, hostId | null)`. */
export interface PluginV2PickHostQuestion {
  requestId: string
  pluginId: string
  pluginName: string
  title: string | null
  suggestedHostId: string | null
}

export interface PluginV2NotifyDto {
  pluginId: string
  pluginName: string
  message: string
  kind: 'info' | 'success' | 'warning' | 'error'
}

/** Plugin mở khung chat AI với một bản tóm tắt làm ngữ cảnh (vd "hỏi tiếp về kết quả này"). */
export interface PluginV2OpenChatDto {
  pluginId: string
  pluginName: string
  title: string
  brief: string
  question: string | null
  hostIds: string[]
}

/**
 * Kiểm iframe plugin thật sự chạy ở tiến trình riêng (out-of-process iframe) và không thấy API của
 * app hay Node (`leak`). Không đạt thì rào cách ly đã hỏng → renderer gỡ iframe và báo lỗi.
 */
export type PluginV2FrameCheck = { ok: true } | { ok: false; reason: 'not-found' | 'same-process' | 'leak' | 'timeout' }
