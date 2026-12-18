// Loaded by both pages (background.html and index.html) with <script src>. The two pages are separate
// iframes with no shared memory: they share state only through infra.storage. To avoid two writers
// fighting, the background page is the ONLY writer of "recent"; the tab writes small control keys
// ("paused", "clearRequest") that the background page polls.
'use strict'

const Highlighter = (() => {
  const PATTERN = /\b(errors?|fail(?:ed|ure|s)?|fatal|denied|panic|segfault|traceback)\b/i
  const MAX_RECENT = 50
  const MAX_LINE = 300

  /** Terminal output carries colours and cursor moves; drop them before matching. */
  function stripAnsi(s) {
    return s
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
      .replace(/\x1b[@-Z\\-_]/g, '')
      .replace(/\r/g, '')
  }

  /** Output arrives in chunks; keep each session's unfinished line so a word split in two still matches. */
  function createLineSplitter() {
    const rest = new Map()
    return function split(sessionId, data) {
      const parts = ((rest.get(sessionId) || '') + stripAnsi(data)).split('\n')
      rest.set(sessionId, parts.pop().slice(-4000))
      return parts
    }
  }

  function match(line) {
    const m = PATTERN.exec(line)
    return m ? m[1].toLowerCase() : null
  }

  const t = infra.i18n({
    en: {
      seen: 'Saw "{word}" in the terminal: {line}',
      paused: 'Output Highlighter paused: no more toasts until you resume.',
      resumed: 'Output Highlighter is watching the terminal again.'
    },
    vi: {
      seen: 'Thấy "{word}" trong terminal: {line}',
      paused: 'Output Highlighter tạm dừng: không báo nữa tới khi bật lại.',
      resumed: 'Output Highlighter đang theo dõi terminal trở lại.'
    },
    ja: {
      seen: 'ターミナルに "{word}" が出ました: {line}',
      paused: 'Output Highlighter を一時停止しました。再開するまで通知しません。',
      resumed: 'Output Highlighter がターミナルの監視を再開しました。'
    }
  })

  return { stripAnsi, createLineSplitter, match, t, MAX_RECENT, MAX_LINE }
})()
