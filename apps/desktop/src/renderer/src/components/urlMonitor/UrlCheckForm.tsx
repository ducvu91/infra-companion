import { useMemo, useRef, useState } from 'react'
import { HTTP_SLOW_LIMITS, type HttpCheckDto, type HttpCheckInput, type HttpCheckMethod } from '@infra/shared'
import { useDataStore } from '../../stores/data'
import { useT } from '../../i18n'
import { Button, Field, TextInput } from '../ui'
import { HostPickerPopover } from '../HostPickerPopover'

/** Cùng lệ với `packages/core/httpcheck`: khoảng chấp nhận của các ô số (form kẹp trước, main kẹp lại). */
const LIMITS = { intervalSec: [30, 86_400], timeoutMs: [1000, 60_000], failsBeforeAlert: [1, 10] } as const

/** Spec mã trạng thái hợp lệ — bản nhỏ của `isValidStatusSpec` (renderer không import core). */
const STATUS_SPEC_RE = /^\s*(\dxx|\d{3}-\d{3}|\d{3})(\s*,\s*(\dxx|\d{3}-\d{3}|\d{3}))*\s*$/i

/**
 * Form thêm/sửa một URL. Không dùng `<select>` gốc: popup của nó do Windows vẽ nền trắng còn chữ
 * ăn màu app — phương thức là hai nút bấm, host gắn kèm chọn bằng `HostPickerPopover`.
 */
export function UrlCheckForm({
  initial,
  groups,
  onSave,
  onCancel,
  onDelete
}: {
  readonly initial: HttpCheckDto | null
  /** Các nhóm đang có — hiện thành chip bấm để điền nhanh. */
  readonly groups: readonly string[]
  readonly onSave: (input: HttpCheckInput) => Promise<void>
  readonly onCancel?: () => void
  readonly onDelete?: () => void
}) {
  const t = useT()
  const hosts = useDataStore((s) => s.hosts)
  const [label, setLabel] = useState(initial?.label ?? '')
  const [url, setUrl] = useState(initial?.url ?? 'https://')
  const [group, setGroup] = useState(initial?.group ?? '')
  const [method, setMethod] = useState<HttpCheckMethod>(initial?.method ?? 'GET')
  const [expectStatus, setExpectStatus] = useState(initial?.expectStatus ?? '200-399')
  const [keyword, setKeyword] = useState(initial?.keyword ?? '')
  const [intervalSec, setIntervalSec] = useState(String(initial?.intervalSec ?? 60))
  const [timeoutMs, setTimeoutMs] = useState(String(initial?.timeoutMs ?? 10_000))
  const [slowMs, setSlowMs] = useState(String(initial?.slowMs ?? 0))
  const [resolveIp, setResolveIp] = useState(initial?.resolveIp ?? '')
  const [failsBeforeAlert, setFails] = useState(String(initial?.failsBeforeAlert ?? 2))
  const [hostId, setHostId] = useState(initial?.hostId ?? '')
  const [enabled, setEnabled] = useState(initial?.enabled ?? true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [picking, setPicking] = useState(false)
  const hostBtn = useRef<HTMLButtonElement | null>(null)

  const host = hosts.find((h) => h.id === hostId) ?? null
  const marks = useMemo(() => new Map<string, string>(), [])
  const groupChips = groups.filter((g) => g && g !== group.trim()).slice(0, 8)

  const submit = async (): Promise<void> => {
    setError(null)
    setSaved(false)
    try {
      const parsed = new URL(url.trim())
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('proto')
    } catch {
      return setError(t('http.errUrl'))
    }
    if (!STATUS_SPEC_RE.test(expectStatus)) return setError(t('http.errExpect'))
    const num = (raw: string, [min, max]: readonly [number, number], fallback: number): number => {
      const n = Number(raw)
      return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
    }
    const slow = Number(slowMs)
    setBusy(true)
    try {
      await onSave({
        id: initial?.id,
        label: label.trim(),
        url: url.trim(),
        group: group.trim(),
        method,
        expectStatus: expectStatus.trim(),
        keyword: method === 'GET' ? keyword : '',
        intervalSec: num(intervalSec, LIMITS.intervalSec, 60),
        timeoutMs: num(timeoutMs, LIMITS.timeoutMs, 10_000),
        slowMs: Number.isFinite(slow) && slow > 0 ? Math.min(HTTP_SLOW_LIMITS.max, Math.max(HTTP_SLOW_LIMITS.min, Math.round(slow))) : 0,
        resolveIp: resolveIp.trim(),
        failsBeforeAlert: num(failsBeforeAlert, LIMITS.failsBeforeAlert, 2),
        hostId: hostId || null,
        enabled
      })
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="um-form"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
      onChange={() => setSaved(false)}
    >
      <div className="grid gap-x-3 @xl:grid-cols-2">
        <div className="@xl:col-span-2">
          <Field label={t('http.url')}>
            <TextInput value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/health" autoFocus={!initial} className="!font-mono" />
          </Field>
        </div>
        <Field label={t('http.label')}>
          <TextInput value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('http.labelPh')} />
        </Field>
        <div>
          <Field label={t('um.group')}>
            <TextInput value={group} onChange={(e) => setGroup(e.target.value)} placeholder={t('um.groupPh')} maxLength={40} />
          </Field>
          {groupChips.length > 0 && (
            <div className="-mt-1.5 mb-2.5 flex flex-wrap gap-1">
              {groupChips.map((g) => (
                <button key={g} type="button" className="um-chip cursor-pointer px-2 py-0.5 text-[11px]" onClick={() => setGroup(g)}>
                  {g}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="grid gap-x-3 @xl:grid-cols-3">
        <div className="mb-2.5">
          <span className="text-muted mb-1 block text-[11px] font-medium tracking-wide uppercase">{t('http.method')}</span>
          <div className="um-seg inline-flex p-0.5" role="radiogroup">
            {(['GET', 'HEAD'] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={method === m} className="um-seg-btn cursor-pointer px-3 py-1 font-mono text-xs" onClick={() => setMethod(m)}>
                {m}
              </button>
            ))}
          </div>
        </div>
        <Field label={t('http.expect')}>
          <TextInput value={expectStatus} onChange={(e) => setExpectStatus(e.target.value)} placeholder="200-399" className="!font-mono" />
        </Field>
        <Field label={t('http.failsBefore')}>
          <TextInput value={failsBeforeAlert} onChange={(e) => setFails(e.target.value)} placeholder="2" inputMode="numeric" />
        </Field>
      </div>
      <p className="text-subtle -mt-1 mb-2.5 text-[11px] leading-relaxed">{t('http.expectHint')}</p>

      {method === 'GET' && (
        <Field label={t('http.keyword')}>
          <TextInput value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder={t('http.keywordPh')} />
        </Field>
      )}

      <div className="grid gap-x-3 @xl:grid-cols-3">
        <Field label={t('http.interval')}>
          <TextInput value={intervalSec} onChange={(e) => setIntervalSec(e.target.value)} placeholder="60" inputMode="numeric" />
        </Field>
        <Field label={t('http.timeout')}>
          <TextInput value={timeoutMs} onChange={(e) => setTimeoutMs(e.target.value)} placeholder="10000" inputMode="numeric" />
        </Field>
        <Field label={t('um.slow')}>
          <TextInput value={slowMs} onChange={(e) => setSlowMs(e.target.value)} placeholder="0" inputMode="numeric" />
        </Field>
      </div>
      <p className="text-subtle -mt-1 mb-2.5 text-[11px] leading-relaxed">{t('um.slowHint')}</p>

      <div className="grid gap-x-3 @xl:grid-cols-2">
        <div>
          <Field label={t('http.resolveIp')}>
            <TextInput value={resolveIp} onChange={(e) => setResolveIp(e.target.value)} placeholder="203.0.113.10" className="!font-mono" />
          </Field>
          <p className="text-subtle -mt-1 mb-2.5 text-[11px] leading-relaxed">{t('http.resolveIpHint')}</p>
        </div>
        <div className="mb-2.5">
          <span className="text-muted mb-1 block text-[11px] font-medium tracking-wide uppercase">{t('http.host')}</span>
          <div className="flex items-center gap-1.5">
            <button
              ref={hostBtn}
              type="button"
              className="ui-field border-edge-strong bg-input text-content hover:border-accent flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-left text-sm"
              onClick={() => setPicking((v) => !v)}
            >
              <span className={`truncate ${host ? '' : 'text-subtle'}`}>{host ? host.label : t('http.hostNone')}</span>
              <span className="text-subtle text-[10px]">▾</span>
            </button>
            {host && (
              <button type="button" className="um-icon-btn cursor-pointer px-2 py-1.5 text-xs" title={t('um.hostClear')} onClick={() => setHostId('')}>
                ✕
              </button>
            )}
          </div>
          {picking && (
            <HostPickerPopover
              anchorRef={hostBtn}
              title={t('um.hostPick')}
              subtitle={t('um.hostPickSub')}
              marks={marks}
              confirmLabel={t('um.hostPickOk')}
              onClose={() => setPicking(false)}
              onPick={(h) => {
                setHostId(h.id)
                setPicking(false)
                setSaved(false)
              }}
            />
          )}
        </div>
      </div>

      <label className="mb-3 flex cursor-pointer items-center gap-2 text-xs">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="accent-accent" />
        <span className="text-content">{t('http.enabled')}</span>
      </label>
      {error && <p className="text-danger mb-3 text-xs">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {onDelete && (
          <Button type="button" variant="danger" onClick={onDelete}>
            {t('um.delete')}
          </Button>
        )}
        <span className="flex-1" />
        {saved && <span className="text-success text-xs">✓ {t('um.saved')}</span>}
        {onCancel && (
          <Button type="button" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        )}
        <Button type="submit" variant="primary" disabled={busy}>
          {t('http.save')}
        </Button>
      </div>
    </form>
  )
}
