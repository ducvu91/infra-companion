import { useEffect, useState, type ReactNode } from 'react'
import type { MarketplaceV2PluginDto, MarketplaceV2SourceDto, PluginV2CodeResult, PluginV2ContactPreview, PluginV2Dto } from '@infra/shared'
import { useT, type I18nKey } from '../../i18n'
import { usePluginMarketStore, type BuyTarget } from '../../stores/pluginMarket'
import { pluginsWithUpdates, usePluginsV2Store } from '../../stores/pluginsV2'
import { useSettingsStore } from '../../stores/settings'
import { Button, ConfirmModal, Modal } from '../ui'
import { PERMISSION_META } from './PluginDialogs'
import { useAgo } from './useAgo'

/** Mặc định ở module (không tạo mảng mới trong selector zustand: lặp render vô hạn). */
const NO_SOURCES: MarketplaceV2SourceDto[] = []

/**
 * Marketplace v2: các nguồn plugin (Marketplace chính thức + nguồn riêng thêm bằng link / mã kích
 * hoạt), plugin trong danh mục của từng nguồn, mã kích hoạt và đăng nhập GitHub của nguồn đó.
 * docs/PLUGIN-V2.md, mục "Phân phối". Trang chỉ hiện + chuyển lời; main kiểm mọi thứ.
 */
export function MarketplaceV2Section() {
  const t = useT()
  const market = usePluginMarketStore((s) => s.market)
  const refreshing = usePluginMarketStore((s) => s.refreshing)

  // Mở tab: hiện ngay bản đã lưu, rồi tải lại danh mục (một lần mỗi lần mở)
  useEffect(() => {
    void usePluginMarketStore
      .getState()
      .load()
      .then(() => usePluginMarketStore.getState().refresh())
  }, [])

  const sources = market?.sources ?? []
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-content text-sm font-semibold">{t('pv2.mk.sources')}</h3>
        <div className="ml-auto flex gap-2">
          <Button className="!px-2.5 !py-1 !text-xs" disabled={refreshing} onClick={() => void usePluginMarketStore.getState().refresh()}>
            {refreshing ? '…' : '↻'} {t('pv2.mk.refresh')}
          </Button>
          <Button variant="primary" className="!px-2.5 !py-1 !text-xs" onClick={() => usePluginMarketStore.getState().setCodeOpen(true)}>
            🔑 {t('pv2.mk.addCode')}
          </Button>
        </div>
      </div>
      {market && !market.vaultUnlocked && <Note tone="warning">{t('pv2.mk.vaultLocked')}</Note>}
      {sources.length === 0 && market && <p className="text-subtle text-xs">{t('pv2.mk.noSources')}</p>}
      {sources.map((s) => (
        <SourceCard key={s.id} source={s} />
      ))}
    </section>
  )
}

function Note({ tone, children }: { tone: 'warning' | 'danger' | 'muted'; children: ReactNode }) {
  const cls =
    tone === 'danger'
      ? 'border-danger/40 bg-danger/10 text-content'
      : tone === 'warning'
        ? 'border-warning/40 bg-warning/10 text-content'
        : 'border-edge bg-input text-muted'
  return <div className={`rounded-md border px-3 py-2 text-[11px] leading-relaxed ${cls}`}>{children}</div>
}

function SourceCard({ source: s }: { source: MarketplaceV2SourceDto }) {
  const t = useT()
  const ago = useAgo()
  const [confirmRemove, setConfirmRemove] = useState(false)
  const lockedCount = s.plugins.filter((p) => p.via === null).length

  return (
    <div className="ui-card border-edge bg-panel space-y-3 rounded-xl border p-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-content truncate text-sm font-medium">{s.name}</span>
            {s.builtin && <span className="bg-accent/15 text-content rounded px-1.5 py-0.5 text-[10px]">{t('pv2.mk.official')}</span>}
            {/* Nguồn do Marketplace chính thức đề xuất (app tự thêm): nói rõ để người dùng biết vì sao nó ở đây */}
            {s.featured && (
              <span className="border-edge text-muted rounded border px-1.5 py-0.5 text-[10px]" title={t('pv2.mk.featuredTip')}>
                {t('pv2.mk.featured')}
              </span>
            )}
          </div>
          <div className="text-subtle mt-0.5 flex flex-wrap gap-x-3 text-[10px]">
            <span title={s.catalogUrl}>{t('pv2.mk.fingerprint', { fp: s.fingerprint })}</span>
            <span>{s.fetchedAt ? t('pv2.mk.fetched', { ago: ago(s.fetchedAt) }) : t('pv2.mk.neverFetched')}</span>
          </div>
        </div>
        {!s.builtin && (
          <button type="button" className="text-subtle hover:text-danger text-[11px]" onClick={() => setConfirmRemove(true)}>
            🗑 {t(s.featured ? 'pv2.mk.hideSource' : 'pv2.mk.removeSource')}
          </button>
        )}
      </div>

      {s.error && (
        <Note tone={s.error === 'signature' || s.error === 'key' ? 'danger' : 'warning'}>
          {t(`pv2.mk.err.${s.error}` as I18nKey, { detail: s.errorDetail ?? '' })}
        </Note>
      )}

      {s.github && <GithubRow source={s} />}

      {s.licenses.length > 0 && (
        <ul className="space-y-1">
          {s.licenses.map((l) => (
            <LicenseRow key={l.lid} license={l} />
          ))}
        </ul>
      )}

      {s.plugins.length === 0 ? (
        <p className="text-subtle text-[11px]">{s.builtin && !s.error ? t('pv2.mk.officialEmpty') : t('pv2.mk.empty')}</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-2.5">
          {s.plugins.map((p) => (
            <MarketCard key={p.id} plugin={p} source={s} />
          ))}
        </div>
      )}
      {lockedCount > 0 && s.licenses.length === 0 && !s.github?.login && <p className="text-subtle text-[10px]">{t('pv2.mk.restrictedHint')}</p>}
      {s.dropped > 0 && <p className="text-subtle text-[10px]">{t('pv2.mk.dropped', { n: s.dropped })}</p>}

      {confirmRemove && (
        <ConfirmModal
          title={t(s.featured ? 'pv2.mk.hideSource' : 'pv2.mk.removeSource')}
          message={t(s.featured ? 'pv2.mk.hideSourceConfirm' : 'pv2.mk.removeSourceConfirm', { name: s.name })}
          confirmLabel={t(s.featured ? 'pv2.mk.hideSource' : 'pv2.mk.removeSource')}
          onCancel={() => setConfirmRemove(false)}
          onConfirm={() => {
            setConfirmRemove(false)
            void usePluginMarketStore.getState().removeSource(s.id)
          }}
        />
      )}
    </div>
  )
}

function GithubRow({ source: s }: { source: MarketplaceV2SourceDto }) {
  const t = useT()
  const gh = s.github!
  const signedIn = gh.status !== 'signed-out'
  return (
    <div className="border-edge bg-input flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-[11px]">
      <span aria-hidden>🐙</span>
      <span className="text-muted min-w-0 flex-1">
        {signedIn && gh.login ? t('pv2.mk.gh.signedIn', { login: gh.login }) : t('pv2.mk.gh.title', { repo: gh.repo })}
        {gh.status === 'lost' && <span className="text-danger block">{t('pv2.mk.gh.lost')}</span>}
        {gh.status === 'stale' && <span className="text-warning block">{t('pv2.mk.gh.stale')}</span>}
      </span>
      {signedIn ? (
        <Button className="!px-2 !py-0.5 !text-[11px]" onClick={() => void usePluginMarketStore.getState().githubSignOut(s.id)}>
          {t('pv2.mk.gh.signOut')}
        </Button>
      ) : (
        <Button className="!px-2 !py-0.5 !text-[11px]" onClick={() => void usePluginMarketStore.getState().githubStart(s.id)}>
          {t('pv2.mk.gh.signIn')}
        </Button>
      )}
    </div>
  )
}

function LicenseRow({ license: l }: { license: MarketplaceV2SourceDto['licenses'][number] }) {
  const t = useT()
  const lang = useSettingsStore((s) => s.language)
  const expiry = l.expiresAt ? t('pv2.mk.lic.until', { date: new Date(l.expiresAt).toLocaleDateString(lang) }) : t('pv2.mk.lic.never')
  const scope = l.plugins.includes('*') ? t('pv2.mk.lic.all') : l.plugins.join(', ')
  return (
    <li className="flex flex-wrap items-center gap-2 text-[11px]">
      <span aria-hidden>🔑</span>
      <span className="text-content">{t('pv2.mk.lic.line', { holder: l.holder })}</span>
      <span className="text-subtle">
        · {scope} · {expiry}
      </span>
      {l.status !== 'ok' && <span className="text-danger">· {t(`pv2.mk.lic.status.${l.status}` as I18nKey)}</span>}
      <button type="button" className="text-subtle hover:text-danger ml-auto" title={t('pv2.mk.lic.remove')} onClick={() => void usePluginMarketStore.getState().removeLicense(l.lid)}>
        ✕
      </button>
    </li>
  )
}

function MarketCard({ plugin: p, source: s }: { plugin: MarketplaceV2PluginDto; source: MarketplaceV2SourceDto }) {
  const t = useT()
  const installing = usePluginMarketStore((st) => st.installing)
  const busy = installing === `${s.id}:${p.id}`
  const install = (): void => void usePluginMarketStore.getState().install(s.id, p.id)
  const upToDate = p.installedVersion !== null && p.installedVersion === p.version
  // Bản đã cài từ nguồn này nhưng không chạy được (vd mất khoá trong vault) mà vẫn có quyền cài: cho cài lại
  const origin = usePluginsV2Store((st) => st.overview?.plugins.find((x) => x.id === p.id)?.origin ?? null)
  const needsReinstall = origin !== null && origin.sourceId === s.id && origin.status === 'no-key'
  const lockKey = p.lockReason === 'no-code' && s.github ? 'pv2.mk.lock.no-code-github' : `pv2.mk.lock.${p.lockReason}`

  let action: ReactNode
  if (!p.compatible) action = <span className="text-danger text-[11px]">{t('pv2.mk.incompatible', { v: p.minAppVersion ?? '?' })}</span>
  else if (p.conflict) action = <span className="text-warning text-[11px]">{t('pv2.mk.conflict')}</span>
  // Khoá xét TRƯỚC "đã cài": bản đã cài mà mã bị thu hồi / hết hạn thì phải nói lý do, không "✓ Đã cài"
  else if (p.via === null) {
    const canCode = p.lockReason !== 'vault-locked' && p.lockReason !== 'pending-catalog'
    action = (
      <div className="flex w-full flex-col gap-1.5 py-0.5">
        <span className="text-warning text-[11px]">🔒 {t(lockKey as I18nKey)}</span>
        {canCode && (
          <div className="flex flex-wrap items-center gap-1.5">
            {p.price && (
              <span className="bg-accent/15 text-content max-w-full truncate rounded px-1.5 py-0.5 text-[11px] font-medium" title={t('pv2.buy.priceHint')}>
                🏷 {p.price}
              </span>
            )}
            {p.hasContact && (
              <Button variant="primary" className="!px-2.5 !py-0.5 !text-[11px]" onClick={() => usePluginMarketStore.getState().openBuy(s.id, p.id)}>
                {p.price ? `🛒 ${t('pv2.buy.buy')}` : `📩 ${t('pv2.buy.ask')}`}
              </Button>
            )}
            <Button className="!px-2 !py-0.5 !text-[11px]" onClick={() => usePluginMarketStore.getState().setCodeOpen(true)}>
              {t('pv2.code.submitShort')}
            </Button>
          </div>
        )}
      </div>
    )
  } else if (upToDate && needsReinstall)
    action = (
      <Button variant="primary" className="!px-2.5 !py-0.5 !text-[11px]" disabled={installing !== null} onClick={install}>
        {busy ? t('pv2.mk.installing') : t('pv2.mk.reinstall')}
      </Button>
    )
  else if (upToDate) action = <span className="text-success text-[11px]">✓ {t('pv2.mk.installed')}</span>
  else
    action = (
      <Button variant="primary" className="!px-2.5 !py-0.5 !text-[11px]" disabled={installing !== null} onClick={install}>
        {busy ? t('pv2.mk.installing') : p.installedVersion ? t('pv2.mk.update', { v: p.version }) : t('pv2.mk.install')}
      </Button>
    )

  return (
    <div className="border-edge bg-panel flex flex-col gap-1.5 rounded-lg border p-2.5">
      <div className="flex items-start gap-2">
        <span aria-hidden className="bg-hover grid size-8 shrink-0 place-items-center rounded-md text-base">
          🧩
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="text-content truncate text-xs font-medium">{p.name}</span>
            <span className="text-subtle shrink-0 text-[10px]">v{p.version}</span>
          </div>
          <div className="text-subtle truncate text-[10px]">
            {p.author ?? t('pv2.card.noAuthor')} · {Math.max(1, Math.round(p.size / 1024))} KB
          </div>
        </div>
        {p.restricted && (
          <span className="border-edge text-muted shrink-0 rounded border px-1.5 py-0.5 text-[10px]" title={t('pv2.mk.restrictedHint')}>
            🔒 {t('pv2.mk.restricted')}
          </span>
        )}
      </div>
      {p.description && <p className="text-muted line-clamp-2 text-[11px] leading-relaxed">{p.description}</p>}
      {p.permissions.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {p.permissions.map((perm) => (
            <span key={perm} className="bg-input text-subtle rounded px-1.5 py-0.5 text-[10px]" title={t(PERMISSION_META[perm].desc)}>
              {PERMISSION_META[perm].icon} {t(PERMISSION_META[perm].label)}
            </span>
          ))}
        </div>
      )}
      <div className="border-edge mt-auto flex min-h-7 items-center border-t pt-1.5">{action}</div>
    </div>
  )
}

// ── Hộp nhập mã / link nguồn ────────────────────────────────────────────────

export function CodeDialogHost() {
  const open = usePluginMarketStore((s) => s.codeOpen)
  return open ? <CodeDialog onClose={() => usePluginMarketStore.getState().setCodeOpen(false)} /> : null
}

function CodeDialog({ onClose }: { onClose: () => void }) {
  const t = useT()
  const machineCode = usePluginMarketStore((s) => s.market?.machineCode ?? null)
  // Selector trả đúng mảng đang có trong store (hoặc undefined); mặc định đặt ở ngoài
  const sources = usePluginMarketStore((s) => s.market?.sources) ?? NO_SOURCES
  const contacts = sources.filter((s) => s.contact !== null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!usePluginMarketStore.getState().market) void usePluginMarketStore.getState().load()
  }, [])

  const describe = (r: PluginV2CodeResult): { tone: 'ok' | 'error'; text: string } => {
    if (r.ok) return { tone: 'ok', text: r.kind === 'license' ? t('pv2.code.okLicense', { holder: r.holder ?? '' }) : t('pv2.code.okSource') }
    return { tone: 'error', text: t(`pv2.code.err.${r.error}` as I18nKey) }
  }

  const submit = async (): Promise<void> => {
    if (!text.trim() || busy) return
    setBusy(true)
    setResult(null)
    const r = await usePluginMarketStore.getState().addCode(text)
    setBusy(false)
    if (!r) return
    const d = describe(r)
    setResult(d)
    if (r.ok) {
      setText('')
      void usePluginsV2Store.getState().load()
    }
  }

  return (
    <Modal title={t('pv2.code.title')} onClose={onClose} closeOnBackdrop={false} width="w-[min(560px,92vw)]">
      <div className="space-y-3 text-xs">
        <section className="border-edge bg-input rounded-md border p-3">
          <div className="text-subtle mb-1 text-[11px]">{t('pv2.code.machine')}</div>
          {machineCode ? (
            <div className="flex items-center gap-2">
              <code className="text-content flex-1 font-mono text-base tracking-wider select-all">{machineCode}</code>
              <Button
                className="!px-2 !py-0.5 !text-[11px]"
                onClick={() => {
                  void navigator.clipboard.writeText(machineCode).then(() => {
                    setCopied(true)
                    setTimeout(() => setCopied(false), 1500)
                  })
                }}
              >
                {copied ? t('pv2.code.copied') : t('pv2.code.copy')}
              </Button>
            </div>
          ) : (
            <div className="text-warning text-[11px]">{t('pv2.code.noMachine')}</div>
          )}
          <p className="text-subtle mt-1.5 text-[11px] leading-relaxed">{t('pv2.code.machineHint')}</p>
        </section>

        {contacts.length > 0 && (
          <section className="space-y-1.5">
            <div className="text-content text-[11px] font-medium">{t('pv2.code.contactTitle')}</div>
            <ul className="space-y-1">
              {contacts.map((s) => (
                <li key={s.id} className="flex items-center gap-2 text-[11px]">
                  <span className="text-muted min-w-0 flex-1 truncate">{s.name}</span>
                  <Button className="!px-2 !py-0.5 !text-[11px]" onClick={() => usePluginMarketStore.getState().openBuy(s.id, null)}>
                    📩 {s.contact?.label ?? t('pv2.buy.contact')}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
          className="space-y-2"
        >
          <label className="text-content block text-[11px] font-medium" htmlFor="pv2-code-input">
            {t('pv2.code.label')}
          </label>
          <textarea
            id="pv2-code-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            spellCheck={false}
            autoComplete="off"
            className="ui-input border-edge-strong bg-input text-content focus:border-accent w-full resize-y rounded-md border px-2.5 py-1.5 font-mono text-[11px] break-all outline-none"
          />
          <p className="text-subtle text-[11px] leading-relaxed">{t('pv2.code.secret')}</p>
          {result && <div className={`rounded-md border px-3 py-2 text-[11px] ${result.tone === 'ok' ? 'border-success/40 bg-success/10 text-content' : 'border-danger/40 bg-danger/10 text-content'}`}>{result.text}</div>}
          <div className="flex justify-end gap-2">
            <Button type="button" onClick={onClose}>
              {t('common.close')}
            </Button>
            <Button type="submit" variant="primary" disabled={busy || !text.trim()}>
              {busy ? '…' : t('pv2.code.submit')}
            </Button>
          </div>
        </form>
      </div>
    </Modal>
  )
}

// ── Hộp "Mua" / "Xin mã" ────────────────────────────────────────────────────

export function BuyDialogHost() {
  const target = usePluginMarketStore((s) => s.buy)
  if (!target) return null
  return <BuyDialog key={`${target.sourceId}:${target.pluginId ?? ''}`} target={target} onClose={() => usePluginMarketStore.getState().closeBuy()} />
}

/** Nơi link dẫn tới, để câu hướng dẫn nói rõ: tên máy của trang, hoặc địa chỉ email. */
function whereOf(url: string): string {
  try {
    const u = new URL(url)
    return u.protocol === 'mailto:' ? decodeURIComponent(u.pathname) : u.hostname
  } catch {
    return url
  }
}

/**
 * Ba bước mua / xin mã + đúng link sẽ mở. Link do main dựng (xem trước), và main dựng LẠI lúc bấm
 * "Mở trang" từ danh mục đã kiểm chữ ký — trang này không gửi URL nào đi.
 */
function BuyDialog({ target, onClose }: { target: BuyTarget; onClose: () => void }) {
  const t = useT()
  const source = usePluginMarketStore((s) => s.market?.sources.find((x) => x.id === target.sourceId) ?? null)
  const plugin = target.pluginId === null ? null : (source?.plugins.find((p) => p.id === target.pluginId) ?? null)
  const [preview, setPreview] = useState<PluginV2ContactPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ tone: 'ok' | 'warning' | 'error'; text: string } | null>(null)

  useEffect(() => {
    let alive = true
    window.infra.pluginsV2
      .contactPreview(target.sourceId, target.pluginId)
      .then((p) => alive && setPreview(p))
      .catch(() => alive && setPreview({ ok: false, error: 'not-found' }))
    return () => {
      alive = false
    }
  }, [target.sourceId, target.pluginId])

  const ready = preview?.ok === true ? preview : null
  const isBuy = ready ? ready.kind === 'buy' : plugin?.price != null
  const name = plugin?.name ?? source?.name ?? ''
  const title = target.pluginId === null ? t('pv2.buy.titleSource', { name }) : isBuy ? t('pv2.buy.titleBuy', { name }) : t('pv2.buy.titleAsk', { name })
  const price = ready?.price ?? plugin?.price ?? null

  const open = async (): Promise<void> => {
    if (busy || !ready) return
    setBusy(true)
    setResult(null)
    try {
      const r = await window.infra.pluginsV2.openContact(target.sourceId, target.pluginId)
      if (r.ok) setResult(r.copied ? { tone: 'ok', text: t('pv2.buy.opened') } : { tone: 'warning', text: t('pv2.buy.openedNoCopy') })
      else setResult({ tone: 'error', text: t(`pv2.buy.err.${r.error}` as I18nKey, { detail: r.detail ?? '' }) })
    } catch {
      setResult({ tone: 'error', text: t('pv2.buy.err.open-failed', { detail: '' }) })
    } finally {
      setBusy(false)
    }
  }

  const resultCls =
    result?.tone === 'ok' ? 'border-success/40 bg-success/10' : result?.tone === 'warning' ? 'border-warning/40 bg-warning/10' : 'border-danger/40 bg-danger/10'

  return (
    <Modal title={title} onClose={onClose} width="w-[min(520px,92vw)]">
      <div className="space-y-3 text-xs" data-buy-dialog>
        {price && (
          <div className="flex items-center gap-2">
            <span className="bg-accent/15 text-content rounded px-2 py-0.5 text-[12px] font-medium" title={t('pv2.buy.priceHint')}>
              🏷 {t('pv2.buy.price', { price })}
            </span>
            {source && <span className="text-subtle truncate text-[11px]">{source.name}</span>}
          </div>
        )}
        {preview && !preview.ok ? (
          <Note tone="danger">{t(`pv2.buy.err.${preview.error}` as I18nKey, { detail: '' })}</Note>
        ) : (
          <>
            <ol className="text-content list-decimal space-y-1.5 pl-5 text-[12px] leading-relaxed">
              <li>{ready ? t(ready.scheme === 'mailto' ? 'pv2.buy.step1Mail' : 'pv2.buy.step1', { where: ready.label ? `${ready.label} · ${whereOf(ready.url)}` : whereOf(ready.url) }) : t('pv2.buy.loading')}</li>
              <li>
                {ready && !ready.machineCode ? (
                  <span className="text-warning">{t('pv2.buy.step2NoMachine')}</span>
                ) : (
                  t('pv2.buy.step2', { code: ready?.machineCode ?? '…' })
                )}
              </li>
              <li>{t('pv2.buy.step3')}</li>
            </ol>
            <section className="border-edge bg-input rounded-md border p-2.5">
              <div className="text-subtle mb-1 text-[11px]">{t('pv2.buy.url')}</div>
              <code className="text-content block font-mono text-[11px] break-all select-all" data-buy-url>
                {ready ? ready.url : t('pv2.buy.loading')}
              </code>
            </section>
          </>
        )}
        <p className="text-subtle text-[11px] leading-relaxed">{t('pv2.buy.note')}</p>
        {result && <div className={`text-content rounded-md border px-3 py-2 text-[11px] ${resultCls}`}>{result.text}</div>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>{t('common.close')}</Button>
          <Button
            onClick={() => {
              onClose()
              usePluginMarketStore.getState().setCodeOpen(true)
            }}
          >
            🔑 {t('pv2.code.submitShort')}
          </Button>
          <Button variant="primary" disabled={!ready || busy} onClick={() => void open()}>
            {busy ? '…' : `${t('pv2.buy.open')} ↗`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

// ── Hộp đăng nhập GitHub (device flow) ──────────────────────────────────────

export function GithubDialogHost() {
  const t = useT()
  const lang = useSettingsStore((s) => s.language)
  const flow = usePluginMarketStore((s) => s.github)
  const [copied, setCopied] = useState(false)
  if (!flow) return null
  const close = (): void => usePluginMarketStore.getState().githubCancel()
  return (
    <Modal title={t('pv2.gh.dialogTitle')} onClose={close} closeOnBackdrop={false} width="w-[min(440px,92vw)]">
      <div className="space-y-3 text-xs">
        <p className="text-content">{t('pv2.gh.step1')}</p>
        <div className="border-edge bg-input flex items-center justify-center gap-3 rounded-md border px-3 py-3">
          <code className="text-content font-mono text-2xl tracking-[0.2em] select-all">{flow.userCode}</code>
        </div>
        <div className="flex justify-center gap-2">
          <Button
            onClick={() => {
              void navigator.clipboard.writeText(flow.userCode).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              })
            }}
          >
            {copied ? t('pv2.code.copied') : t('pv2.gh.copy')}
          </Button>
          <Button variant="primary" onClick={() => window.infra.pluginsV2.githubOpen()}>
            {t('pv2.gh.open')} ↗
          </Button>
        </div>
        {flow.error ? (
          <div className="border-danger/40 bg-danger/10 text-content rounded-md border px-3 py-2 text-[11px]">{flow.error}</div>
        ) : (
          <p className="text-subtle text-center text-[11px]">
            {t('pv2.gh.waiting', { time: new Date(flow.expiresAt).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' }) })}
          </p>
        )}
        <p className="text-subtle text-[11px] leading-relaxed">{t('pv2.gh.note')}</p>
        <div className="flex justify-end">
          <Button onClick={close}>{flow.error ? t('common.close') : t('common.cancel')}</Button>
        </div>
      </div>
    </Modal>
  )
}

// ── Cập nhật ────────────────────────────────────────────────────────────────

export function UpdatesV2Tab() {
  const t = useT()
  const plugins = usePluginsV2Store((s) => s.overview?.plugins)
  const installing = usePluginMarketStore((s) => s.installing)
  const refreshing = usePluginMarketStore((s) => s.refreshing)
  const pending: PluginV2Dto[] = pluginsWithUpdates(plugins)

  const updateAll = async (): Promise<void> => {
    for (const p of pending) await usePluginMarketStore.getState().install(p.origin!.sourceId, p.id)
  }

  return (
    <div className="mx-auto max-w-2xl space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-content text-sm font-semibold">{pending.length ? t('pv2.updates.title', { n: pending.length }) : t('pv2.updates.emptyTitle')}</h3>
        <div className="ml-auto flex gap-2">
          <Button className="!px-2.5 !py-1 !text-xs" disabled={refreshing} onClick={() => void usePluginMarketStore.getState().refresh()}>
            {refreshing ? '…' : '↻'} {t('pv2.updates.check')}
          </Button>
          {pending.length > 1 && (
            <Button variant="primary" className="!px-2.5 !py-1 !text-xs" disabled={installing !== null} onClick={() => void updateAll()}>
              {t('pv2.updates.all')}
            </Button>
          )}
        </div>
      </div>
      {pending.length === 0 ? (
        <p className="text-subtle">{t('pv2.updates.none')}</p>
      ) : (
        <ul className="space-y-2">
          {pending.map((p) => (
            <li key={p.id} className="ui-card border-edge bg-panel flex items-center gap-3 rounded-lg border px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className="text-content truncate font-medium">{p.name}</div>
                <div className="text-subtle text-[11px]">
                  v{p.version} → v{p.origin!.update} · {p.origin!.sourceName}
                </div>
              </div>
              <Button variant="primary" className="!px-2.5 !py-0.5 !text-[11px]" disabled={installing !== null} onClick={() => void usePluginMarketStore.getState().install(p.origin!.sourceId, p.id)}>
                {installing === `${p.origin!.sourceId}:${p.id}` ? t('pv2.mk.installing') : t('pv2.mk.update', { v: p.origin!.update! })}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Note tone="muted">{t('pv2.updates.emptyBody')}</Note>
    </div>
  )
}
