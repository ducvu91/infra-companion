import { semverGt } from '../registry'
import { ICON_EXTENSIONS, SCRIPT_EXTENSIONS, normalizeAssetPath } from './assets'

/**
 * Manifest của plugin v2 (gói web chạy trong iframe sandbox). Thuần, không throw: trả danh sách
 * lỗi để trang Plugins hiển thị. Xem docs/PLUGIN-V2.md.
 *
 * Khác v1 ở chỗ quan trọng: quyền lạ là LỖI (fail closed). Plugin khai một quyền mà app này không
 * biết tức là nó cần thứ app chưa có; nạp nó lên với ít quyền hơn sẽ thành "xanh nhưng không chạy".
 */

/** Danh mục trên Plugin Center (chip lọc): Giám sát, Công cụ, Tiện ích, Hệ thống, Khác. */
export type PluginCategory = 'monitoring' | 'tools' | 'utilities' | 'system' | 'other'
export type PluginPermission = 'hosts.exec' | 'ai' | 'terminal.read' | 'terminal.insert'
export type ScriptInterpreter = 'sh' | 'awk'
export type PluginLang = 'vi' | 'en' | 'ja'
export type LocalizedTitles = Partial<Record<PluginLang, string>>

export const PLUGIN_CATEGORIES: readonly PluginCategory[] = ['monitoring', 'tools', 'utilities', 'system', 'other']
export const PLUGIN_TAGS_MAX = 5
export const PLUGIN_TAG_MAX_LENGTH = 24
export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = ['hosts.exec', 'ai', 'terminal.read', 'terminal.insert']
const LANGS: readonly PluginLang[] = ['vi', 'en', 'ja']

export interface PluginIcon {
  kind: 'file' | 'emoji'
  value: string
}

export interface PluginTabV2 {
  id: string
  title: string
  titles: LocalizedTitles
  entry: string
  icon: PluginIcon | null
}

export interface PluginCommandV2 {
  id: string
  title: string
  titles: LocalizedTitles
}

export interface PluginScriptV2 {
  id: string
  file: string
  interpreter: ScriptInterpreter
  description: string
}

export interface PluginManifestV2 {
  apiVersion: 2
  id: string
  name: string
  version: string
  description: string | null
  author: string | null
  category: PluginCategory
  /** Nhãn tự do hiện trên thẻ plugin (vd "Log", "Terminal"), tối đa 5. */
  tags: string[]
  icon: PluginIcon | null
  /** Phiên bản app tối thiểu (từ `engines.infra`), null = không đòi. */
  minAppVersion: string | null
  permissions: PluginPermission[]
  background: string | null
  contributes: {
    tabs: PluginTabV2[]
    commands: PluginCommandV2[]
    scripts: PluginScriptV2[]
  }
}

export type ManifestV2Result = { ok: true; manifest: PluginManifestV2 } | { ok: false; errors: string[] }

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SHORT_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?$/
const ENGINE_RE = /^(?:>=\s*)?(\d+\.\d+\.\d+)$/
const COMMAND_SUFFIX_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*$/
/** Emoji / ký hiệu ngắn: không khoảng trắng, không ký tự điều khiển, không ký tự đường dẫn/HTML. */
const EMOJI_RE = /^[^\s\u0000-\u001f\u007f<>"'`/\\]{1,16}$/

const MAX_TABS = 8
const MAX_COMMANDS = 32
const MAX_SCRIPTS = 32
const TITLE_MAX = 60

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t !== '' && t.length <= max ? t : null
}

function parseIcon(raw: unknown, where: string, errors: string[]): PluginIcon | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw === 'string' && /\.[a-z0-9]+$/i.test(raw.trim())) {
    const file = normalizeAssetPath(raw, ICON_EXTENSIONS)
    if (file) return { kind: 'file', value: file }
    errors.push(`${where} phải là file .svg/.png/.webp trong gói, hoặc một emoji`)
    return null
  }
  if (typeof raw === 'string' && EMOJI_RE.test(raw.trim())) return { kind: 'emoji', value: raw.trim() }
  errors.push(`${where} phải là file .svg/.png/.webp trong gói, hoặc một emoji`)
  return null
}

/** Nhãn tự do: chuỗi ngắn, không ký tự điều khiển hay HTML, bỏ trùng không phân biệt hoa thường. */
export function parsePluginTags(raw: unknown, where: string, errors: string[]): string[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > PLUGIN_TAGS_MAX) {
    errors.push(`${where} phải là mảng tối đa ${PLUGIN_TAGS_MAX} nhãn`)
    return []
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const [i, tag] of raw.entries()) {
    const t = typeof tag === 'string' ? tag.trim() : ''
    if (t === '' || t.length > PLUGIN_TAG_MAX_LENGTH || /[\u0000-\u001f\u007f<>]/.test(t)) {
      errors.push(`${where}[${i}] phải là chuỗi 1–${PLUGIN_TAG_MAX_LENGTH} ký tự, không có < >`)
      continue
    }
    const key = t.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(t)
    }
  }
  return out
}

function parseTitles(raw: unknown, where: string, errors: string[]): LocalizedTitles {
  if (raw === undefined) return {}
  if (!isObject(raw)) {
    errors.push(`${where} phải là object { vi, en, ja }`)
    return {}
  }
  const out: LocalizedTitles = {}
  for (const [lang, value] of Object.entries(raw)) {
    if (!(LANGS as readonly string[]).includes(lang)) {
      errors.push(`${where}: ngôn ngữ "${lang}" không hỗ trợ (chỉ vi, en, ja)`)
      continue
    }
    const t = text(value, TITLE_MAX)
    if (!t) errors.push(`${where}.${lang} phải là chuỗi không rỗng, tối đa ${TITLE_MAX} ký tự`)
    else out[lang as PluginLang] = t
  }
  return out
}

/** `apiVersion` của một manifest thô: 1 (không khai), 2, hoặc null (giá trị lạ). */
export function manifestApiVersion(raw: unknown): 1 | 2 | null {
  if (!isObject(raw) || raw.apiVersion === undefined) return 1
  return raw.apiVersion === 2 ? 2 : null
}

/** Validate + chuẩn hoá manifest v2. `dirName` = tên thư mục chứa plugin, `id` phải trùng. */
export function validateManifestV2(raw: unknown, dirName: string): ManifestV2Result {
  if (!isObject(raw)) return { ok: false, errors: ['manifest.json phải là một object JSON'] }
  const errors: string[] = []

  if (raw.apiVersion !== 2) errors.push('apiVersion phải là 2')

  const id = raw.id
  if (typeof id !== 'string' || !ID_RE.test(id) || id.length > 64) {
    errors.push('id phải là kebab-case (a-z, 0-9, "-"), tối đa 64 ký tự')
  } else if (id !== dirName) {
    errors.push(`id ("${id}") phải trùng tên thư mục ("${dirName}")`)
  }

  const name = text(raw.name, 100)
  if (!name) errors.push('name phải là chuỗi không rỗng, tối đa 100 ký tự')

  const version = raw.version
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) errors.push('version phải đúng semver (vd "1.0.0")')

  let description: string | null = null
  if (raw.description !== undefined) {
    description = text(raw.description, 1000)
    if (description === null) errors.push('description phải là chuỗi, tối đa 1000 ký tự')
  }

  let author: string | null = null
  if (raw.author !== undefined) {
    author = text(raw.author, 100)
    if (author === null) errors.push('author phải là chuỗi, tối đa 100 ký tự')
  }

  let category: PluginCategory = 'other'
  if (raw.category !== undefined) {
    if ((PLUGIN_CATEGORIES as readonly unknown[]).includes(raw.category)) category = raw.category as PluginCategory
    else errors.push(`category phải là một trong: ${PLUGIN_CATEGORIES.join(', ')}`)
  }

  const icon = parseIcon(raw.icon, 'icon', errors)
  const tags = parsePluginTags(raw.tags, 'tags', errors)

  let minAppVersion: string | null = null
  if (raw.engines !== undefined) {
    if (!isObject(raw.engines)) {
      errors.push('engines phải là object')
    } else if (raw.engines.infra !== undefined) {
      const m = typeof raw.engines.infra === 'string' ? ENGINE_RE.exec(raw.engines.infra.trim()) : null
      if (m) minAppVersion = m[1]!
      else errors.push('engines.infra phải dạng ">=X.Y.Z" hoặc "X.Y.Z"')
    }
  }

  const permissions: PluginPermission[] = []
  if (raw.permissions !== undefined) {
    if (!Array.isArray(raw.permissions)) {
      errors.push('permissions phải là mảng')
    } else {
      for (const p of raw.permissions) {
        if (!(PLUGIN_PERMISSIONS as readonly unknown[]).includes(p)) {
          errors.push(`quyền "${String(p)}" không hỗ trợ ở phiên bản app này`)
        } else if (!permissions.includes(p as PluginPermission)) {
          permissions.push(p as PluginPermission)
        }
      }
    }
  }

  let background: string | null = null
  if (raw.background !== undefined) {
    background = normalizeAssetPath(raw.background, ['.html'])
    if (!background) errors.push('background phải là file .html trong gói')
  }

  const tabs: PluginTabV2[] = []
  const commands: PluginCommandV2[] = []
  const scripts: PluginScriptV2[] = []
  const contributes = raw.contributes
  if (contributes !== undefined && !isObject(contributes)) {
    errors.push('contributes phải là object')
  } else if (contributes) {
    parseTabs(contributes.tabs, tabs, errors)
    parseCommands(contributes.commands, typeof id === 'string' ? id : '', commands, errors)
    parseScripts(contributes.scripts, scripts, errors)
  }

  if (tabs.length === 0 && !background) errors.push('plugin cần ít nhất một tab (contributes.tabs) hoặc trang nền (background)')
  if (commands.length > 0 && tabs.length === 0 && !background) errors.push('lệnh cần tab hoặc trang nền để nhận')
  if (scripts.length > 0 && !permissions.includes('hosts.exec')) errors.push('contributes.scripts cần quyền "hosts.exec"')

  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    manifest: {
      apiVersion: 2,
      id: id as string,
      name: name!,
      version: version as string,
      description,
      author,
      category,
      tags,
      icon,
      minAppVersion,
      permissions,
      background,
      contributes: { tabs, commands, scripts }
    }
  }
}

function parseTabs(raw: unknown, out: PluginTabV2[], errors: string[]): void {
  if (raw === undefined) return
  if (!Array.isArray(raw) || raw.length > MAX_TABS) {
    errors.push(`contributes.tabs phải là mảng tối đa ${MAX_TABS} tab`)
    return
  }
  const seen = new Set<string>()
  raw.forEach((t, i) => {
    const where = `contributes.tabs[${i}]`
    if (!isObject(t)) {
      errors.push(`${where} phải là object`)
      return
    }
    const before = errors.length
    const tid = t.id
    if (typeof tid !== 'string' || !SHORT_ID_RE.test(tid) || tid.length > 32) errors.push(`${where}.id phải là kebab-case, tối đa 32 ký tự`)
    else if (seen.has(tid)) errors.push(`${where}.id trùng: "${tid}"`)
    const title = text(t.title, TITLE_MAX)
    if (!title) errors.push(`${where}.title phải là chuỗi không rỗng, tối đa ${TITLE_MAX} ký tự`)
    const titles = parseTitles(t.titles, `${where}.titles`, errors)
    const entry = normalizeAssetPath(t.entry, ['.html'])
    if (!entry) errors.push(`${where}.entry phải là file .html trong gói`)
    const icon = parseIcon(t.icon, `${where}.icon`, errors)
    if (errors.length === before) {
      seen.add(tid as string)
      out.push({ id: tid as string, title: title!, titles, entry: entry!, icon })
    }
  })
}

function parseCommands(raw: unknown, pluginId: string, out: PluginCommandV2[], errors: string[]): void {
  if (raw === undefined) return
  if (!Array.isArray(raw) || raw.length > MAX_COMMANDS) {
    errors.push(`contributes.commands phải là mảng tối đa ${MAX_COMMANDS} lệnh`)
    return
  }
  const seen = new Set<string>()
  raw.forEach((c, i) => {
    const where = `contributes.commands[${i}]`
    if (!isObject(c)) {
      errors.push(`${where} phải là object`)
      return
    }
    const before = errors.length
    const cid = c.id
    const prefix = `${pluginId}.`
    // Lệnh mang tiền tố id plugin → hai plugin không bao giờ tranh nhau một id trong palette
    if (typeof cid !== 'string' || cid.length > 96 || !cid.startsWith(prefix) || !COMMAND_SUFFIX_RE.test(cid.slice(prefix.length))) {
      errors.push(`${where}.id phải dạng "${pluginId || '<id>'}.ten-lenh"`)
    } else if (seen.has(cid)) {
      errors.push(`${where}.id trùng: "${cid}"`)
    }
    const title = text(c.title, TITLE_MAX)
    if (!title) errors.push(`${where}.title phải là chuỗi không rỗng, tối đa ${TITLE_MAX} ký tự`)
    const titles = parseTitles(c.titles, `${where}.titles`, errors)
    if (errors.length === before) {
      seen.add(cid as string)
      out.push({ id: cid as string, title: title!, titles })
    }
  })
}

function parseScripts(raw: unknown, out: PluginScriptV2[], errors: string[]): void {
  if (raw === undefined) return
  if (!Array.isArray(raw) || raw.length > MAX_SCRIPTS) {
    errors.push(`contributes.scripts phải là mảng tối đa ${MAX_SCRIPTS} script`)
    return
  }
  const seen = new Set<string>()
  raw.forEach((s, i) => {
    const where = `contributes.scripts[${i}]`
    if (!isObject(s)) {
      errors.push(`${where} phải là object`)
      return
    }
    const before = errors.length
    const sid = s.id
    if (typeof sid !== 'string' || !SHORT_ID_RE.test(sid) || sid.length > 32) errors.push(`${where}.id phải là kebab-case, tối đa 32 ký tự`)
    else if (seen.has(sid)) errors.push(`${where}.id trùng: "${sid}"`)
    const interpreter = s.interpreter
    if (interpreter !== 'sh' && interpreter !== 'awk') errors.push(`${where}.interpreter phải là "sh" hoặc "awk"`)
    const file = normalizeAssetPath(s.file, SCRIPT_EXTENSIONS)
    if (!file) errors.push(`${where}.file phải là file .sh/.awk trong gói`)
    const description = text(s.description, 200)
    if (!description) errors.push(`${where}.description phải là chuỗi không rỗng, tối đa 200 ký tự (hiện cho người dùng lúc cài)`)
    if (errors.length === before) {
      seen.add(sid as string)
      out.push({ id: sid as string, file: file!, interpreter: interpreter as ScriptInterpreter, description: description! })
    }
  })
}

/** Parse chuỗi JSON rồi validate. Không throw. */
export function parseManifestV2(textJson: string, dirName: string): ManifestV2Result {
  let raw: unknown
  try {
    raw = JSON.parse(textJson)
  } catch (e) {
    return { ok: false, errors: [`manifest.json không phải JSON hợp lệ: ${(e as Error).message}`] }
  }
  return validateManifestV2(raw, dirName)
}

/** App phiên bản `appVersion` có chạy được plugin này không. */
export function isCompatibleWithApp(manifest: Pick<PluginManifestV2, 'minAppVersion'>, appVersion: string): boolean {
  if (!manifest.minAppVersion) return true
  return !semverGt(manifest.minAppVersion, appVersion)
}

/** Tiêu đề theo ngôn ngữ đang dùng, rơi về `title` gốc. */
export function localizedTitle(item: { title: string; titles: LocalizedTitles }, lang: PluginLang): string {
  return item.titles[lang] ?? item.title
}
