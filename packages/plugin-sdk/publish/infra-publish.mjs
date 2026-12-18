/**
 * infra-publish — publish Infra Companion plugins from your own source (plugin API v2).
 *
 * One file, Node 20+, no dependencies. Copy it next to your plugins (like infra-plugin.js).
 * Run it with `node`. It has no `#!` line on purpose: on a Windows checkout with CRLF line endings,
 * test runners that import this file cannot strip that line and fail with a syntax error.
 *
 *   node infra-publish.mjs init --name "Your name" --dist-repo you/plugins-dist [--github-repo you/plugins --github-client-id Iv23...]
 *   node infra-publish.mjs pack <built-plugin-dir> [--access restricted|public]
 *   node infra-publish.mjs license issue --name "Holder" --machine XXXX-XXXX-XXXX-XXXX [--plugins id1,id2] [--days 365]
 *   node infra-publish.mjs license revoke <license-id>
 *   node infra-publish.mjs license list
 *   node infra-publish.mjs catalog          re-sign catalog.json (after editing publisher.json by hand)
 *   node infra-publish.mjs link             print the source link (IPS1.…) people paste into the app
 *   node infra-publish.mjs backup --dir <folder>   back the publisher folder up to <folder> after every change
 *   node infra-publish.mjs backup           take a backup now
 *   node infra-publish.mjs backup --off     stop the automatic backups
 *
 * Secrets live OUTSIDE your repo, in the publisher folder (default ~/.infra-publisher, or
 * --keys-dir / INFRA_PUBLISHER_DIR): signing-key.pem, master.key, content-keys/. Back that folder up:
 * losing signing-key.pem means every user must add your source again; losing master.key means every
 * activation code must be issued again.
 *
 * With a backup folder set ("backup --dir", or INFRA_PUBLISHER_BACKUP which wins over it), every
 * command that changes the publisher folder copies it to <folder>/infra-publisher-<UTC time>/ and keeps
 * the newest 20 of those copies. The folder must be outside the publisher folder and outside every git
 * repository (a USB drive, a synced folder). To restore, copy the NEWEST copy back.
 *
 * Formats are documented in docs/PLUGIN-V2.md ("Phân phối") and read by packages/core/src/plugins/v2/
 * (catalog.ts, license.ts, container.ts). Core tests run this file and check the app reads its output.
 */
import { createCipheriv, createHash, createHmac, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

export const PACKAGE_MAGIC = 'INFRAPKG'
const PACKAGE_FORMAT = 1
const CATALOG_SIGNING_PREFIX = 'infra-plugin-catalog-v1\n'
const LICENSE_SIGNING_PREFIX = 'infra-license-v1\n'
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
/** Same list as the app (packages/core/src/plugins/v2/assets.ts): anything else is refused at install. */
const PACKAGE_EXTENSIONS = ['.html', '.js', '.css', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff2', '.txt', '.md', '.sh', '.awk']
const SCRIPT_EXTENSIONS = ['.sh', '.awk']
const SEGMENT_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?$/
const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/

class PublishError extends Error {}
const fail = (message) => {
  throw new PublishError(message)
}

// ---------------------------------------------------------------- encoding helpers

const b64url = (buf) => Buffer.from(buf).toString('base64url')
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

function crockford32(buf) {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of buf) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
    value &= (1 << bits) - 1
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31]
  return out
}

/** Same normalisation as the app: case, spaces and dashes ignored, O→0, I/L→1. */
export function normalizeMachineCode(text) {
  const n = String(text).toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return /^[0-9A-Z]{16}$/.test(n) ? n : null
}

function seal(key, plain, aad) {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  c.setAAD(Buffer.from(aad, 'utf8'))
  const ct = Buffer.concat([c.update(plain), c.final()])
  return { iv, sealed: Buffer.concat([ct, c.getAuthTag()]) }
}

// ---------------------------------------------------------------- publisher folder

export function defaultKeysDir() {
  return process.env.INFRA_PUBLISHER_DIR || join(homedir(), '.infra-publisher')
}

function writeSecret(path, text) {
  writeFileSync(path, text, { mode: 0o600 })
}

function writeAtomic(path, text) {
  writeFileSync(`${path}.tmp`, text)
  renameSync(`${path}.tmp`, path)
}

export function loadPublisher(keysDir) {
  const statePath = join(keysDir, 'publisher.json')
  if (!existsSync(statePath)) fail(`No publisher folder at ${keysDir}. Run "init" first (or pass --keys-dir).`)
  const state = JSON.parse(readFileSync(statePath, 'utf8'))
  const privateKey = createPrivateKey(readFileSync(join(keysDir, 'signing-key.pem'), 'utf8'))
  const master = Buffer.from(readFileSync(join(keysDir, 'master.key'), 'utf8').trim(), 'base64url')
  if (master.length !== 32) fail('master.key is damaged')
  return { keysDir, statePath, state, privateKey, master }
}

function saveState(pub) {
  writeAtomic(pub.statePath, `${JSON.stringify(pub.state, null, 2)}\n`)
}

/**
 * Create the publisher folder: signing key (ed25519), master secret, publisher.json.
 * `distRepo` (GitHub "owner/name", public): packages and catalog.json go to its releases.
 * `githubRepo` + `githubClientId`: people who can read that private repo may also use restricted
 * plugins by signing in with GitHub in the app (GitHub App with Contents: read, device flow on).
 */
export function initPublisher(keysDir, opts) {
  if (existsSync(join(keysDir, 'signing-key.pem'))) fail(`${keysDir} already has a signing key — refusing to overwrite it.`)
  const name = String(opts.name ?? '').trim()
  if (!name || name.length > 80) fail('--name is required (max 80 characters)')
  let catalogUrl = opts.catalogUrl
  let packageUrl = opts.packageUrl
  if (opts.distRepo) {
    if (!REPO_RE.test(opts.distRepo)) fail('--dist-repo must look like owner/name')
    catalogUrl ??= `https://github.com/${opts.distRepo}/releases/download/catalog/catalog.json`
    packageUrl ??= `https://github.com/${opts.distRepo}/releases/download/{id}-v{version}/{file}`
  }
  if (!catalogUrl || !packageUrl) fail('Give --dist-repo, or both --catalog-url and --package-url')
  for (const u of [catalogUrl, packageUrl]) {
    if (!/^https:\/\//.test(u) && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(u)) fail(`URLs must be https: ${u}`)
  }
  let github = null
  if (opts.githubRepo || opts.githubClientId) {
    if (!REPO_RE.test(opts.githubRepo ?? '')) fail('--github-repo must look like owner/name')
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(opts.githubClientId ?? '')) fail('--github-client-id is required with --github-repo')
    github = { repo: opts.githubRepo, clientId: opts.githubClientId, keysTag: opts.keysTag || 'plugin-keys' }
  }

  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const key = publicKey.export({ format: 'jwk' }).x
  mkdirSync(join(keysDir, 'content-keys'), { recursive: true })
  writeSecret(join(keysDir, 'signing-key.pem'), privateKey.export({ type: 'pkcs8', format: 'pem' }))
  writeSecret(join(keysDir, 'master.key'), `${b64url(randomBytes(32))}\n`)
  const state = { version: 1, name, key, catalogUrl, packageUrl, distRepo: opts.distRepo ?? null, github, sequence: 0, plugins: {}, licenses: [] }
  writeAtomic(join(keysDir, 'publisher.json'), `${JSON.stringify(state, null, 2)}\n`)
  return loadPublisher(keysDir)
}

export function setGithub(pub, opts) {
  if (!REPO_RE.test(opts.githubRepo ?? '')) fail('--github-repo must look like owner/name')
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(opts.githubClientId ?? '')) fail('--github-client-id is required')
  pub.state.github = { repo: opts.githubRepo, clientId: opts.githubClientId, keysTag: opts.keysTag || 'plugin-keys' }
  saveState(pub)
}

export function sourceLink(pub) {
  const body = { v: 1, src: pub.state.catalogUrl, key: pub.state.key, name: pub.state.name }
  return `IPS1.${b64url(Buffer.from(JSON.stringify(body), 'utf8'))}`
}

// ---------------------------------------------------------------- licences

/** Per-licence key: derived from the master secret, so publisher.json never stores it. */
export function licenseKey(master, lid) {
  return createHmac('sha256', master).update(`infra-license-v1|${lid}`, 'utf8').digest()
}

function wrapContentKey(lk, ck, pluginId, version, lid) {
  const { iv, sealed } = seal(lk, ck, `infra-ck-v1\n${pluginId}\n${version}\n${lid}`)
  return b64url(Buffer.concat([iv, sealed]))
}

function licenseCovers(license, pluginId, now) {
  if (license.revoked) return false
  if (license.exp !== null && now >= license.exp * 1000) return false
  return license.plugins.includes('*') || license.plugins.includes(pluginId)
}

/** Issue a code bound to one machine. The catalog must be uploaded again before the code works. */
export function issueLicense(pub, opts, now = Date.now()) {
  const holder = String(opts.name ?? '').trim()
  if (!holder || holder.length > 80) fail('--name is required (who the code is for, max 80 characters)')
  const machine = normalizeMachineCode(opts.machine ?? '')
  if (!machine) fail('--machine must be the 16-character machine code shown in the app (Plugin Center → Enter code)')
  const known = Object.keys(pub.state.plugins)
  const plugins = opts.plugins && opts.plugins !== '*' ? String(opts.plugins).split(',').map((s) => s.trim()).filter(Boolean) : ['*']
  for (const id of plugins) {
    if (id !== '*' && !ID_RE.test(id)) fail(`Not a plugin id: ${id}`)
    if (id !== '*' && !known.includes(id)) console.warn(`warning: "${id}" has not been packed yet — the code will cover it once you pack it`)
  }
  const days = opts.days === undefined ? null : Number(opts.days)
  if (days !== null && (!Number.isInteger(days) || days <= 0)) fail('--days must be a whole number of days')
  const lid = crockford32(randomBytes(10))
  const iat = Math.floor(now / 1000)
  const exp = days === null ? null : iat + days * 86400
  const payload = {
    v: 1,
    lid,
    src: pub.state.catalogUrl,
    key: pub.state.key,
    pub: pub.state.name,
    name: holder,
    machine,
    plugins,
    iat,
    exp,
    lk: b64url(licenseKey(pub.master, lid))
  }
  const payloadPart = b64url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const sig = sign(null, Buffer.from(LICENSE_SIGNING_PREFIX + payloadPart, 'utf8'), pub.privateKey)
  pub.state.licenses.push({ lid, name: holder, machine, plugins, iat, exp, revoked: false, revokedAt: null })
  saveState(pub)
  return { lid, code: `IPL1.${payloadPart}.${b64url(sig)}` }
}

export function revokeLicense(pub, lid, now = Date.now()) {
  const lic = pub.state.licenses.find((l) => l.lid === lid)
  if (!lic) fail(`No licence with id ${lid} (see "license list")`)
  lic.revoked = true
  lic.revokedAt = Math.floor(now / 1000)
  saveState(pub)
}

// ---------------------------------------------------------------- packages

function walk(dir, base = dir, out = []) {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name)
    const st = statSync(full)
    const rel = relative(base, full).split(sep).join('/')
    if (st.isDirectory()) walk(full, base, out)
    else if (st.isFile()) out.push(rel)
  }
  return out
}

const extOf = (path) => {
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  return dot > slash ? path.slice(dot).toLowerCase() : ''
}

/**
 * Pack a BUILT plugin folder (the one with manifest.json) into `<out>/<id>-<version>.ipkg`, encrypted
 * with a fresh content key. Writes the catalog too. `access`: "restricted" (needs a code or GitHub
 * access) or "public" (anyone with the source link).
 */
export function packPlugin(pub, pluginDir, opts = {}) {
  const dir = resolve(pluginDir)
  const manifestText = readFileSync(join(dir, 'manifest.json'), 'utf8')
  let m
  try {
    m = JSON.parse(manifestText)
  } catch {
    fail(`${dir}/manifest.json is not valid JSON`)
  }
  if (m.apiVersion !== 2) fail('manifest.json must have "apiVersion": 2')
  if (typeof m.id !== 'string' || !ID_RE.test(m.id)) fail('manifest.json: bad id')
  if (typeof m.version !== 'string' || !SEMVER_RE.test(m.version)) fail('manifest.json: version must be semver')
  if (typeof m.name !== 'string' || !m.name.trim()) fail('manifest.json: name is required')
  const access = opts.access ?? pub.state.plugins[m.id]?.access ?? 'restricted'
  if (access !== 'restricted' && access !== 'public') fail('--access must be restricted or public')
  const previous = pub.state.plugins[m.id]
  if (previous && previous.version === m.version && !opts.force) {
    fail(`${m.id} ${m.version} was packed already. Bump "version" in manifest.json (users only update to a newer version), or pass --force to replace it.`)
  }

  const header = { id: m.id, version: m.version, manifest: manifestText, files: [] }
  const manifestSha256 = sha256(Buffer.from(manifestText, 'utf8'))
  const ck = randomBytes(32)
  const bodies = []
  let offset = 0
  for (const path of walk(dir)) {
    if (path === 'manifest.json') continue
    const segments = path.split('/')
    if (segments.length > 4 || !segments.every((s) => SEGMENT_RE.test(s)) || path.length > 160) fail(`File name not allowed in a plugin: ${path}`)
    if (!PACKAGE_EXTENSIONS.includes(extOf(path))) fail(`File type not allowed in a plugin: ${path} (allowed: ${PACKAGE_EXTENSIONS.join(' ')})`)
    const data = readFileSync(join(dir, ...segments))
    if (SCRIPT_EXTENSIONS.includes(extOf(path)) && !Buffer.from(data.toString('utf8'), 'utf8').equals(data)) fail(`Script is not valid UTF-8: ${path}`)
    const { iv, sealed } = seal(ck, data, `infra-pkg-v1\n${m.id}\n${m.version}\n${manifestSha256}\n${path}`)
    header.files.push({ path, size: data.length, sha256: sha256(data), offset, length: sealed.length, iv: b64url(iv) })
    bodies.push(sealed)
    offset += sealed.length
  }
  if (header.files.length === 0) fail('The plugin folder has no files besides manifest.json')
  const headerBuf = Buffer.from(JSON.stringify(header), 'utf8')
  const prefix = Buffer.alloc(PACKAGE_MAGIC.length + 5)
  prefix.write(PACKAGE_MAGIC, 0, 'latin1')
  prefix[PACKAGE_MAGIC.length] = PACKAGE_FORMAT
  prefix.writeUInt32BE(headerBuf.length, PACKAGE_MAGIC.length + 1)
  const pkg = Buffer.concat([prefix, headerBuf, ...bodies])

  const outDir = resolve(opts.out ?? 'release')
  mkdirSync(outDir, { recursive: true })
  const file = `${m.id}-${m.version}.ipkg`
  writeFileSync(join(outDir, file), pkg)
  writeSecret(join(pub.keysDir, 'content-keys', `${m.id}-${m.version}.ck`), `${b64url(ck)}\n`)
  // For the GitHub sign-in route: uploaded to a release of your PRIVATE repo, never the public one
  const ckFile = access === 'restricted' && pub.state.github ? join(outDir, `${m.id}-${m.version}.ck`) : null
  if (ckFile) writeSecret(ckFile, `${b64url(ck)}\n`)

  const url = pub.state.packageUrl.replaceAll('{id}', m.id).replaceAll('{version}', m.version).replaceAll('{file}', file)
  pub.state.plugins[m.id] = {
    version: m.version,
    access,
    name: m.name.trim(),
    description: typeof m.description === 'string' ? m.description : null,
    author: typeof m.author === 'string' ? m.author : null,
    category: typeof m.category === 'string' ? m.category : 'other',
    tags: Array.isArray(m.tags) ? m.tags : [],
    permissions: Array.isArray(m.permissions) ? m.permissions : [],
    minAppVersion: typeof m.engines?.infra === 'string' ? m.engines.infra.replace(/^>=\s*/, '') : null,
    package: { url, sha256: sha256(pkg), size: pkg.length, file }
  }
  saveState(pub)
  return { id: m.id, version: m.version, file: join(outDir, file), ckFile, size: pkg.length }
}

// ---------------------------------------------------------------- catalog

function readContentKey(pub, id, version) {
  const path = join(pub.keysDir, 'content-keys', `${id}-${version}.ck`)
  if (!existsSync(path)) fail(`Missing content key ${path} — pack ${id} again.`)
  return Buffer.from(readFileSync(path, 'utf8').trim(), 'base64url')
}

/**
 * Next catalog `sequence`. The app refuses a catalog whose sequence is lower than the highest it has
 * seen (someone serving an old catalog again). Counting +1 from publisher.json alone goes BACKWARDS
 * when an older publisher.json comes back from a backup, and every installed app would then refuse
 * your new catalogs. The clock (seconds) keeps it moving forward; +1 still wins when several catalogs
 * are signed within one second.
 */
export function nextSequence(previous, now = Date.now()) {
  const prev = Number.isInteger(previous) && previous >= 0 ? previous : 0
  return Math.max(prev + 1, Math.floor(now / 1000))
}

/** Build + sign catalog.json from publisher.json (raises `sequence`: the app refuses an older catalog). */
export function buildCatalog(pub, opts = {}, now = Date.now()) {
  const s = pub.state
  s.sequence = nextSequence(s.sequence, now)
  const plugins = Object.entries(s.plugins)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, p]) => {
      const entry = {
        id,
        name: p.name,
        version: p.version,
        description: p.description,
        author: p.author,
        category: p.category,
        tags: p.tags,
        permissions: p.permissions,
        minAppVersion: p.minAppVersion,
        access: p.access,
        package: { url: p.package.url, sha256: p.package.sha256, size: p.package.size }
      }
      const ck = readContentKey(pub, id, p.version)
      if (p.access === 'public') entry.ck = b64url(ck)
      else {
        entry.keys = {}
        for (const lic of s.licenses) {
          if (licenseCovers(lic, id, now)) entry.keys[lic.lid] = wrapContentKey(licenseKey(pub.master, lic.lid), ck, id, p.version, lic.lid)
        }
      }
      return entry
    })
  const payload = JSON.stringify({
    version: 1,
    name: s.name,
    key: s.key,
    sequence: s.sequence,
    issuedAt: new Date(now).toISOString(),
    github: s.github,
    revoked: s.licenses.filter((l) => l.revoked).map((l) => l.lid),
    plugins
  })
  const signature = b64url(sign(null, Buffer.from(CATALOG_SIGNING_PREFIX + payload, 'utf8'), pub.privateKey))
  const outDir = resolve(opts.out ?? 'release')
  mkdirSync(outDir, { recursive: true })
  const file = join(outDir, 'catalog.json')
  writeFileSync(file, `${JSON.stringify({ format: 'infra-plugin-catalog', payload, signature })}\n`)
  saveState(pub)
  return file
}

// ---------------------------------------------------------------- backup

/** Snapshots kept per backup folder (only the tool's own `infra-publisher-<time>` folders count). */
export const BACKUP_KEEP = 20
const SNAPSHOT_RE = /^infra-publisher-(\d{8}T\d{6}Z)(?:-(\d+))?$/

/** Real path, also for a folder that does not exist yet (junctions, symlinks, 8.3 names resolved). */
function realPath(path) {
  let p = resolve(path)
  const rest = []
  for (;;) {
    try {
      return join(realpathSync.native(p), ...rest)
    } catch {
      const parent = dirname(p)
      if (parent === p) return resolve(path)
      rest.unshift(basename(p))
      p = parent
    }
  }
}

/** `child` is `parent` itself or below it (path.relative ignores case on Windows, like the disk). */
function isInside(child, parent) {
  const r = relative(parent, child)
  return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r))
}

/** The git working tree holding `dir` (a `.git` folder or file in it or above it), or null. */
export function gitWorkTreeOf(dir) {
  let d = realPath(dir)
  for (;;) {
    if (existsSync(join(d, '.git'))) return d
    const parent = dirname(d)
    if (parent === d) return null
    d = parent
  }
}

function checkBackupDir(keysDir, backupDir) {
  const dir = realPath(backupDir)
  if (isInside(dir, realPath(keysDir))) {
    fail(`The backup folder ${backupDir} is inside the publisher folder ${keysDir}: a copy that is lost together with the original is no backup. Choose another drive or a synced folder.`)
  }
  const repo = gitWorkTreeOf(dir)
  if (repo) fail(`The backup folder ${backupDir} is inside the git repository ${repo}. These are secret keys: keep them out of every repository.`)
}

/** Where snapshots go: INFRA_PUBLISHER_BACKUP, else `backupDir` in publisher.json, else null (not set up). */
export function backupTarget(state, env = process.env) {
  if (env.INFRA_PUBLISHER_BACKUP) return { dir: resolve(env.INFRA_PUBLISHER_BACKUP), from: 'INFRA_PUBLISHER_BACKUP' }
  if (typeof state.backupDir === 'string' && state.backupDir) return { dir: state.backupDir, from: 'publisher.json' }
  return null
}

/** Remember the backup folder in publisher.json (created if missing). `null` turns automatic backups off. */
export function setBackupDir(pub, dir) {
  if (dir === null) {
    delete pub.state.backupDir
    saveState(pub)
    return null
  }
  if (typeof dir !== 'string' || !dir.trim()) fail('--dir needs a folder')
  const abs = resolve(dir)
  checkBackupDir(pub.keysDir, abs)
  mkdirSync(abs, { recursive: true, mode: 0o700 })
  pub.state.backupDir = abs
  saveState(pub)
  return abs
}

function copyTree(from, to) {
  mkdirSync(to, { mode: 0o700 })
  for (const name of readdirSync(from)) {
    const st = statSync(join(from, name))
    if (st.isDirectory()) copyTree(join(from, name), join(to, name))
    else if (st.isFile()) writeFileSync(join(to, name), readFileSync(join(from, name)), { mode: 0o600, flag: 'wx' })
  }
}

function pruneSnapshots(backupDir, keep, keysDir) {
  const live = realPath(keysDir)
  const snaps = readdirSync(backupDir, { withFileTypes: true })
    .map((e) => ({ e, m: SNAPSHOT_RE.exec(e.name) }))
    .filter(({ e, m }) => m && e.isDirectory())
    .map(({ e, m }) => ({ name: e.name, stamp: m[1], n: Number(m[2] ?? 1) }))
    .sort((a, b) => (a.stamp === b.stamp ? a.n - b.n : a.stamp < b.stamp ? -1 : 1))
  const pruned = []
  for (const s of snaps.slice(0, Math.max(0, snaps.length - keep))) {
    const full = join(backupDir, s.name)
    // Working straight from a restored copy (--keys-dir pointing at one): never delete the live folder
    if (isInside(live, realPath(full))) continue
    rmSync(full, { recursive: true, force: true })
    pruned.push(s.name)
  }
  return pruned
}

/**
 * Copy the whole publisher folder to `<backupDir>/infra-publisher-<UTC time>/` (files 0600, folders
 * 0700, like writeSecret), then keep the newest BACKUP_KEEP of the tool's own snapshots. Anything else
 * in the backup folder is left alone. The backup folder must exist already: an unplugged drive has to
 * fail loudly, not quietly fill a new empty folder on the wrong disk.
 */
export function snapshotPublisher(keysDir, backupDir, now = Date.now()) {
  const src = resolve(keysDir)
  const dir = resolve(backupDir)
  checkBackupDir(src, dir)
  if (!existsSync(join(src, 'publisher.json'))) fail(`No publisher folder at ${src}`)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) fail(`The backup folder ${dir} does not exist (drive not plugged in?). Plug it in, or choose another with "backup --dir <folder>".`)
  const stamp = `${new Date(now).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`
  let name = `infra-publisher-${stamp}`
  for (let n = 2; existsSync(join(dir, name)); n++) name = `infra-publisher-${stamp}-${n}`
  // Copied under a name that is not a snapshot's, then renamed: a copy cut halfway never counts as one
  const partial = join(dir, `.${name}.partial`)
  rmSync(partial, { recursive: true, force: true })
  try {
    copyTree(src, partial)
    renameSync(partial, join(dir, name))
  } catch (e) {
    rmSync(partial, { recursive: true, force: true })
    throw e
  }
  return { path: join(dir, name), pruned: pruneSnapshots(dir, BACKUP_KEEP, src) }
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) args[key] = true
      else {
        args[key] = next
        i++
      }
    } else args._.push(a)
  }
  return args
}

function rel(path) {
  const r = relative(process.cwd(), path)
  return r.startsWith('..') ? path : r
}

function uploadHints(pub, files) {
  const s = pub.state
  const lines = []
  if (s.distRepo) {
    for (const f of files.packages) {
      lines.push(`gh release create ${f.id}-v${f.version} "${rel(f.file)}" --repo ${s.distRepo} --title "${f.id} ${f.version}" --notes "${f.id} ${f.version}"`)
    }
    // Works in PowerShell and bash alike: no `>/dev/null`, no `||`
    lines.push(`gh release create catalog --repo ${s.distRepo} --title "Catalog" --notes "Plugin catalog"    # first time only`)
    lines.push(`gh release upload catalog "${rel(files.catalog)}" --clobber --repo ${s.distRepo}`)
  } else {
    lines.push(`Upload ${files.packages.map((f) => rel(f.file)).join(', ')} so they are served at the package URLs, then upload ${rel(files.catalog)} to ${s.catalogUrl}`)
  }
  for (const f of files.packages) {
    if (f.ckFile && s.github) {
      lines.push(`gh release create ${s.github.keysTag} --repo ${s.github.repo} --title "Plugin keys" --notes "Content keys for the GitHub sign-in route. Keep this repository private."    # first time only`)
      lines.push(`gh release upload ${s.github.keysTag} "${rel(f.ckFile)}" --clobber --repo ${s.github.repo}`)
    }
  }
  return lines
}

function printUpload(pub, files) {
  console.log('\nUpload (you run these — nothing is published until you do):\n')
  for (const line of uploadHints(pub, files)) console.log(`  ${line}`)
  console.log('')
}

/** How to run this tool again on the same publisher folder (with --keys-dir when it is not the default). */
function selfCommand(keysDir) {
  return keysDir === resolve(defaultKeysDir()) ? 'node infra-publish.mjs' : `node infra-publish.mjs --keys-dir "${keysDir}"`
}

function printSnapshot(snap) {
  const pruned = snap.pruned.length ? ` (removed ${snap.pruned.length} older, keeping the newest ${BACKUP_KEEP})` : ''
  console.log(`Backup: ${snap.path}${pruned}`)
}

/**
 * After every command that changed the publisher folder: copy it to the backup folder, or say in one
 * line that nothing does. A failed backup does not undo the command (its files are written and the
 * upload commands printed), but it must not pass quietly either.
 */
function backupAfterWrite(pub) {
  const target = backupTarget(pub.state)
  if (!target) {
    console.log(`Reminder: ${pub.keysDir} is not backed up automatically. Once: ${selfCommand(pub.keysDir)} backup --dir <folder outside any git repo>`)
    return
  }
  try {
    printSnapshot(snapshotPublisher(pub.keysDir, target.dir))
  } catch (e) {
    console.error(`\nWARNING: backup FAILED: ${e.message}`)
    console.error(`The change is saved in ${pub.keysDir} but NOT backed up. Fix the cause, then run: ${selfCommand(pub.keysDir)} backup\n`)
  }
}

function main(argv) {
  const args = parseArgs(argv)
  const [cmd, sub, arg] = args._
  const keysDir = resolve(args.keysDir || defaultKeysDir())
  switch (cmd) {
    case 'init': {
      const pub = initPublisher(keysDir, {
        name: args.name,
        distRepo: args.distRepo,
        catalogUrl: args.catalogUrl,
        packageUrl: args.packageUrl,
        githubRepo: args.githubRepo,
        githubClientId: args.githubClientId,
        keysTag: args.keysTag
      })
      console.log(`Publisher folder: ${keysDir}`)
      console.log('BACK IT UP. It holds your signing key and master secret. To copy it after every change to a USB')
      console.log(`drive or a synced folder (outside any git repo): ${selfCommand(keysDir)} backup --dir <folder>\n`)
      console.log(`Catalog URL: ${pub.state.catalogUrl}`)
      console.log(`Source link (safe to share — restricted plugins stay locked):\n\n${sourceLink(pub)}\n`)
      backupAfterWrite(pub)
      return
    }
    case 'github': {
      const pub = loadPublisher(keysDir)
      setGithub(pub, { githubRepo: args.githubRepo, githubClientId: args.githubClientId, keysTag: args.keysTag })
      const catalog = buildCatalog(pub, { out: args.out })
      console.log(`GitHub sign-in set to ${pub.state.github.repo}. Pack restricted plugins again so their .ck files exist.`)
      printUpload(pub, { packages: [], catalog })
      backupAfterWrite(pub)
      return
    }
    case 'pack': {
      if (!sub) fail('Usage: pack <built-plugin-dir> [--access restricted|public] [--out release]')
      const pub = loadPublisher(keysDir)
      const packed = packPlugin(pub, sub, { access: args.access, out: args.out, force: args.force === true })
      const catalog = buildCatalog(pub, { out: args.out })
      console.log(`Packed ${packed.id} ${packed.version} (${Math.round(packed.size / 1024)} KiB) → ${rel(packed.file)}`)
      printUpload(pub, { packages: [packed], catalog })
      backupAfterWrite(pub)
      return
    }
    case 'catalog': {
      const pub = loadPublisher(keysDir)
      const catalog = buildCatalog(pub, { out: args.out })
      console.log(`Signed ${rel(catalog)} (sequence ${pub.state.sequence})`)
      printUpload(pub, { packages: [], catalog })
      backupAfterWrite(pub)
      return
    }
    case 'license': {
      const pub = loadPublisher(keysDir)
      if (sub === 'issue') {
        const { lid, code } = issueLicense(pub, { name: args.name, machine: args.machine, plugins: args.plugins, days: args.days })
        const catalog = buildCatalog(pub, { out: args.out })
        console.log(`Licence ${lid} for ${args.name}.`)
        printUpload(pub, { packages: [], catalog })
        console.log('Send this code to the holder only AFTER the catalog upload (it is a secret, like a password):\n')
        console.log(code)
        console.log('')
        backupAfterWrite(pub)
        return
      }
      if (sub === 'revoke') {
        if (!arg) fail('Usage: license revoke <license-id>')
        revokeLicense(pub, arg)
        const catalog = buildCatalog(pub, { out: args.out })
        console.log(`Revoked ${arg}. The app drops it once it sees the new catalog.`)
        printUpload(pub, { packages: [], catalog })
        backupAfterWrite(pub)
        return
      }
      if (sub === 'list') {
        for (const l of pub.state.licenses) {
          const exp = l.exp ? new Date(l.exp * 1000).toISOString().slice(0, 10) : 'never'
          console.log(`${l.lid}  ${l.revoked ? 'REVOKED ' : ''}${l.name}  machine ${l.machine}  plugins ${l.plugins.join(',')}  expires ${exp}`)
        }
        if (pub.state.licenses.length === 0) console.log('No licences yet.')
        return
      }
      fail('Usage: license issue|revoke|list')
      return
    }
    case 'link': {
      console.log(sourceLink(loadPublisher(keysDir)))
      return
    }
    case 'backup': {
      // loadPublisher first: a damaged folder (key unreadable) must not be copied over good backups
      const pub = loadPublisher(keysDir)
      if (args.off === true) {
        setBackupDir(pub, null)
        console.log(`Automatic backups are off. Back ${keysDir} up yourself after every change.`)
        return
      }
      if (args.dir !== undefined) console.log(`Every command that changes ${keysDir} now copies it to ${setBackupDir(pub, args.dir)}`)
      const target = backupTarget(pub.state)
      if (!target) fail(`No backup folder yet. Choose one outside any git repo: ${selfCommand(keysDir)} backup --dir <folder>`)
      if (target.from === 'INFRA_PUBLISHER_BACKUP') console.log(`INFRA_PUBLISHER_BACKUP is set, so backups go to ${target.dir}`)
      try {
        printSnapshot(snapshotPublisher(keysDir, target.dir))
      } catch (e) {
        if (e instanceof PublishError) throw e
        fail(`Backup failed: ${e.message}`)
      }
      return
    }
    default: {
      // Help = the comment at the top of this file
      const lines = readFileSync(new URL(import.meta.url), 'utf8').split(/\r?\n/)
      const end = lines.findIndex((l) => l.startsWith(' */'))
      console.log(lines.slice(1, end).map((l) => l.replace(/^ \*\s?/, '')).join('\n'))
    }
  }
}

const invokedDirectly = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (invokedDirectly) {
  try {
    main(process.argv.slice(2))
  } catch (e) {
    if (e instanceof PublishError) {
      console.error(`error: ${e.message}`)
      process.exit(1)
    }
    throw e
  }
}
