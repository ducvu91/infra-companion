// Background page: lives as long as the plugin is enabled, even with no tab open. It watches every
// terminal (permission terminal.read), keeps the last matches and shows a toast now and then.
'use strict'

const { t } = Highlighter
const split = Highlighter.createLineSplitter()
const TOAST_EVERY_MS = 5000
const POLL_MS = 3000

let paused = false
let recent = []
let handledClear = 0
let lastToast = 0
let saveTimer = null

function scheduleSave() {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    infra.storage.set('recent', recent).catch(() => {
      // Vault locked: keep the list in memory, the next match tries again
    })
  }, 1500)
}

function onTerminalData({ data, sessionId }) {
  for (const raw of split(sessionId, data)) {
    const word = Highlighter.match(raw)
    if (!word) continue
    const line = raw.trim().slice(0, Highlighter.MAX_LINE)
    recent = [{ at: Date.now(), word, line }, ...recent].slice(0, Highlighter.MAX_RECENT)
    scheduleSave()
    const now = Date.now()
    if (!paused && now - lastToast > TOAST_EVERY_MS) {
      lastToast = now
      infra.ui.notify(t('seen', { word, line: line.slice(0, 120) }), 'warning').catch(() => {})
    }
  }
}

/** Picks up what the tab asked for (pause/resume, clear). */
async function pollControls() {
  try {
    paused = (await infra.storage.get('paused')) === true
    const clear = await infra.storage.get('clearRequest')
    if (typeof clear === 'number' && clear > handledClear) {
      handledClear = clear
      recent = recent.filter((r) => r.at > clear)
      scheduleSave()
    }
  } catch {
    // Vault locked: try again on the next tick
  }
}

infra.commands.on('output-highlighter.toggle', async () => {
  paused = !paused
  try {
    await infra.storage.set('paused', paused)
  } catch {
    // Not saved, but this session still honours it
  }
  infra.ui.notify(t(paused ? 'paused' : 'resumed'), 'info').catch(() => {})
})

async function start() {
  try {
    const saved = await infra.storage.get('recent')
    if (Array.isArray(saved)) recent = saved
    const clear = await infra.storage.get('clearRequest')
    if (typeof clear === 'number') handledClear = clear
  } catch {
    // Vault locked: start empty
  }
  await pollControls()
  await infra.terminal.subscribe(onTerminalData)
  setInterval(pollControls, POLL_MS)
}

start().catch((err) => {
  // E.g. needs-consent if the user has not allowed terminal.read yet
  console.error('[output-highlighter] could not start:', err && err.code, err && err.message)
})
