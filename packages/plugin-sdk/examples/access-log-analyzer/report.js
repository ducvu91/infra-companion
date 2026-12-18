// Pure functions: turn the script's output into sections and a Markdown report. No DOM, no `infra`,
// so they are easy to test (the app's test suite loads this file and feeds it real script output).
'use strict'

var AccessLogReport = (function () {
  var SECTION_COUNT = 7
  var COUNT_RE = /^\s*(\d+)\s+(.*)$/

  /**
   * lines: stdout of scripts/analyze.sh.
   * Returns { sections: { [n]: { rows: [{count, value}], note: string|null, raw: string[] } }, linesRead, error }.
   */
  function parse(lines) {
    var out = { sections: {}, linesRead: null, error: null }
    var current = null
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i]
      var marker = /^@@(SECTION|DONE|ERROR) ?([^@]*)@@$/.exec(line.trim())
      if (marker) {
        if (marker[1] === 'SECTION') {
          var n = Number(marker[2])
          current = n >= 1 && n <= SECTION_COUNT ? (out.sections[n] = { rows: [], note: null, raw: [] }) : null
        } else if (marker[1] === 'DONE') {
          var read = Number(marker[2])
          out.linesRead = Number.isFinite(read) ? read : null
          current = null
        } else {
          out.error = marker[2] || 'unknown'
          current = null
        }
        continue
      }
      if (!current || line.trim() === '') continue
      current.raw.push(line)
      var m = COUNT_RE.exec(line)
      if (m) current.rows.push({ count: Number(m[1]), value: m[2] })
      else if (/^IP /.test(line)) current.note = line.slice(3).trim()
    }
    return out
  }

  function cell(text) {
    return String(text).replace(/\|/g, '\\|').replace(/`/g, "'")
  }

  /**
   * meta: { host, path, sampleLines, when }, titles: section titles by number, t: translate function.
   */
  function toMarkdown(result, meta, titles, t) {
    var parts = ['# ' + t('reportTitle'), '', '- ' + t('host') + ': ' + meta.host, '- ' + t('file') + ': `' + cell(meta.path) + '`', '- ' + t('sample') + ': ' + meta.sampleLines, '- ' + t('when') + ': ' + meta.when, '']
    for (var n = 1; n <= SECTION_COUNT; n++) {
      var s = result.sections[n]
      parts.push('## ' + titles[n], '')
      if (!s) {
        parts.push('_' + t('notRun') + '_', '')
        continue
      }
      if (s.note) parts.push(t('topIp') + ': `' + cell(s.note) + '`', '')
      if (s.rows.length === 0) {
        parts.push('_' + t('noData') + '_', '')
        continue
      }
      parts.push('| ' + t('count') + ' | ' + t('value') + ' |', '|---:|---|')
      for (var i = 0; i < s.rows.length; i++) parts.push('| ' + s.rows[i].count + ' | ' + cell(s.rows[i].value || '-') + ' |')
      parts.push('')
    }
    return parts.join('\n')
  }

  return { parse: parse, toMarkdown: toMarkdown, SECTION_COUNT: SECTION_COUNT }
})()

if (typeof module === 'object' && module && module.exports) module.exports = AccessLogReport
