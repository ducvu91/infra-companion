import { useState } from 'react'
import {
  KNOWN_HOST_KEY_TYPES,
  formatHostPattern,
  hostKeyFile,
  keyTypeInfo,
  parseKeygenLine,
  validateKnownHostInput,
  type KnownHostDto,
  type KnownHostInputError
} from '@infra/shared'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { Button, ConfirmModal, Field, TextInput } from '../ui'
import { KhCopy, KhIcon } from './khParts'

const ERR: Record<KnownHostInputError, I18nKey> = {
  host: 'kh.errHost',
  port: 'kh.errPort',
  keyType: 'kh.errKeyType',
  fingerprint: 'kh.errFp'
}

/**
 * Thêm tay một fingerprint đã đối chiếu NGOÀI LUỒNG (console của nhà cung cấp, người quản trị gửi
 * qua kênh khác) — để lần nối đầu không phải tin mù. Dán thẳng dòng `ssh-keygen -lf` là đủ.
 * Đè lên mục đã có cùng host + loại key mà khác fingerprint thì hỏi lại (đó là ĐỔI key).
 */
export function KhAddForm({
  entries,
  onAdd,
  onCopied,
  onDone
}: {
  readonly entries: readonly KnownHostDto[]
  readonly onAdd: (input: { host: string; port: number; keyType: string; fingerprint: string }) => Promise<void>
  readonly onCopied: (what: string) => void
  readonly onDone: () => void
}) {
  const t = useT()
  const [host, setHost] = useState('')
  const [port, setPort] = useState('22')
  const [line, setLine] = useState('')
  const [keyType, setKeyType] = useState<string>('ssh-ed25519')
  const [fingerprint, setFingerprint] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirmReplace, setConfirmReplace] = useState<{ input: { host: string; port: number; keyType: string; fingerprint: string }; old: string } | null>(null)

  const parsed = line.trim() ? parseKeygenLine(line) : null
  const onLine = (v: string): void => {
    setLine(v)
    const p = v.trim() ? parseKeygenLine(v) : null
    if (p) {
      setKeyType(p.keyType)
      setFingerprint(p.fingerprint)
    }
  }

  const submit = async (force = false): Promise<void> => {
    setError(null)
    const v = validateKnownHostInput({ host, port: Number(port), keyType, fingerprint })
    if (!v.ok) return setError(t(ERR[v.error]))
    const input = { host: v.host, port: v.port, keyType: v.keyType, fingerprint: v.fingerprint }
    const existing = entries.find((e) => e.hostPattern === formatHostPattern(v.host, v.port) && e.keyType === v.keyType)
    if (existing && existing.fingerprintSha256 === v.fingerprint) return setError(t('kh.addSame'))
    if (existing && !force) return setConfirmReplace({ input, old: existing.fingerprintSha256 })
    setBusy(true)
    try {
      await onAdd(input)
      setHost('')
      setLine('')
      setFingerprint('')
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const cmd = `ssh-keygen -lf ${hostKeyFile(keyType)}`
  return (
    <div className="grid gap-4 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <form
        className="ui-card min-w-0 p-4"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <div className="text-content mb-3 flex items-center gap-2 text-sm font-semibold">
          <KhIcon name="plus" size={16} className="text-accent-fg" />
          {t('kh.addTitle')}
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-x-3">
          <Field label={t('kh.addHost')}>
            <TextInput value={host} onChange={(e) => setHost(e.target.value)} placeholder="app-01.example.net" className="!font-mono" autoFocus />
          </Field>
          <Field label={t('kh.addPort')}>
            <TextInput value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" placeholder="22" />
          </Field>
        </div>
        <Field label={t('kh.addLine')}>
          <TextInput value={line} onChange={(e) => onLine(e.target.value)} placeholder={t('kh.addLinePh')} className="!font-mono !text-xs" />
        </Field>
        {line.trim() && (
          <p className={`-mt-1.5 mb-2.5 text-[11px] ${parsed ? 'text-success' : 'text-warning'}`}>
            {parsed ? t('kh.addParsed', { algo: keyTypeInfo(parsed.keyType).label, bits: parsed.bits }) : t('kh.addUnparsed')}
          </p>
        )}
        <div className="mb-2.5">
          <span className="text-muted mb-1 block text-[11px] font-medium tracking-wide uppercase">{t('kh.algo')}</span>
          <div className="kh-seg inline-flex flex-wrap p-0.5" role="radiogroup">
            {KNOWN_HOST_KEY_TYPES.map((k) => (
              <button key={k} type="button" role="radio" aria-checked={keyType === k} className="kh-seg-btn cursor-pointer px-2.5 py-1 text-xs" onClick={() => setKeyType(k)}>
                {keyTypeInfo(k).label}
              </button>
            ))}
          </div>
        </div>
        <Field label="Fingerprint (SHA256)">
          <TextInput value={fingerprint} onChange={(e) => setFingerprint(e.target.value)} placeholder="SHA256:…" className="!font-mono !text-xs" />
        </Field>
        {error && <p className="text-danger mb-3 text-xs">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onDone}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {t('kh.addSave')}
          </Button>
        </div>
      </form>

      <div className="kh-panel min-w-0 rounded-lg p-4 text-xs leading-relaxed">
        <div className="text-content mb-2 flex items-center gap-1.5 font-medium">
          <KhIcon name="info" size={14} className="text-accent-fg" />
          {t('kh.addHowTitle')}
        </div>
        <p className="text-muted mb-2">{t('kh.addHow1')}</p>
        <div className="mb-2 flex items-center gap-1.5">
          <code className="text-content bg-input min-w-0 flex-1 rounded break-all px-2 py-1 font-mono text-[11px]">{cmd}</code>
          <KhCopy text={cmd} title={t('kh.copyCmd')} onCopied={() => onCopied(t('kh.copiedCmd'))} />
        </div>
        <p className="text-muted mb-2">{t('kh.addHow2')}</p>
        <p className="text-warning">{t('kh.addHow3')}</p>
      </div>

      {confirmReplace && (
        <ConfirmModal
          title={t('kh.replaceTitle')}
          message={
            <div className="grid gap-2">
              <p>{t('kh.replaceMsg', { host: formatHostPattern(confirmReplace.input.host, confirmReplace.input.port) })}</p>
              <div className="text-subtle font-mono text-[11px] break-all">− {confirmReplace.old}</div>
              <div className="font-mono text-[11px] break-all">+ {confirmReplace.input.fingerprint}</div>
            </div>
          }
          confirmLabel={t('kh.replaceOk')}
          onConfirm={() => {
            setConfirmReplace(null)
            void submit(true)
          }}
          onCancel={() => setConfirmReplace(null)}
        />
      )}
    </div>
  )
}
