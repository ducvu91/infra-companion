// Hello World — the smallest useful plugin: follows the app's theme and language, keeps a counter
// in the plugin's private storage, copies text and shows a toast. Needs no permissions.
'use strict'

const t = infra.i18n({
  en: {
    title: 'Hello from a plugin',
    intro: 'This page runs in a sandbox. Everything it does goes through the app, which checks each call.',
    infoTitle: 'App info',
    appVersion: 'App version',
    pluginVersion: 'Plugin version',
    language: 'Language',
    theme: 'Theme',
    counterTitle: 'Counter (saved in the vault)',
    counterHint: 'Close the tab or restart the app: it stays.',
    count: 'Count +1',
    reset: 'Reset',
    actionsTitle: 'Clipboard and toast',
    copy: 'Copy a greeting',
    copyText: 'Hello from the Hello World plugin!',
    copied: 'Copied.',
    notify: 'Show a toast',
    toast: 'Hello! This toast came from a plugin.',
    needsFocus: 'Click inside this page first: the app only lets a plugin copy while you are using it.',
    vaultLocked: 'The vault is locked, so the counter cannot be read or saved.',
    themeTitle: 'Theme colours you can use (CSS variables)',
    command: 'You ran "say hello" from the command palette.'
  },
  vi: {
    title: 'Xin chào từ một plugin',
    intro: 'Trang này chạy trong khung cách ly. Mọi việc nó làm đều đi qua app, và app kiểm từng lời gọi.',
    infoTitle: 'Thông tin app',
    appVersion: 'Phiên bản app',
    pluginVersion: 'Phiên bản plugin',
    language: 'Ngôn ngữ',
    theme: 'Theme',
    counterTitle: 'Bộ đếm (lưu trong vault)',
    counterHint: 'Đóng tab hay mở lại app vẫn còn.',
    count: 'Đếm +1',
    reset: 'Đặt lại',
    actionsTitle: 'Clipboard và thông báo',
    copy: 'Chép lời chào',
    copyText: 'Xin chào từ plugin Hello World!',
    copied: 'Đã chép.',
    notify: 'Hiện thông báo',
    toast: 'Xin chào! Thông báo này đến từ một plugin.',
    needsFocus: 'Bấm vào trong trang này trước: app chỉ cho plugin chép khi bạn đang dùng nó.',
    vaultLocked: 'Vault đang khoá nên không đọc hay lưu được bộ đếm.',
    themeTitle: 'Màu theme dùng được (biến CSS)',
    command: 'Bạn vừa chạy "say hello" từ bảng lệnh.'
  },
  ja: {
    title: 'プラグインからこんにちは',
    intro: 'このページはサンドボックスで動きます。すべての操作はアプリを経由し、アプリが毎回確認します。',
    infoTitle: 'アプリ情報',
    appVersion: 'アプリのバージョン',
    pluginVersion: 'プラグインのバージョン',
    language: '言語',
    theme: 'テーマ',
    counterTitle: 'カウンター（Vault に保存）',
    counterHint: 'タブを閉じてもアプリを再起動しても残ります。',
    count: '+1',
    reset: 'リセット',
    actionsTitle: 'クリップボードと通知',
    copy: 'あいさつをコピー',
    copyText: 'Hello World プラグインからこんにちは！',
    copied: 'コピーしました。',
    notify: '通知を表示',
    toast: 'こんにちは！この通知はプラグインからです。',
    needsFocus: 'まずこのページ内をクリックしてください。操作中のときだけコピーできます。',
    vaultLocked: 'Vault がロックされているため、カウンターを読み書きできません。',
    themeTitle: '使えるテーマの色（CSS 変数）',
    command: 'コマンドパレットから "say hello" を実行しました。'
  }
})

const $ = (id) => document.getElementById(id)
let info = null
let count = 0

function setStatus(text, kind) {
  const el = $('status')
  el.textContent = text
  el.className = kind === 'bad' ? 'bad' : kind === 'ok' ? 'ok' : 'muted'
}

/** Turns an SDK error into a sentence the user understands. */
function explain(err) {
  if (err && err.code === 'needs-focus') return t('needsFocus')
  if (err && err.code === 'vault-locked') return t('vaultLocked')
  return err && err.message ? err.message : String(err)
}

function renderText() {
  document.documentElement.lang = infra.locale
  $('title').textContent = t('title')
  $('intro').textContent = t('intro')
  $('info-title').textContent = t('infoTitle')
  $('counter-title').textContent = t('counterTitle')
  $('counter-hint').textContent = t('counterHint')
  $('count').textContent = t('count')
  $('reset').textContent = t('reset')
  $('actions-title').textContent = t('actionsTitle')
  $('copy').textContent = t('copy')
  $('notify').textContent = t('notify')
  $('theme-title').textContent = t('themeTitle')
  renderInfo()
}

function renderInfo() {
  const dl = $('info')
  dl.replaceChildren()
  const rows = [
    [t('appVersion'), info ? info.appVersion : '…'],
    [t('pluginVersion'), info ? info.pluginVersion : '…'],
    [t('language'), infra.locale],
    [t('theme'), infra.theme ? `${infra.theme.theme} (${infra.theme.scheme})` : '…']
  ]
  for (const [label, value] of rows) {
    const dt = document.createElement('dt')
    dt.textContent = label
    const dd = document.createElement('dd')
    dd.textContent = value
    dl.append(dt, dd)
  }
}

function renderSwatches(theme) {
  const box = $('swatches')
  box.replaceChildren()
  for (const [name, value] of Object.entries(theme.colors)) {
    const row = document.createElement('div')
    row.className = 'swatch'
    const chip = document.createElement('i')
    chip.style.background = value
    const label = document.createElement('span')
    label.textContent = `--infra-${name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())}`
    label.title = value
    row.append(chip, label)
    box.append(row)
  }
  renderInfo()
}

async function saveCount(next) {
  try {
    await infra.storage.set('count', next)
    count = next
    $('counter').textContent = String(count)
  } catch (err) {
    setStatus(explain(err), 'bad')
  }
}

$('count').addEventListener('click', () => void saveCount(count + 1))
$('reset').addEventListener('click', () => void saveCount(0))

$('copy').addEventListener('click', async () => {
  try {
    await infra.ui.copy(t('copyText'))
    setStatus(t('copied'), 'ok')
  } catch (err) {
    setStatus(explain(err), 'bad')
  }
})

$('notify').addEventListener('click', () => {
  infra.ui.notify(t('toast'), 'success').catch((err) => setStatus(explain(err), 'bad'))
})

// Palette command from manifest.json. This plugin has no background page, so the app opens this tab
// and delivers the command here.
infra.commands.on('hello-world.say', () => {
  setStatus(t('command'), 'ok')
  infra.ui.notify(t('toast')).catch(() => {})
})

infra.on('locale.changed', renderText)
infra.on('theme.changed', renderSwatches)

renderText()
infra.app
  .info()
  .then((value) => {
    info = value
    renderInfo()
  })
  .catch((err) => setStatus(explain(err), 'bad'))
infra.storage
  .get('count')
  .then((value) => {
    count = typeof value === 'number' ? value : 0
    $('counter').textContent = String(count)
  })
  .catch((err) => setStatus(explain(err), 'bad'))
