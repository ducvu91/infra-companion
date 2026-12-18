import { createHash } from 'node:crypto'
import { isPackageFile, normalizeAssetPath, SCRIPT_EXTENSIONS } from './assets'
import { b64urlDecode, GCM_IV_BYTES, GCM_TAG_BYTES, gcmOpen } from './distCodec'
import { PACKAGE_MAX_BYTES } from './catalog'

/**
 * Gói plugin mã hoá `.ipkg` (docs/PLUGIN-V2.md, mục "Phân phối"):
 *
 *   "INFRAPKG" (8) · 0x01 (định dạng) · độ dài header u32 BE (4) · header JSON · thân
 *
 * Header để trần: id, version, nội dung `manifest.json` (app cần đọc để liệt kê, kể cả khi chưa mở
 * khoá) và danh sách file. Mỗi file mã hoá riêng bằng AES-256-GCM với khoá nội dung (CK) của bản đó,
 * IV riêng, nên phục vụ một file không phải giải mã cả gói. AAD gắn id + version + sha256 của
 * manifest + đường dẫn: đổi manifest (thêm quyền), đổi tên hay tráo file giữa các bản đều làm giải mã
 * thất bại.
 *
 * Plugin hạn chế nằm trên đĩa đúng ở dạng này (cùng `manifest.json` và icon để trần): chép thư mục
 * plugin sang máy khác không chạy được nếu không có khoá trong vault của máy đó.
 */

export const PACKAGE_FILE_NAME = 'package.ipkg'
export const PACKAGE_MAGIC = 'INFRAPKG'
export const PACKAGE_FORMAT = 1
const PREFIX_BYTES = PACKAGE_MAGIC.length + 1 + 4
export const PACKAGE_HEADER_MAX_BYTES = 2 * 1024 * 1024
const MANIFEST_MAX_BYTES = 256 * 1024
const MAX_FILES = 512
const FILE_MAX_BYTES = 32 * 1024 * 1024

const PLUGIN_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?$/
const SHA256_RE = /^[0-9a-f]{64}$/

export interface PackageFileEntry {
  path: string
  size: number
  sha256: string
  /** Vị trí trong thân (tính từ đầu thân). */
  offset: number
  /** = size + 16 (thẻ GCM). */
  length: number
  iv: Buffer
}

export interface PackageHeader {
  id: string
  version: string
  /** Nội dung `manifest.json` nguyên văn. */
  manifest: string
  manifestSha256: string
  files: PackageFileEntry[]
  /** Vị trí bắt đầu thân trong buffer. */
  bodyOffset: number
}

export type PackageHeaderResult = { ok: true; header: PackageHeader } | { ok: false; error: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isUint = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

/** Đọc header từ buffer chứa cả gói (hoặc ít nhất phần đầu tới hết header). Không throw. */
export function parsePackageHeader(buf: Buffer): PackageHeaderResult {
  if (buf.length < PREFIX_BYTES || buf.subarray(0, PACKAGE_MAGIC.length).toString('latin1') !== PACKAGE_MAGIC) {
    return { ok: false, error: 'không phải gói plugin' }
  }
  if (buf[PACKAGE_MAGIC.length] !== PACKAGE_FORMAT) return { ok: false, error: 'định dạng gói mới hơn app này' }
  const headerLength = buf.readUInt32BE(PACKAGE_MAGIC.length + 1)
  if (headerLength === 0 || headerLength > PACKAGE_HEADER_MAX_BYTES || PREFIX_BYTES + headerLength > buf.length) {
    return { ok: false, error: 'header hỏng' }
  }
  let raw: unknown
  try {
    raw = JSON.parse(buf.subarray(PREFIX_BYTES, PREFIX_BYTES + headerLength).toString('utf8'))
  } catch {
    return { ok: false, error: 'header không phải JSON' }
  }
  if (!isObj(raw)) return { ok: false, error: 'header hỏng' }
  const { id, version, manifest, files } = raw
  if (typeof id !== 'string' || id.length > 64 || !PLUGIN_ID_RE.test(id)) return { ok: false, error: 'id sai' }
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) return { ok: false, error: 'version sai' }
  if (typeof manifest !== 'string' || Buffer.byteLength(manifest, 'utf8') > MANIFEST_MAX_BYTES) return { ok: false, error: 'manifest sai' }
  if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) return { ok: false, error: 'danh sách file sai' }

  const bodyOffset = PREFIX_BYTES + headerLength
  const bodyLength = buf.length - bodyOffset
  const seen = new Set<string>()
  const entries: PackageFileEntry[] = []
  for (const f of files) {
    if (!isObj(f)) return { ok: false, error: 'file sai' }
    const path = normalizeAssetPath(f.path)
    if (!path || path !== f.path || path === 'manifest.json' || !isPackageFile(path)) return { ok: false, error: `đường dẫn không cho phép: ${String(f.path).slice(0, 80)}` }
    if (seen.has(path)) return { ok: false, error: `file trùng: ${path}` }
    seen.add(path)
    const iv = b64urlDecode(f.iv)
    if (!isUint(f.size) || f.size > FILE_MAX_BYTES || !isUint(f.offset) || f.length !== f.size + GCM_TAG_BYTES) return { ok: false, error: `kích thước sai: ${path}` }
    if (typeof f.sha256 !== 'string' || !SHA256_RE.test(f.sha256) || !iv || iv.length !== GCM_IV_BYTES) return { ok: false, error: `thiếu dấu file: ${path}` }
    // Chỉ kiểm phạm vi khi buffer có đủ thân (đọc riêng header thì bỏ qua)
    if (buf.length > bodyOffset && f.offset + f.length > bodyLength) return { ok: false, error: `file vượt khỏi gói: ${path}` }
    entries.push({ path, size: f.size, sha256: f.sha256, offset: f.offset, length: f.length, iv })
  }
  return {
    ok: true,
    header: { id, version, manifest, manifestSha256: createHash('sha256').update(manifest, 'utf8').digest('hex'), files: entries, bodyOffset }
  }
}

export function packageFileAad(header: Pick<PackageHeader, 'id' | 'version' | 'manifestSha256'>, path: string): string {
  return `infra-pkg-v1\n${header.id}\n${header.version}\n${header.manifestSha256}\n${path}`
}

/** Giải mã một file. Sai khoá / file bị sửa / sha256 lệch → null. */
export function decryptPackageFile(buf: Buffer, header: PackageHeader, path: string, contentKey: Uint8Array): Buffer | null {
  const entry = header.files.find((f) => f.path === path)
  if (!entry) return null
  const start = header.bodyOffset + entry.offset
  if (start + entry.length > buf.length) return null
  const plain = gcmOpen(contentKey, entry.iv, buf.subarray(start, start + entry.length), packageFileAad(header, path))
  if (!plain || plain.length !== entry.size) return null
  return createHash('sha256').update(plain).digest('hex') === entry.sha256 ? plain : null
}

const isScript = (path: string): boolean => (SCRIPT_EXTENSIONS as readonly string[]).some((ext) => path.toLowerCase().endsWith(ext))

/**
 * Kiểm cả gói lúc cài: mọi file giải mã được bằng khoá này và đúng sha256. Script phải là UTF-8
 * chuẩn: dấu script trong lần đồng ý tính trên chuỗi đã giải mã, byte lỗi sẽ cho dấu khác header.
 */
export function verifyPackage(buf: Buffer, header: PackageHeader, contentKey: Uint8Array): { ok: true } | { ok: false; error: string } {
  if (buf.length > PACKAGE_MAX_BYTES) return { ok: false, error: 'gói quá lớn' }
  for (const f of header.files) {
    const plain = decryptPackageFile(buf, header, f.path, contentKey)
    if (!plain) return { ok: false, error: `không giải mã được ${f.path}` }
    if (isScript(f.path) && !Buffer.from(plain.toString('utf8'), 'utf8').equals(plain)) return { ok: false, error: `script không phải UTF-8: ${f.path}` }
  }
  return { ok: true }
}

/** Giải mã cả gói thành danh sách file (gói công khai được cài ở dạng thư mục thường). */
export function extractPackage(buf: Buffer, header: PackageHeader, contentKey: Uint8Array): Array<{ path: string; data: Buffer }> | null {
  const out: Array<{ path: string; data: Buffer }> = []
  for (const f of header.files) {
    const data = decryptPackageFile(buf, header, f.path, contentKey)
    if (!data) return null
    out.push({ path: f.path, data })
  }
  return out
}
