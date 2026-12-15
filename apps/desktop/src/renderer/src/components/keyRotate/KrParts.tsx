import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ROTATE_STEPS, type RotateNode, type RotateStep, type SshKeyDto } from '@infra/shared'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'

export const STEP_LABEL: Record<RotateStep, I18nKey> = {
  connect: 'kr.stepConnect',
  backup: 'kr.stepBackup',
  install: 'rotate.stepInstall',
  verify: 'rotate.stepVerify',
  remove: 'rotate.stepRemove'
}

/** Icon chìa khoá nét — dùng ở đầu trang và ô nguồn key. */
export function KeyGlyph({ size = 18 }: { readonly size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
      <circle cx="8" cy="15" r="4.5" />
      <path d="m11.2 11.8 8.3-8.3M16.5 6.5l2.5 2.5M14 9l2 2" />
    </svg>
  )
}

export function GearGlyph({ size = 18 }: { readonly size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" />
    </svg>
  )
}

const NODE_GLYPH: Record<RotateNode, string> = { ok: '✓', fail: '✕', skipped: '–', waiting: '', running: '' }

/**
 * Năm bước của một máy nối thành một đường. Đoạn nối chỉ xanh khi bước TRƯỚC nó đã xong —
 * nhìn là biết máy dừng ở đâu. `compact` = ô vuông nhỏ không đường nối (chế độ Ma trận).
 */
export function StepTrack({ states, compact }: { readonly states: Record<RotateStep, RotateNode>; readonly compact?: boolean }) {
  const t = useT()
  if (compact) {
    return (
      <span className="flex gap-1">
        {ROTATE_STEPS.map((s) => (
          <span key={s} className="kr-cell size-3 rounded-[3px]" data-state={states[s]} title={`${t(STEP_LABEL[s])}: ${t(`kr.node.${states[s]}` as I18nKey)}`} />
        ))}
      </span>
    )
  }
  return (
    <div className="grid grid-cols-5 items-center">
      {ROTATE_STEPS.map((s, i) => {
        const prev = i > 0 ? states[ROTATE_STEPS[i - 1]!] : null
        return (
          <div key={s} className="relative flex justify-center">
            {i > 0 && <span className="kr-link absolute top-1/2 right-1/2 left-[-50%] h-0.5 -translate-y-1/2" data-on={prev === 'ok' && states[s] !== 'skipped' ? '' : undefined} />}
            <span
              className="kr-node relative flex size-5 items-center justify-center rounded-full text-[10px] leading-none font-bold"
              data-state={states[s]}
              title={`${t(STEP_LABEL[s])}: ${t(`kr.node.${states[s]}` as I18nKey)}`}
            >
              {NODE_GLYPH[states[s]]}
            </span>
          </div>
        )
      })}
    </div>
  )
}

/** Tên 5 bước, thẳng cột với `StepTrack`. */
export function StepHeads() {
  const t = useT()
  return (
    <div className="grid grid-cols-5">
      {ROTATE_STEPS.map((s) => (
        <span key={s} className="px-0.5 text-center leading-tight break-words" title={t(STEP_LABEL[s])}>
          {t(STEP_LABEL[s])}
        </span>
      ))}
    </div>
  )
}

/** Nút phân đoạn (thay `<select>` gốc). */
export function Seg<V extends string>({
  value,
  options,
  onChange,
  disabled,
  full
}: {
  readonly value: V
  readonly options: readonly { value: V; label: ReactNode; title?: string }[]
  readonly onChange: (v: V) => void
  readonly disabled?: boolean
  readonly full?: boolean
}) {
  return (
    <div className={`kr-seg p-0.5 ${full ? 'grid' : 'inline-flex'}`} style={full ? { gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` } : undefined} role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          disabled={disabled}
          className="kr-seg-btn inline-flex cursor-pointer items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Chọn SSH key trong vault — danh sách tự vẽ, không dùng `<select>` gốc. */
export function KeyPicker({
  keys,
  value,
  onChange,
  placeholder,
  disabled,
  noneLabel
}: {
  readonly keys: readonly SshKeyDto[]
  readonly value: string
  readonly onChange: (id: string) => void
  readonly placeholder: string
  readonly disabled?: boolean
  /** Có thì thêm mục "không chọn" ở đầu (value ''). */
  readonly noneLabel?: string
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  const cur = keys.find((k) => k.id === value)
  useEffect(() => {
    if (!open) return
    const close = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', esc)
    }
  }, [open])
  const pick = (id: string): void => {
    onChange(id)
    setOpen(false)
  }
  return (
    <div ref={ref} className="relative min-w-0">
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="ui-field border-edge-strong bg-input text-content hover:border-accent flex w-full min-w-0 cursor-pointer items-center gap-2 rounded border px-2.5 py-1.5 text-left text-sm disabled:cursor-not-allowed disabled:opacity-60"
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`min-w-0 flex-1 truncate ${cur || (noneLabel && value === '') ? '' : 'text-subtle'}`}>
          {cur ? cur.label : value === '' && noneLabel ? noneLabel : placeholder}
        </span>
        {cur && <span className="kr-type shrink-0 px-1.5 text-[10px]">{cur.keyType}</span>}
        <span className="text-subtle text-[10px]">▾</span>
      </button>
      {open && (
        <div role="listbox" className="ui-menu border-edge bg-elevated absolute top-full right-0 left-0 z-40 mt-1 max-h-64 overflow-y-auto rounded border p-1 shadow-xl">
          {noneLabel && (
            <button type="button" role="option" aria-selected={value === ''} className="kr-opt flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs" onClick={() => pick('')}>
              <span className="text-muted min-w-0 flex-1 truncate">{noneLabel}</span>
            </button>
          )}
          {keys.map((k) => (
            <button key={k.id} type="button" role="option" aria-selected={value === k.id} title={k.fingerprint ?? undefined} className="kr-opt flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs" onClick={() => pick(k.id)}>
              <span className="text-accent-fg">
                <KeyGlyph size={14} />
              </span>
              <span className="text-content min-w-0 flex-1 truncate">{k.label}</span>
              <span className="kr-type shrink-0 px-1.5 text-[10px]">{k.keyType}</span>
              <span className="text-subtle shrink-0 text-[10px]">{k.source === 'generated' ? t('kr.srcGenerated') : t('kr.srcImported')}</span>
            </button>
          ))}
          {keys.length === 0 && <p className="text-subtle px-2 py-2 text-xs">{t('copyId.noKeys')}</p>}
        </div>
      )}
    </div>
  )
}
