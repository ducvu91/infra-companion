/**
 * Marketplace chính thức (Plugin v2): đóng gói các plugin mẫu dạng CÔNG KHAI rồi ký danh mục.
 *
 *   node scripts/build-official-catalog.mjs            # chỉ đóng gói plugin đổi version
 *   node scripts/build-official-catalog.mjs --force    # đóng gói lại tất cả
 *
 * Ra:  docs/landing/registry/catalog.json
 *      docs/landing/registry/packages/<id>-<version>.ipkg
 * Flow Pages deploy khi push main có thay đổi trong docs/landing/ → app đọc ở OFFICIAL_CATALOG_URL
 * (apps/desktop/src/main/plugins/distribution.ts). Danh mục + gói PHẢI vào cùng một commit:
 * sha256 của gói nằm trong danh mục đã ký.
 *
 * KÝ: cùng khoá với registry v1 (~/.infra-companion/registry-signing-key.pem, đổi đường dẫn bằng
 * env INFRA_SIGNING_KEY). Script dừng nếu khoá không khớp khoá công khai app đang tin
 * (OFFICIAL_REGISTRY_PUBLIC_KEY_PEM trong packages/core/src/plugins/signing.ts).
 *
 * Không có gì bí mật ngoài khoá ký: plugin công khai mang khoá nội dung (`ck`) ngay trong danh mục.
 * Vì vậy "trạng thái" của nguồn này chính là catalog.json đã commit: lần sau script đọc lại nó
 * (kiểm chữ ký trước), giữ nguyên gói của plugin không đổi version để khỏi sinh diff vô ích.
 *
 * Đóng gói + ký dùng chính công cụ phát hành của SDK (packages/plugin-sdk/publish/infra-publish.mjs),
 * nên định dạng luôn giống hệt nguồn của mọi người phát hành khác.
 */
import { createHash, createPrivateKey, createPublicKey, randomBytes, verify } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const examplesDir = join(root, 'packages', 'plugin-sdk', 'examples')
const registryDir = join(root, 'docs', 'landing', 'registry')
const packagesDir = join(registryDir, 'packages')
const catalogPath = join(registryDir, 'catalog.json')

/** Plugin mẫu được đưa lên Marketplace chính thức (thư mục trong packages/plugin-sdk/examples). */
const PLUGINS = ['hello-world', 'output-highlighter', 'access-log-analyzer']
// Nguồn của người phát hành khác mà Marketplace chính thức đề xuất: app tự thêm chúng nên người mới mở
// Market đã thấy plugin của các nguồn đó (khoá, kèm nút Mua / Xin mã). Chỉ tên + URL danh mục + khoá
// CÔNG KHAI; danh mục của nguồn đó vẫn phải ký đúng khoá này thì app mới nhận.
const FEATURED = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'official-featured.json'), 'utf8'))
const SOURCE_NAME = 'Infra Companion'
const CATALOG_PREFIX = 'infra-plugin-catalog-v1\n'

const die = (msg) => {
  console.error(`✗ ${msg}`)
  process.exit(1)
}
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

// URL danh mục lấy từ chính code app → hai bên không thể lệch nhau.
const distSrc = readFileSync(join(root, 'apps', 'desktop', 'src', 'main', 'plugins', 'distribution.ts'), 'utf8')
const catalogUrl = /const OFFICIAL_CATALOG_URL = '([^']+)'/.exec(distSrc)?.[1]
if (!catalogUrl || !catalogUrl.endsWith('/catalog.json')) die('Không đọc được OFFICIAL_CATALOG_URL trong distribution.ts')
const packageBase = `${catalogUrl.slice(0, -'catalog.json'.length)}packages/`

// Khoá ký + đối chiếu với khoá công khai app đang tin (không in khoá ra đâu cả).
const keyPath = process.env.INFRA_SIGNING_KEY || join(homedir(), '.infra-companion', 'registry-signing-key.pem')
if (!existsSync(keyPath)) die(`Thiếu khoá ký registry: ${keyPath}`)
const privateKey = createPrivateKey(readFileSync(keyPath, 'utf8'))
if (privateKey.asymmetricKeyType !== 'ed25519') die('Khoá ký phải là ed25519')
const publicKey = createPublicKey(privateKey)
const keyX = publicKey.export({ format: 'jwk' }).x
const signingSrc = readFileSync(join(root, 'packages', 'core', 'src', 'plugins', 'signing.ts'), 'utf8')
const appPem = /-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/.exec(signingSrc)?.[0]
if (!appPem) die('Không tìm thấy OFFICIAL_REGISTRY_PUBLIC_KEY_PEM trong signing.ts')
if (createPublicKey(appPem).export({ format: 'jwk' }).x !== keyX) die(`Khoá ở ${keyPath} KHÔNG khớp khoá công khai app đang tin — danh mục ký bằng nó sẽ bị app từ chối.`)

const tool = await import(pathToFileURL(join(root, 'packages', 'plugin-sdk', 'publish', 'infra-publish.mjs')).href)

// Danh mục cũ = trạng thái của nguồn. Chữ ký sai thì dừng: ai đó đã sửa tay.
let previous = null
if (existsSync(catalogPath)) {
  const env = JSON.parse(readFileSync(catalogPath, 'utf8'))
  const ok =
    env.format === 'infra-plugin-catalog' &&
    typeof env.payload === 'string' &&
    verify(null, Buffer.from(CATALOG_PREFIX + env.payload, 'utf8'), publicKey, Buffer.from(String(env.signature), 'base64url'))
  if (!ok) die(`${catalogPath} có chữ ký không hợp lệ — không dựa vào nó được. Xoá file đó rồi chạy lại với --force.`)
  previous = JSON.parse(env.payload)
}

const force = process.argv.includes('--force')
const keysDir = mkdtempSync(join(tmpdir(), 'infra-official-'))
try {
  mkdirSync(join(keysDir, 'content-keys'), { recursive: true })
  const state = {
    version: 1,
    name: SOURCE_NAME,
    key: keyX,
    catalogUrl,
    packageUrl: `${packageBase}{file}`,
    distRepo: null,
    github: null,
    sequence: previous?.sequence ?? 0,
    featured: FEATURED,
    plugins: {},
    licenses: []
  }
  for (const p of previous?.plugins ?? []) {
    if (!PLUGINS.includes(p.id) || typeof p.ck !== 'string') continue
    const file = p.package.url.slice(p.package.url.lastIndexOf('/') + 1)
    writeFileSync(join(keysDir, 'content-keys', `${p.id}-${p.version}.ck`), `${p.ck}\n`)
    const { ck: _ck, id: _id, package: pkg, ...rest } = p
    state.plugins[p.id] = { ...rest, package: { ...pkg, file } }
  }
  writeFileSync(join(keysDir, 'publisher.json'), `${JSON.stringify(state, null, 2)}\n`)
  // `master` chỉ dùng cho giấy phép của plugin hạn chế — nguồn này không có, nên khoá ngẫu nhiên vứt đi.
  const pub = { keysDir, statePath: join(keysDir, 'publisher.json'), state, privateKey, master: randomBytes(32) }

  mkdirSync(packagesDir, { recursive: true })
  let changed =
    previous === null ||
    (previous.plugins ?? []).some((p) => !PLUGINS.includes(p.id)) ||
    JSON.stringify(previous.featured ?? []) !== JSON.stringify(FEATURED)
  for (const id of PLUGINS) {
    const dir = join(examplesDir, id)
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
    if (manifest.id !== id) die(`${dir}/manifest.json có id "${manifest.id}", khác tên thư mục`)
    const old = state.plugins[id]
    const oldFile = old ? join(packagesDir, old.package.file) : null
    const intact = old && existsSync(oldFile) && sha256(readFileSync(oldFile)) === old.package.sha256
    if (!force && intact && old.version === manifest.version) {
      console.log(`= ${id} ${old.version} (giữ nguyên)`)
      continue
    }
    const r = tool.packPlugin(pub, dir, { access: 'public', out: packagesDir, force: true })
    console.log(`+ ${id} ${r.version} (${(r.size / 1024).toFixed(1)} KiB)`)
    changed = true
  }

  if (!changed) {
    console.log('Không có gì đổi — giữ nguyên catalog.json.')
  } else {
    tool.buildCatalog(pub, { out: registryDir })
    console.log(`✓ ${catalogPath} (sequence ${state.sequence})`)
  }

  // Dọn gói không còn trong danh mục (version cũ, plugin đã bỏ)
  const keep = new Set(Object.values(state.plugins).map((p) => p.package.file))
  for (const f of readdirSync(packagesDir)) {
    if (f.endsWith('.ipkg') && !keep.has(f)) {
      rmSync(join(packagesDir, f))
      console.log(`- ${f}`)
    }
  }
} finally {
  rmSync(keysDir, { recursive: true, force: true })
}
console.log('Commit cả docs/landing/registry/catalog.json và docs/landing/registry/packages/ trong CÙNG một commit.')
