/// <reference path="./infra-plugin.d.ts" />
// Starter plugin. Rename the folder and the "id" in manifest.json together (they must match), then
// see the SDK README for every API and the examples folder for bigger plugins.
'use strict'

const t = infra.i18n({
  en: { title: 'My plugin', intro: 'Edit main.js and click Rescan in Plugin Center.', hello: 'Say hello', greeting: 'Hello from my plugin!' },
  vi: { title: 'My plugin', intro: 'Sửa main.js rồi bấm Quét lại trong Plugin Center.', hello: 'Chào', greeting: 'Xin chào từ plugin của tôi!' }
})

const $ = (id) => document.getElementById(id)

function render() {
  $('title').textContent = t('title')
  $('intro').textContent = t('intro')
  $('hello').textContent = t('hello')
}

function hello() {
  infra.ui.notify(t('greeting'), 'success').catch((err) => {
    // err.code tells you why the app refused, e.g. "rate-limited"
    $('status').textContent = err.message
  })
}

$('hello').addEventListener('click', hello)
infra.commands.on('my-plugin.hello', hello)
infra.on('locale.changed', render)
render()
