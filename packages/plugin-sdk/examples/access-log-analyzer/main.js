// Access Log Analyzer — shows the main things a real plugin does: ask the user for a host, run a
// declared read-only script on it (permission hosts.exec), save a report, and hand the result to the
// app's AI (permission ai). The script is scripts/analyze.sh; parsing lives in report.js.
'use strict'

const $ = (id) => document.getElementById(id)
const DEFAULT_PATH = '/var/log/nginx/access.log'

let host = null // { id, label, tags } — never an address
let result = null // AccessLogReport.parse() output, plus linesRead
let meta = null // what the current result was run against
let controller = null
let aiText = null
let busyAi = false

function titles() {
  const out = {}
  for (let n = 1; n <= AccessLogReport.SECTION_COUNT; n++) out[n] = `${n}. ${t('s' + n)}`
  return out
}

function setStatus(text, kind) {
  const el = $('status')
  el.textContent = text || ''
  el.className = kind === 'bad' ? 'bad' : kind === 'ok' ? 'ok' : 'muted'
}

/** One sentence per error code the user can act on. */
function explain(err) {
  switch (err && err.code) {
    case 'host-not-granted':
    case 'host-not-found':
      return t('hostNotGranted')
    case 'needs-consent':
      return t('needsConsent')
    case 'needs-focus':
      return t('needsFocus')
    case 'vault-locked':
      return t('vaultLocked')
    default:
      return err && err.message ? err.message : String(err)
  }
}

function reportMarkdown() {
  return AccessLogReport.toMarkdown(
    result,
    { host: meta.hostLabel, path: meta.path, sampleLines: String(result.linesRead ?? meta.lines), when: new Date(meta.when).toLocaleString(infra.locale) },
    titles(),
    t
  )
}

// ── rendering (textContent only: output from a server is data, never HTML) ────────────────────
function renderForm() {
  document.documentElement.lang = infra.locale
  $('title').textContent = t('title')
  $('intro').textContent = t('intro')
  $('host-label').textContent = t('host')
  $('host-name').textContent = host ? host.label : t('noHost')
  $('host-name').className = host ? '' : 'muted'
  $('pick').textContent = t('pick')
  $('path-label').textContent = t('path')
  $('lines-label').textContent = t('lines')
  $('run').textContent = result ? t('rerun') : t('run')
  $('cancel').textContent = t('cancel')
  $('run').disabled = controller !== null
  $('cancel').hidden = controller === null
  $('save').textContent = t('save')
  $('ask').textContent = busyAi ? t('asking') : t('ask')
  $('ask').disabled = busyAi
  $('chat').textContent = t('chat')
  $('ai-title').textContent = t('aiTitle')
  $('tips-title').textContent = t('tipsTitle')
  const tips = $('tips')
  tips.replaceChildren()
  for (let i = 1; i <= 6; i++) {
    const li = document.createElement('li')
    li.textContent = t('tip' + i)
    tips.append(li)
  }
}

function sectionCard(n, title, section) {
  const card = document.createElement('section')
  card.className = 'card'
  const head = document.createElement('div')
  head.className = 'row'
  const h = document.createElement('h2')
  h.textContent = title
  const spacer = document.createElement('span')
  spacer.className = 'spacer'
  const copy = document.createElement('button')
  copy.type = 'button'
  copy.textContent = t('copy')
  copy.disabled = !section
  copy.addEventListener('click', () => {
    infra.ui
      .copy(section.raw.join('\n'))
      .then(() => setStatus(t('copied'), 'ok'))
      .catch((err) => setStatus(explain(err), 'bad'))
  })
  const again = document.createElement('button')
  again.type = 'button'
  again.textContent = '↻'
  again.title = t('rerun')
  again.disabled = controller !== null
  again.addEventListener('click', () => void run(n))
  head.append(h, spacer, copy, again)
  card.append(head)

  if (!section || section.rows.length === 0) {
    const p = document.createElement('p')
    p.className = 'muted'
    p.textContent = section ? t('noData') : t('notRun')
    card.append(p)
    return card
  }
  if (section.note) {
    const p = document.createElement('p')
    p.className = 'muted'
    p.textContent = `${t('topIp')}: ${section.note}`
    card.append(p)
  }
  const max = Math.max(...section.rows.map((r) => r.count), 1)
  const table = document.createElement('table')
  for (const row of section.rows) {
    const tr = document.createElement('tr')
    const count = document.createElement('td')
    count.className = 'num'
    count.textContent = row.count.toLocaleString(infra.locale)
    const barCell = document.createElement('td')
    barCell.className = 'bar-cell'
    const bar = document.createElement('i')
    bar.className = 'bar'
    bar.style.width = `${Math.max(2, Math.round((row.count / max) * 100))}%`
    barCell.append(bar)
    const value = document.createElement('td')
    value.className = 'value'
    value.textContent = row.value || '-'
    value.title = row.value
    tr.append(count, barCell, value)
    table.append(tr)
  }
  card.append(table)
  return card
}

function renderResults() {
  $('results').hidden = !result
  if (!result) return
  $('summary').textContent = t('done', { lines: (result.linesRead ?? 0).toLocaleString(infra.locale), path: meta.path, host: meta.hostLabel })
  $('ai').hidden = aiText === null
  $('ai-text').textContent = aiText || ''
  const box = $('sections')
  box.replaceChildren()
  const names = titles()
  for (let n = 1; n <= AccessLogReport.SECTION_COUNT; n++) box.append(sectionCard(n, names[n], result.sections[n]))
}

function render() {
  renderForm()
  renderResults()
}

// ── host and path ─────────────────────────────────────────────────────────────────────────────
async function useHost(next) {
  host = next
  render()
  if (!host) return
  infra.storage.set('lastHost', host.id).catch(() => {})
  try {
    const saved = await infra.storage.get('path:' + host.id)
    $('path').value = typeof saved === 'string' ? saved : DEFAULT_PATH
  } catch {
    $('path').value = DEFAULT_PATH
  }
}

$('pick').addEventListener('click', async () => {
  try {
    const picked = await infra.hosts.pick({ title: t('pickTitle'), suggestedHostId: host ? host.id : undefined })
    if (picked) await useHost(picked)
  } catch (err) {
    setStatus(explain(err), 'bad')
  }
})

// ── running the script ────────────────────────────────────────────────────────────────────────
async function run(only) {
  const single = typeof only === 'number'
  // "Run again" on one section reuses what the current report was made from
  const target = single && meta ? { id: meta.hostId, label: meta.hostLabel, path: meta.path, lines: meta.lines } : null
  const hostId = target ? target.id : host && host.id
  const hostLabel = target ? target.label : host && host.label
  const path = target ? target.path : $('path').value.trim()
  const lines = target ? target.lines : $('lines').value
  if (!hostId) return setStatus(t('needHost'), 'bad')
  if (!path.startsWith('/')) return setStatus(t('needPath'), 'bad')
  if (!single) infra.storage.set('path:' + hostId, path).catch(() => {})

  // Values go to the app as data; the app quotes them into the command. Never build shell text here.
  const vars = { lines }
  if (single) vars.only = String(only)
  controller = new AbortController()
  setStatus(t('running', { host: hostLabel }))
  render()
  try {
    const res = await infra.hosts.runScript(hostId, 'analyze', { args: [path], vars, timeoutMs: 300000, signal: controller.signal })
    if (res.cancelled) return setStatus(t('cancelled'))
    if (res.timedOut) return setStatus(t('timedOut'), 'bad')
    if (res.error) return setStatus(t('connection', { error: res.error }), 'bad')
    const parsed = AccessLogReport.parse(res.stdout)
    if (parsed.error === 'unreadable') return setStatus(t('unreadable'), 'bad')
    if (parsed.error) return setStatus(parsed.error, 'bad')
    if (single && result) {
      result.sections[only] = parsed.sections[only]
      if (parsed.linesRead !== null) result.linesRead = parsed.linesRead
    } else {
      result = parsed
      meta = { hostId, hostLabel, path, lines, when: Date.now() }
      aiText = null
    }
    setStatus(res.truncated ? t('truncated') : '', res.truncated ? 'bad' : 'ok')
  } catch (err) {
    setStatus(explain(err), 'bad')
  } finally {
    controller = null
    render()
  }
}

$('run').addEventListener('click', () => void run())
$('cancel').addEventListener('click', () => controller && controller.abort())
$('path').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !controller) void run()
})

// ── report, AI ────────────────────────────────────────────────────────────────────────────────
$('save').addEventListener('click', async () => {
  const day = new Date(meta.when).toISOString().slice(0, 10)
  const name = `access-log-${meta.hostLabel.replace(/[^A-Za-z0-9._-]+/g, '-')}-${day}`
  try {
    const res = await infra.files.save({ suggestedName: name, format: 'md', content: reportMarkdown() })
    if (res.saved) setStatus(t('saved'), 'ok')
  } catch (err) {
    setStatus(explain(err), 'bad')
  }
})

$('ask').addEventListener('click', async () => {
  busyAi = true
  render()
  try {
    const lang = LANGUAGE_NAMES[infra.locale] || 'English'
    const res = await infra.ai.ask({ system: t('aiSystem', { lang }), input: reportMarkdown(), maxTokens: 2000 })
    aiText = res.text.trim() || '…'
  } catch (err) {
    setStatus(explain(err), 'bad')
  } finally {
    busyAi = false
    render()
  }
})

$('chat').addEventListener('click', () => {
  infra.ai
    .openChat({ title: `${t('reportTitle')} — ${meta.hostLabel}`, brief: reportMarkdown(), hostIds: [meta.hostId] })
    .catch((err) => setStatus(explain(err), 'bad'))
})

// ── start ─────────────────────────────────────────────────────────────────────────────────────
infra.on('locale.changed', render)

async function start() {
  render()
  try {
    const granted = await infra.hosts.list()
    const suggested = infra.context.suggestedHostId
    let first = granted.find((h) => h.id === suggested) || null
    if (!first) {
      const lastId = await infra.storage.get('lastHost').catch(() => null)
      first = granted.find((h) => h.id === lastId) || (granted.length === 1 ? granted[0] : null)
    }
    if (first) await useHost(first)
    else $('path').value = DEFAULT_PATH
  } catch (err) {
    $('path').value = DEFAULT_PATH
    setStatus(explain(err), 'bad')
  }
}

start()
