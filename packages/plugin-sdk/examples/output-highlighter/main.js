// Tab page: shows what the background page saw and lets the user pause it. It never subscribes to the
// terminal itself; it reads "recent" from storage, which only the background page writes.
'use strict'

const TEST_COMMAND = 'echo "error: this is only a test from Output Highlighter"'
const REFRESH_MS = 2000

const t = infra.i18n({
  en: {
    title: 'Output Highlighter',
    intro: 'A background page watches every terminal and warns when output says error, fail, fatal or denied.',
    watching: 'Watching the terminal',
    pausedState: 'Paused (still listing, no toasts)',
    pause: 'Pause',
    resume: 'Resume',
    clear: 'Clear list',
    testTitle: 'Try it',
    testHint: 'Types this into the active terminal without pressing Enter. Read it, then press Enter yourself.',
    insert: 'Type into terminal',
    inserted: 'Typed into the terminal. Press Enter there to run it.',
    noTerminal: 'No terminal is open. Open an SSH or local terminal first.',
    needsFocus: 'Click the button again: the app only lets a plugin type while you are using it.',
    vaultLocked: 'The vault is locked, so the list cannot be read.',
    recentTitle: 'Recently seen',
    empty: 'Nothing yet. Matches show up here within a few seconds.'
  },
  vi: {
    title: 'Output Highlighter',
    intro: 'Một trang nền theo dõi mọi terminal và báo khi output có error, fail, fatal hay denied.',
    watching: 'Đang theo dõi terminal',
    pausedState: 'Tạm dừng (vẫn ghi lại, không báo)',
    pause: 'Tạm dừng',
    resume: 'Bật lại',
    clear: 'Xoá danh sách',
    testTitle: 'Thử ngay',
    testHint: 'Gõ lệnh này vào terminal đang mở nhưng không bấm Enter. Bạn đọc xong rồi tự bấm Enter.',
    insert: 'Gõ vào terminal',
    inserted: 'Đã gõ vào terminal. Bấm Enter ở đó để chạy.',
    noTerminal: 'Chưa có terminal nào đang mở. Mở một terminal SSH hoặc local trước.',
    needsFocus: 'Bấm lại nút: app chỉ cho plugin gõ khi bạn đang dùng nó.',
    vaultLocked: 'Vault đang khoá nên không đọc được danh sách.',
    recentTitle: 'Thấy gần đây',
    empty: 'Chưa có gì. Dòng khớp sẽ hiện ở đây sau vài giây.'
  },
  ja: {
    title: 'Output Highlighter',
    intro: 'バックグラウンドページがすべてのターミナルを監視し、error / fail / fatal / denied が出たら知らせます。',
    watching: 'ターミナルを監視中',
    pausedState: '一時停止中（記録は続行、通知なし）',
    pause: '一時停止',
    resume: '再開',
    clear: 'リストを消去',
    testTitle: '試してみる',
    testHint: 'このコマンドを Enter なしでアクティブなターミナルに入力します。確認してから自分で Enter を押してください。',
    insert: 'ターミナルに入力',
    inserted: 'ターミナルに入力しました。そこで Enter を押すと実行されます。',
    noTerminal: '開いているターミナルがありません。先に SSH かローカルのターミナルを開いてください。',
    needsFocus: 'もう一度ボタンを押してください。操作中のときだけ入力できます。',
    vaultLocked: 'Vault がロックされているため、リストを読めません。',
    recentTitle: '最近の検出',
    empty: 'まだありません。数秒以内にここに表示されます。'
  }
})

const $ = (id) => document.getElementById(id)
let paused = false
let recent = []

function setStatus(text, kind) {
  const el = $('status')
  el.textContent = text
  el.className = kind === 'bad' ? 'bad' : kind === 'ok' ? 'ok' : 'muted'
}

function explain(err) {
  if (err && err.code === 'no-terminal') return t('noTerminal')
  if (err && err.code === 'needs-focus') return t('needsFocus')
  if (err && err.code === 'vault-locked') return t('vaultLocked')
  return err && err.message ? err.message : String(err)
}

function render() {
  document.documentElement.lang = infra.locale
  $('title').textContent = t('title')
  $('intro').textContent = t('intro')
  $('state').textContent = paused ? t('pausedState') : t('watching')
  $('dot').className = paused ? 'dot off' : 'dot on'
  $('toggle').textContent = paused ? t('resume') : t('pause')
  $('clear').textContent = t('clear')
  $('test-title').textContent = t('testTitle')
  $('test-hint').textContent = t('testHint')
  $('test-command').textContent = TEST_COMMAND
  $('insert').textContent = t('insert')
  $('recent-title').textContent = t('recentTitle')
  $('empty').textContent = recent.length === 0 ? t('empty') : ''

  const list = $('recent')
  list.replaceChildren()
  const time = new Intl.DateTimeFormat(infra.locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  for (const item of recent) {
    const li = document.createElement('li')
    const when = document.createElement('span')
    when.className = 'muted'
    when.textContent = time.format(item.at)
    const word = document.createElement('span')
    word.className = 'badge'
    word.textContent = item.word
    const line = document.createElement('code')
    line.textContent = item.line
    li.append(when, word, line)
    list.append(li)
  }
}

async function refresh() {
  try {
    paused = (await infra.storage.get('paused')) === true
    const saved = await infra.storage.get('recent')
    recent = Array.isArray(saved) ? saved : []
    render()
  } catch (err) {
    setStatus(explain(err), 'bad')
  }
}

$('toggle').addEventListener('click', async () => {
  paused = !paused
  render()
  await infra.storage.set('paused', paused).catch((err) => setStatus(explain(err), 'bad'))
})

$('clear').addEventListener('click', async () => {
  recent = []
  render()
  await infra.storage.set('clearRequest', Date.now()).catch((err) => setStatus(explain(err), 'bad'))
})

$('insert').addEventListener('click', async () => {
  try {
    await infra.terminal.insert(TEST_COMMAND)
    setStatus(t('inserted'), 'ok')
  } catch (err) {
    setStatus(explain(err), 'bad')
  }
})

infra.on('locale.changed', render)
render()
refresh()
setInterval(refresh, REFRESH_MS)
