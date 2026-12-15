import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { normalizeKeyLabel, shortFingerprint, SSH_KEY_LABEL_MAX, type SshKeyAlgorithm, type SshKeyDto } from '@infra/shared'
import { useDataStore } from '../stores/data'
import { useSettingsStore } from '../stores/settings'
import { useToastsStore } from '../stores/toasts'
import { Button, ConfirmModal, Field, ModalOrPanel, TextArea, TextInput } from './ui'
import { RevealSecretModal } from './RevealSecretModal'
import { KeysTopology } from './KeysTopology'
import { useT } from '../i18n'

const LOCALES = { vi: 'vi-VN', en: 'en-US', ja: 'ja-JP' } as const
/** File key lớn hơn mức này chắc chắn không phải private key — không đọc vào ô. */
const KEY_FILE_MAX = 64 * 1024

type Tab = 'list' | 'generate' | 'import'

/**
 * Quản lý SSH key — popup, hoặc `embedded` để nhúng vào vùng chính (theme Navigator → mục Keys).
 *
 * Mỗi key một thẻ (loại, nguồn, lúc thêm, số host dùng, fingerprint rút gọn), khối chi tiết của key
 * đang chọn ở dưới. Fingerprint / độ dài / ghi chú do main tính từ PUBLIC key; private key và
 * passphrase không bao giờ sang renderer — xem lại passphrase đi đường riêng (`RevealSecretModal`,
 * bắt nhập lại master password).
 */
export function KeysModal({ onClose, embedded }: { onClose?: () => void; embedded?: boolean }) {
  const t = useT()
  const locale = LOCALES[useSettingsStore((s) => s.language)]
  const keys = useDataStore((s) => s.keys)
  const hosts = useDataStore((s) => s.hosts)
  const generateKey = useDataStore((s) => s.generateKey)
  const importKey = useDataStore((s) => s.importKey)
  const deleteKey = useDataStore((s) => s.deleteKey)
  const renameKey = useDataStore((s) => s.renameKey)
  const push = useToastsStore((s) => s.push)

  const [tab, setTab] = useState<Tab>('list')
  const [selId, setSelId] = useState<string | null>(null)
  const [label, setLabel] = useState('')
  const [algorithm, setAlgorithm] = useState<SshKeyAlgorithm>('ed25519')
  const [privateKey, setPrivateKey] = useState('')
  const [passphrase, setPassphrase] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<SshKeyDto | null>(null)
  /** Key đang mở hộp thoại xem lại passphrase (hộp thoại tự bắt nhập lại master password). */
  const [revealing, setRevealing] = useState<{ id: string; label: string } | null>(null)
  const [genMenu, setGenMenu] = useState(false)
  const genBtn = useRef<HTMLDivElement | null>(null)

  const selected = keys.find((k) => k.id === selId) ?? keys[0] ?? null
  const usedBy = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const h of hosts) if (h.keyId) map.set(h.keyId, [...(map.get(h.keyId) ?? []), h.label])
    return map
  }, [hosts])
  /** Host SSH không gắn key nào lưu trong app (mật khẩu, agent, secret…) — để sơ đồ không bị đọc nhầm. */
  const otherAuth = hosts.filter((host) => host.protocol === 'ssh' && !host.keyId).length

  useEffect(() => {
    if (!genMenu) return
    const close = (): void => setGenMenu(false)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [genMenu])

  const go = (next: Tab, algo?: SshKeyAlgorithm): void => {
    setTab(next)
    setFormError(null)
    setGenMenu(false)
    if (algo) setAlgorithm(algo)
    if (next === 'list') {
      setLabel('')
      setPrivateKey('')
      setPassphrase('')
    }
  }

  const copy = (text: string, msg: string): void => {
    void navigator.clipboard.writeText(text).then(
      () => push(msg, 'info'),
      () => push(t('sk.copyFail'))
    )
  }

  const saveRename = async (): Promise<void> => {
    if (!editing) return
    const next = normalizeKeyLabel(editing.value)
    if (!next) return push(t('sk.errLabel'))
    const cur = keys.find((k) => k.id === editing.id)
    if (cur && cur.label === next) return setEditing(null)
    const ok = await renameKey(editing.id, next)
    if (ok) setEditing(null)
  }

  const submitGenerate = async (): Promise<void> => {
    const name = normalizeKeyLabel(label)
    if (!name) return setFormError(t('sk.errLabel'))
    setBusy(true)
    const key = await generateKey(name, algorithm)
    setBusy(false)
    if (key) {
      setSelId(key.id)
      go('list')
      push(t('sk.generated', { label: key.label }), 'info')
    }
  }

  const submitImport = async (): Promise<void> => {
    const name = normalizeKeyLabel(label)
    if (!name) return setFormError(t('sk.errLabel'))
    if (!privateKey.trim()) return setFormError(t('sk.errPrivate'))
    setBusy(true)
    const key = await importKey({ label: name, privateKey, passphrase: passphrase || undefined })
    setBusy(false)
    if (key) {
      setSelId(key.id)
      go('list')
      push(t('sk.imported', { label: key.label }), 'info')
    }
  }

  const readKeyFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    if (file.size > KEY_FILE_MAX) return setFormError(t('sk.errFile'))
    setPrivateKey(await file.text())
    if (!label.trim()) setLabel(file.name.replace(/\.(pem|ppk|key)$/i, ''))
    setFormError(null)
  }

  const header = (
    <div className="flex min-w-0 items-center gap-3.5">
      <span className="sk-hero flex size-12 shrink-0 items-center justify-center rounded-xl">
        <Icon name="key" size={26} />
      </span>
      <div className="min-w-0">
        <div className="text-content text-lg leading-tight font-semibold">{t('sk.title')}</div>
        <div className="text-muted truncate text-xs">{t('sk.subtitle')}</div>
      </div>
    </div>
  )

  const tabs = (
    <div className="sk-tabs mb-3 grid grid-cols-3 gap-1 p-1" role="tablist">
      {(
        [
          ['list', 'layers', t('sk.tabList', { n: keys.length })],
          ['generate', 'sparkle', t('sk.tabGenerate')],
          ['import', 'upload', t('sk.tabImport')]
        ] as const
      ).map(([k, icon, text]) => (
        <button key={k} type="button" role="tab" aria-selected={tab === k} className="sk-tab flex min-w-0 cursor-pointer items-center justify-center gap-2 px-2 py-2 text-xs font-medium" onClick={() => go(k)}>
          <Icon name={icon} size={15} />
          <span className="truncate">{text}</span>
        </button>
      ))}
    </div>
  )

  const genMenuNode =
    genMenu &&
    genBtn.current &&
    createPortal(
      (() => {
        const r = genBtn.current.getBoundingClientRect()
        return (
          <div
            role="menu"
            className="ui-menu border-edge bg-elevated fixed z-[90] w-64 rounded border p-1 shadow-xl"
            style={{ bottom: window.innerHeight - r.top + 6, left: Math.max(8, r.right - 256) }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {(['ed25519', 'rsa'] as const).map((a) => (
              <button key={a} type="button" role="menuitem" className="hover:bg-hover flex w-full cursor-pointer flex-col items-start rounded px-2.5 py-1.5 text-left" onClick={() => go('generate', a)}>
                <span className="text-content text-xs font-medium">{t(a === 'rsa' ? 'sk.algoRsa' : 'sk.algoEd')}</span>
                <span className="text-subtle text-[11px]">{t(a === 'rsa' ? 'sk.algoRsaHint' : 'sk.algoEdHint')}</span>
              </button>
            ))}
          </div>
        )
      })(),
      document.body
    )

  const footer =
    tab === 'list' ? (
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" onClick={() => go('import')}>
          <span className="inline-flex items-center gap-1.5">
            <Icon name="download" size={15} />
            {t('sk.importBtn')}
          </span>
        </Button>
        <div ref={genBtn} className="sk-split inline-flex">
          <Button type="button" variant="primary" className="!rounded-r-none" onClick={() => go('generate', 'ed25519')}>
            <span className="inline-flex items-center gap-1.5">
              <Icon name="plus" size={15} />
              {t('sk.generateBtn')}
            </span>
          </Button>
          <Button
            type="button"
            variant="primary"
            className="sk-split-caret !rounded-l-none !px-2"
            aria-haspopup="menu"
            aria-expanded={genMenu}
            title={t('sk.algoPick')}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={() => setGenMenu((v) => !v)}
          >
            <Icon name="chevron" size={14} />
          </Button>
        </div>
        {genMenuNode}
      </div>
    ) : (
      <div className="flex items-center justify-end gap-2">
        <Button type="button" onClick={() => go('list')}>
          {t('sk.back')}
        </Button>
        <Button type="submit" form={tab === 'generate' ? 'sk-generate' : 'sk-import'} variant="primary" disabled={busy}>
          {busy ? (tab === 'generate' ? t('sk.generating') : t('sk.importing')) : tab === 'generate' ? t('sk.generateSubmit') : t('sk.importSubmit')}
        </Button>
      </div>
    )

  return (
    <ModalOrPanel embedded={embedded} title={t('sk.title')} onClose={onClose} header={embedded ? undefined : header} footer={footer} width="w-[min(880px,92vw)]" closeOnBackdrop={tab === 'list'}>
      <div className="@container sk-root">
        {tabs}

        {tab === 'list' && (
          <>
            {keys.length === 0 ? (
              <div className="sk-empty flex flex-col items-center gap-2 rounded-xl px-6 py-10 text-center">
                <span className="sk-hero flex size-14 items-center justify-center rounded-2xl">
                  <Icon name="key" size={28} />
                </span>
                <div className="text-content text-sm font-medium">{t('keys.none')}</div>
                <p className="text-muted max-w-md text-xs leading-relaxed">{t('sk.emptyHint')}</p>
              </div>
            ) : (
              <>
                <div className={`grid gap-2 ${embedded ? '' : 'max-h-[min(40vh,340px)] overflow-y-auto pr-1'}`}>
                  {keys.map((k) => (
                    <KeyCard
                      key={k.id}
                      k={k}
                      selected={selected?.id === k.id}
                      used={usedBy.get(k.id)?.length ?? 0}
                      locale={locale}
                      editing={editing?.id === k.id ? editing.value : null}
                      onEditChange={(value) => setEditing({ id: k.id, value })}
                      onEditSave={() => void saveRename()}
                      onEditCancel={() => setEditing(null)}
                      onSelect={() => setSelId(k.id)}
                      actions={cardActions(k)}
                    />
                  ))}
                </div>
                {selected && <KeyDetail k={selected} hostsUsing={usedBy.get(selected.id) ?? []} locale={locale} onCopy={copy} />}
                {/* Nhúng ở vùng rộng: thêm sơ đồ key → host bên dưới. Thẻ ở trên đã có nút thao tác,
                    nên sơ đồ chỉ để nhìn quan hệ, không lặp lại các nút. */}
                {embedded && (
                  <div className="mt-3 hidden @4xl:block">
                    <KeysTopology keys={keys} hosts={hosts} renderActions={() => null} />
                    {otherAuth > 0 && <p className="text-subtle mt-1.5 text-[10px] leading-relaxed">{t('keys.otherAuth', { n: otherAuth })}</p>}
                  </div>
                )}
              </>
            )}
          </>
        )}

        {tab === 'generate' && (
          <form
            id="sk-generate"
            onSubmit={(e) => {
              e.preventDefault()
              void submitGenerate()
            }}
          >
            <Field label={t('sk.label')}>
              <TextInput autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('sk.labelPh')} maxLength={SSH_KEY_LABEL_MAX} />
            </Field>
            <span className="text-muted mb-1 block text-[11px] font-medium tracking-wide uppercase">{t('sk.algo')}</span>
            <div className="mb-3 grid gap-2 @lg:grid-cols-2" role="radiogroup">
              {(['ed25519', 'rsa'] as const).map((a) => (
                <button key={a} type="button" role="radio" aria-checked={algorithm === a} className="sk-choice flex cursor-pointer items-start gap-2.5 rounded-lg p-3 text-left" onClick={() => setAlgorithm(a)}>
                  <span className="sk-radio mt-0.5 size-3.5 shrink-0 rounded-full" />
                  <span className="min-w-0">
                    <span className="text-content block text-sm font-medium">{t(a === 'rsa' ? 'sk.algoRsa' : 'sk.algoEd')}</span>
                    <span className="text-muted block text-[11px] leading-relaxed">{t(a === 'rsa' ? 'sk.algoRsaHint' : 'sk.algoEdHint')}</span>
                  </span>
                </button>
              ))}
            </div>
            <p className="text-subtle text-[11px] leading-relaxed">{t('sk.generateNote')}</p>
            {formError && <p className="text-danger mt-2 text-xs">{formError}</p>}
          </form>
        )}

        {tab === 'import' && (
          <form
            id="sk-import"
            onSubmit={(e) => {
              e.preventDefault()
              void submitImport()
            }}
          >
            <Field label={t('sk.label')}>
              <TextInput autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('sk.labelPh')} maxLength={SSH_KEY_LABEL_MAX} />
            </Field>
            <Field label={t('sk.private')}>
              <div
                className="sk-drop relative"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  void readKeyFile(e.dataTransfer.files[0])
                }}
              >
                <TextArea rows={6} value={privateKey} onChange={(e) => setPrivateKey(e.target.value)} placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" spellCheck={false} />
              </div>
            </Field>
            <p className="text-subtle -mt-1.5 mb-2.5 text-[11px] leading-relaxed">{t('sk.privateHint')}</p>
            <Field label={t('sk.passphrase')}>
              <TextInput type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="off" />
            </Field>
            <p className="text-subtle text-[11px] leading-relaxed">{t('sk.importNote')}</p>
            {formError && <p className="text-danger mt-2 text-xs">{formError}</p>}
          </form>
        )}
      </div>

      {confirmDelete && (
        <ConfirmModal
          title={t('sk.deleteTitle')}
          message={
            <>
              {t('sk.deleteMsg', { label: confirmDelete.label })}
              {(usedBy.get(confirmDelete.id)?.length ?? 0) > 0 && <span className="text-danger mt-1 block">{t('keys.deleteUsed', { n: usedBy.get(confirmDelete.id)!.length })}</span>}
            </>
          }
          onConfirm={() => {
            void deleteKey(confirmDelete.id)
            if (selId === confirmDelete.id) setSelId(null)
            setConfirmDelete(null)
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
      {revealing && <RevealSecretModal kind="key-passphrase" id={revealing.id} title={revealing.label} onClose={() => setRevealing(null)} />}
    </ModalOrPanel>
  )

  function cardActions(k: SshKeyDto): ReactNode {
    return (
      <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="sk-btn flex h-8 cursor-pointer items-center gap-1.5 px-2.5 text-xs" title={t('sk.copyPub')} onClick={() => copy(k.publicKey, t('keys.copiedPub'))}>
          <Icon name="copy" size={14} />
          <span className="hidden @4xl:inline">{t('sk.copyPub')}</span>
        </button>
        {/* Chỉ có ý nghĩa khi key thật sự có passphrase — bấm vào phải nhập lại master password */}
        {k.hasPassphrase && (
          <button type="button" className="sk-btn flex size-8 cursor-pointer items-center justify-center" title={t('sk.revealPass')} onClick={() => setRevealing({ id: k.id, label: k.label })}>
            <Icon name="eye" size={15} />
          </button>
        )}
        <button type="button" className="sk-btn flex size-8 cursor-pointer items-center justify-center" title={t('sk.rename')} onClick={() => {
            setSelId(k.id)
            setEditing({ id: k.id, value: k.label })
          }}>
          <Icon name="pencil" size={14} />
        </button>
        <button type="button" className="sk-btn sk-btn-danger flex size-8 cursor-pointer items-center justify-center" title={t('common.delete')} onClick={() => setConfirmDelete(k)}>
          <Icon name="trash" size={15} />
        </button>
      </div>
    )
  }
}

function fmtAgo(ts: number, locale: string): string {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const sec = Math.round((ts - Date.now()) / 1000)
  const abs = Math.abs(sec)
  if (abs < 60) return rtf.format(sec, 'second')
  if (abs < 3600) return rtf.format(Math.round(sec / 60), 'minute')
  if (abs < 86_400) return rtf.format(Math.round(sec / 3600), 'hour')
  if (abs < 86_400 * 60) return rtf.format(Math.round(sec / 86_400), 'day')
  return rtf.format(Math.round(sec / (86_400 * 30)), 'month')
}

/** Màu theo thuật toán: ed25519 tím (màu nhấn), RSA xanh, ECDSA/khác lục lam. */
function algoTone(keyType: string): string {
  if (keyType.includes('ed25519')) return 'var(--c-accent)'
  if (keyType.includes('rsa')) return 'var(--tone-blue)'
  return 'var(--tone-cyan)'
}

function KeyCard({
  k,
  selected,
  used,
  locale,
  editing,
  onEditChange,
  onEditSave,
  onEditCancel,
  onSelect,
  actions
}: {
  readonly k: SshKeyDto
  readonly selected: boolean
  readonly used: number
  readonly locale: string
  readonly editing: string | null
  readonly onEditChange: (value: string) => void
  readonly onEditSave: () => void
  readonly onEditCancel: () => void
  readonly onSelect: () => void
  readonly actions: ReactNode
}) {
  const t = useT()
  return (
    <div
      role="button"
      tabIndex={0}
      aria-selected={selected}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      className="sk-card flex min-w-0 cursor-pointer items-center gap-3 rounded-xl p-3"
      style={{ '--tone': algoTone(k.keyType) } as CSSProperties}
    >
      <span className="sk-card-icon flex size-11 shrink-0 items-center justify-center rounded-lg">
        <Icon name="key" size={22} />
      </span>
      <div className="min-w-0 flex-1 @2xl:w-40 @2xl:flex-none @4xl:w-52">
        {editing !== null ? (
          <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              value={editing}
              maxLength={SSH_KEY_LABEL_MAX}
              aria-label={t('sk.rename')}
              onChange={(e) => onEditChange(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === 'Enter') onEditSave()
                if (e.key === 'Escape') onEditCancel()
              }}
              className="ui-field border-accent bg-input text-content min-w-0 flex-1 rounded border px-2 py-1 text-sm outline-none"
            />
            <button type="button" className="sk-btn flex size-7 cursor-pointer items-center justify-center" title={t('common.save')} onClick={onEditSave}>
              <Icon name="check" size={14} />
            </button>
            <button type="button" className="sk-btn flex size-7 cursor-pointer items-center justify-center" title={t('common.cancel')} onClick={onEditCancel}>
              <Icon name="x" size={13} />
            </button>
          </div>
        ) : (
          <div className="text-content truncate text-[15px] font-semibold" title={k.label}>
            {k.label}
          </div>
        )}
        <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="sk-chip px-2 py-px font-mono text-[11px]">{k.keyType}</span>
          {k.hasPassphrase && (
            <span className="sk-chip-plain inline-flex items-center gap-1 px-1.5 py-px text-[10.5px]" title={t('sk.hasPass')}>
              <Icon name="lock" size={11} />
              {t('sk.passShort')}
            </span>
          )}
        </div>
      </div>
      <div className="hidden min-w-0 flex-1 grid-cols-[1fr_1fr_1fr_1.35fr] @2xl:grid">
        <Meta icon={k.source === 'generated' ? 'sparkle' : 'link'} text={t(k.source === 'generated' ? 'sk.srcGenerated' : 'sk.srcImported')} />
        <Meta icon="clock" text={fmtAgo(k.createdAt, locale)} title={new Date(k.createdAt).toLocaleString(locale)} />
        <Meta icon="server" text={used === 0 ? t('keys.unused') : t('keys.usedBy', { n: used })} warn={used === 0} />
        <Meta icon="fingerprint" text={k.fingerprint ? shortFingerprint(k.fingerprint) : '—'} mono title={k.fingerprint ?? undefined} />
      </div>
      {actions}
    </div>
  )
}

function Meta({ icon, text, title, mono, warn }: { readonly icon: IconName; readonly text: string; readonly title?: string; readonly mono?: boolean; readonly warn?: boolean }) {
  return (
    <div className="sk-meta flex min-w-0 flex-col items-center gap-1 px-1.5 text-center" title={title ?? text}>
      <span className={warn ? 'text-warning' : 'sk-meta-icon'}>
        <Icon name={icon} size={17} />
      </span>
      <span className={`max-w-full truncate text-[11.5px] ${warn ? 'text-warning' : 'text-muted'} ${mono ? 'font-mono' : ''}`}>{text}</span>
    </div>
  )
}

function KeyDetail({
  k,
  hostsUsing,
  locale,
  onCopy
}: {
  readonly k: SshKeyDto
  readonly hostsUsing: readonly string[]
  readonly locale: string
  readonly onCopy: (text: string, msg: string) => void
}) {
  const t = useT()
  const row = (icon: IconName, key: string, value: ReactNode): ReactNode => (
    <div className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)] items-start gap-3 py-1.5">
      <dt className="text-muted flex items-center gap-2 text-xs">
        <span className="sk-meta-icon shrink-0">
          <Icon name={icon} size={15} />
        </span>
        {key}
      </dt>
      <dd className="text-content min-w-0 text-[13px] break-all">{value}</dd>
    </div>
  )
  return (
    <div className="sk-detail relative mt-3 overflow-hidden rounded-xl px-4 py-3" style={{ '--tone': algoTone(k.keyType) } as CSSProperties}>
      <span className="sk-watermark pointer-events-none absolute -right-3 -bottom-6 hidden @xl:block" aria-hidden>
        <Icon name="fingerprint" size={150} stroke={1.1} />
      </span>
      <dl className="relative">
        {row('type', t('sk.dType'), <span className="font-mono">{k.keyType}</span>)}
        {row('bits', t('sk.dBits'), k.bits ?? '—')}
        {row(
          'fingerprint',
          t('sk.dFingerprint'),
          k.fingerprint ? (
            <span className="inline-flex max-w-full items-center gap-1.5">
              <span className="font-mono">{k.fingerprint}</span>
              <button type="button" className="text-subtle hover:text-content shrink-0 cursor-pointer" title={t('sk.copyFp')} onClick={() => onCopy(k.fingerprint!, t('sk.copiedFp'))}>
                <Icon name="copy" size={13} />
              </button>
            </span>
          ) : (
            '—'
          )
        )}
        {row('note', t('sk.dComment'), k.comment || <span className="text-subtle">—</span>)}
        {row('lock', t('sk.dPass'), k.hasPassphrase ? t('sk.passYes') : t('sk.passNo'))}
        {row(k.source === 'generated' ? 'sparkle' : 'link', t('sk.dSource'), `${t(k.source === 'generated' ? 'sk.srcGenerated' : 'sk.srcImported')} · ${new Date(k.createdAt).toLocaleString(locale)}`)}
        {row(
          'server',
          t('sk.dHosts'),
          hostsUsing.length === 0 ? (
            <span className="text-warning">{t('keys.unused')}</span>
          ) : (
            <span className="flex flex-wrap gap-1">
              {hostsUsing.slice(0, 10).map((h) => (
                <span key={h} className="sk-chip-plain px-1.5 py-px text-[11px]">
                  {h}
                </span>
              ))}
              {hostsUsing.length > 10 && <span className="text-subtle text-[11px]">+{hostsUsing.length - 10}</span>}
            </span>
          )
        )}
      </dl>
    </div>
  )
}

type IconName =
  | 'key'
  | 'layers'
  | 'sparkle'
  | 'upload'
  | 'download'
  | 'plus'
  | 'chevron'
  | 'copy'
  | 'pencil'
  | 'trash'
  | 'eye'
  | 'link'
  | 'clock'
  | 'server'
  | 'fingerprint'
  | 'lock'
  | 'check'
  | 'x'
  | 'type'
  | 'bits'
  | 'note'

/** Icon nét 24×24 theo màu chữ — bộ riêng của hộp này (bộ DIcon của Docker thiếu chìa khoá, vân tay). */
function Icon({ name, size = 16, stroke = 1.7 }: { readonly name: IconName; readonly size?: number; readonly stroke?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className="shrink-0" aria-hidden fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round">
      {name === 'key' && (
        <>
          <circle cx="8" cy="15" r="4.5" />
          <path d="m11.3 11.7 8.2-8.2M16.5 6.5l2.5 2.5M14 9l2 2" />
        </>
      )}
      {name === 'layers' && <path d="m12 3 9 4.5-9 4.5-9-4.5ZM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5" />}
      {name === 'sparkle' && <path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18" />}
      {name === 'upload' && <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8ZM14 3v5h5M12 17v-6M9.5 13.5 12 11l2.5 2.5" />}
      {name === 'download' && <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" />}
      {name === 'plus' && <path d="M12 5v14M5 12h14" />}
      {name === 'chevron' && <path d="m6 9 6 6 6-6" />}
      {name === 'copy' && (
        <>
          <rect x="8" y="8" width="12" height="12" rx="2" />
          <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
        </>
      )}
      {name === 'pencil' && <path d="M4 20h4L19 9l-4-4L4 16ZM13.5 6.5l4 4" />}
      {name === 'trash' && <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />}
      {name === 'eye' && (
        <>
          <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
      {name === 'link' && <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />}
      {name === 'clock' && (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 2" />
        </>
      )}
      {name === 'server' && (
        <>
          <rect x="4" y="4" width="16" height="7" rx="1.5" />
          <rect x="4" y="13" width="16" height="7" rx="1.5" />
          <path d="M8 7.5h.01M8 16.5h.01" />
        </>
      )}
      {name === 'fingerprint' && (
        <path d="M12 11v3c0 2.5-.8 4.6-2 6.5M8.5 12a3.5 3.5 0 0 1 7 0v2c0 2-.4 3.8-1.2 5.4M5.5 15.5c.3-1.2.5-2.3.5-3.5a6 6 0 0 1 9.5-4.9M18 9.5c.3.8.5 1.6.5 2.5v2c0 1.1-.1 2.2-.3 3.2M3.8 10A8.5 8.5 0 0 1 17 5.3M7 19.5c.6-1 1-2.1 1.3-3.3" />
      )}
      {name === 'lock' && (
        <>
          <rect x="5" y="10.5" width="14" height="10" rx="2" />
          <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
        </>
      )}
      {name === 'check' && <path d="m5 12.5 4.5 4.5L19 7.5" />}
      {name === 'x' && <path d="M6 6l12 12M18 6 6 18" />}
      {name === 'type' && (
        <>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M8.5 9h7M12 9v7" />
        </>
      )}
      {name === 'bits' && <path d="M4 8h3v8M4 16h6M14 8h4a2 2 0 0 1 0 4h-4V8ZM14 12h4.5a2 2 0 0 1 0 4H14v-4" />}
      {name === 'note' && <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8ZM14 3v5h5M9 13h6M9 17h4" />}
    </svg>
  )
}
