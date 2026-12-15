import { hostKeyFile, keyTypeInfo, type KnownHostRow } from '@infra/shared'
import { useT } from '../../i18n'
import { KhCopy, KhIcon, KhRow, KhStatus, STATUS_LABEL } from './khParts'

/** Cột phải: mọi thứ về MỘT fingerprint, kèm lệnh đối chiếu trên server (chỉ chép, không tự chạy). */
export function KhDetail({
  row,
  locale,
  onCopied,
  onForget
}: {
  readonly row: KnownHostRow | null
  readonly locale: string
  readonly onCopied: (what: string) => void
  readonly onForget: (row: KnownHostRow) => void
}) {
  const t = useT()
  if (!row) {
    return (
      <div className="ui-card kh-detail text-subtle flex min-h-40 flex-col items-center justify-center gap-2 p-6 text-center text-xs">
        <KhIcon name="fingerprint" size={28} />
        {t('kh.pick')}
      </div>
    )
  }
  const info = keyTypeInfo(row.keyType)
  const date = (ts: number): string => new Date(ts).toLocaleString(locale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const verify = `ssh-keygen -lf ${hostKeyFile(row.keyType)}`
  return (
    <div className="ui-card kh-detail min-w-0 p-4">
      <div className="text-content mb-3 flex items-center gap-2 text-sm font-semibold">
        <KhIcon name="fingerprint" size={18} className="text-accent-fg" />
        {t('kh.detail')}
      </div>
      <div className="kh-panel mb-3 flex min-w-0 items-start gap-3 rounded-lg p-3">
        <span className="kh-hosticon flex size-10 shrink-0 items-center justify-center rounded-lg">
          <KhIcon name="layers" size={20} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-content font-mono text-sm font-semibold [overflow-wrap:anywhere]" title={row.hostPattern}>
            {row.host}
            {row.port !== 22 && <span className="text-muted">:{row.port}</span>}
          </div>
          <div className="text-muted truncate text-[11px]">
            {row.savedHosts.length === 0
              ? t('kh.noSaved')
              : row.savedHosts.map((h) => (h.groupName ? `${h.label} · ${h.groupName}` : h.label)).join(', ')}
          </div>
          <div className="mt-1.5">
            <KhStatus status={row.status} label={t(STATUS_LABEL[row.status])} />
          </div>
        </div>
      </div>

      <dl className="divide-edge divide-y">
        <KhRow icon="fingerprint" k="SHA256">
          <div className="flex items-start gap-1.5">
            {/* Để nguyên, không cắt: cắt thì không đối chiếu được với `ssh-keygen -lf` trên server */}
            <span className="min-w-0 flex-1 font-mono text-[11px] break-all">{row.fingerprintSha256}</span>
            <KhCopy text={row.fingerprintSha256} title={t('kh.copyFp')} onCopied={() => onCopied(t('kh.copiedFp'))} />
          </div>
        </KhRow>
        <KhRow icon="shield" k={t('kh.algo')}>
          {info.label} <span className="text-subtle font-mono text-[11px]">({row.keyType})</span>
        </KhRow>
        <KhRow icon="layers" k={t('kh.bits')}>
          {info.bits !== null ? `${info.bits} bits` : <span className="text-subtle">{t('kh.bitsUnknown')}</span>}
        </KhRow>
        <KhRow icon="clock" k={t('kh.firstSeen')}>
          {date(row.firstSeen)}
        </KhRow>
        <KhRow icon="refresh" k={t('kh.lastSeen')}>
          {date(row.lastSeen)}
        </KhRow>
        {row.changedAt !== null && (
          <KhRow icon="alert" k={t('kh.changedAt')}>
            <span className={row.status === 'changed' ? 'text-warning' : ''}>{date(row.changedAt)}</span>
            {row.prevFingerprint && (
              <div className="text-subtle mt-0.5 font-mono text-[11px] break-all">
                {t('kh.prevFp')}: {row.prevFingerprint}
              </div>
            )}
          </KhRow>
        )}
        {row.sameKey.length > 0 && (
          <KhRow icon="link" k={t('kh.sameKey')}>
            <span className="font-mono text-[11px]">{row.sameKey.join(', ')}</span>
            <div className="text-subtle mt-0.5 text-[11px] leading-relaxed">{t('kh.sameKeyHint')}</div>
          </KhRow>
        )}
      </dl>

      <div className="kh-panel mt-3 rounded-lg p-3">
        <div className="text-muted mb-1.5 flex items-center gap-1.5 text-[11px]">
          <KhIcon name="terminal" size={13} />
          {t('kh.verify')}
        </div>
        <div className="flex items-center gap-1.5">
          <code className="text-content bg-input min-w-0 flex-1 rounded px-2 py-1 font-mono text-[11px] break-all">{verify}</code>
          <KhCopy text={verify} title={t('kh.copyCmd')} onCopied={() => onCopied(t('kh.copiedCmd'))} />
        </div>
      </div>

      <button type="button" className="kh-danger mt-3 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium" onClick={() => onForget(row)}>
        <KhIcon name="trash" size={14} />
        {t('knownHosts.forget')}
      </button>
    </div>
  )
}
