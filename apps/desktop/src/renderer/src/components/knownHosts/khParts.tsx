import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { KnownHostStatus } from '@infra/shared'
import type { I18nKey } from '../../i18n/dict'

/** Mảnh dùng chung của hộp "Fingerprint đã tin": icon nét, menu chọn (thay `<select>` gốc), huy hiệu trạng thái. */

export type KhIconName = 'fingerprint' | 'shield' | 'alert' | 'refresh' | 'clock' | 'copy' | 'eye' | 'trash' | 'plus' | 'download' | 'search' | 'layers' | 'chevron' | 'info' | 'list' | 'link' | 'terminal' | 'check'

export function KhIcon({ name, size = 16, className }: { readonly name: KhIconName; readonly size?: number; readonly className?: string }) {
  const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={`shrink-0 ${className ?? ''}`} aria-hidden>
      <g {...p}>
        {name === 'fingerprint' && (
          <path d="M12 11v2.5c0 2.6-.6 5-1.8 7M8.5 9.5a3.6 3.6 0 0 1 7 1.2v1.6c0 2.2-.4 4.3-1.1 6.2M5.6 7.5A7.5 7.5 0 0 1 19.5 11v1.4c0 1.6-.2 3.1-.6 4.6M4.5 12.5v-1A7.4 7.4 0 0 1 5.6 7.5M7.6 18.8c.6-1.7.9-3.5.9-5.4v-2M8 4.4a7.5 7.5 0 0 1 8 0" />
        )}
        {name === 'shield' && <path d="M12 3 19.5 6v5.5c0 4.5-3.2 8.2-7.5 9.5-4.3-1.3-7.5-5-7.5-9.5V6ZM9 12l2.2 2.2L15.5 10" />}
        {name === 'alert' && <path d="M12 3.5 21.5 20h-19ZM12 10v4.5M12 17.2h.01" />}
        {name === 'refresh' && <path d="M20 11.5A8 8 0 1 1 17.7 6M20 4v5h-5" />}
        {name === 'clock' && <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.5 2" />}
        {name === 'copy' && <path d="M9 9h10.5v10.5H9ZM5 15H4.5V4.5H15V5" />}
        {name === 'eye' && <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 14.8a2.8 2.8 0 1 0 0-5.6 2.8 2.8 0 0 0 0 5.6Z" />}
        {name === 'trash' && <path d="M4.5 7h15M10 7V4.5h4V7M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5" />}
        {name === 'plus' && <path d="M12 5v14M5 12h14" />}
        {name === 'download' && <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M4.5 19.5h15" />}
        {name === 'search' && <path d="M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15ZM16 16l4.5 4.5" />}
        {name === 'layers' && <path d="m12 3 9 4.5-9 4.5-9-4.5ZM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5" />}
        {name === 'chevron' && <path d="m6 9 6 6 6-6" />}
        {name === 'info' && <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5.5M12 7.8h.01" />}
        {name === 'list' && <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />}
        {name === 'link' && <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />}
        {name === 'terminal' && <path d="M4 5h16v14H4ZM7.5 9.5 10 12l-2.5 2.5M12.5 15h4" />}
        {name === 'check' && <path d="m5 12.5 4.5 4.5L19 7.5" />}
      </g>
    </svg>
  )
}

export const STATUS_TONE: Record<KnownHostStatus, string> = {
  trusted: 'var(--c-success)',
  changed: 'var(--c-warning)',
  stale: 'var(--tone-blue)'
}
export const STATUS_LABEL: Record<KnownHostStatus, I18nKey> = {
  trusted: 'kh.sTrusted',
  changed: 'kh.sChanged',
  stale: 'kh.sStale'
}
const STATUS_ICON: Record<KnownHostStatus, KhIconName> = { trusted: 'shield', changed: 'alert', stale: 'clock' }

export function KhStatus({ status, label }: { readonly status: KnownHostStatus; readonly label: string }) {
  return (
    <span className="kh-status inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium whitespace-nowrap" style={{ '--tone': STATUS_TONE[status] } as CSSProperties}>
      <KhIcon name={STATUS_ICON[status]} size={12} />
      {label}
    </span>
  )
}

/** Nút + menu thả xuống tự vẽ. Đóng khi bấm ra ngoài hoặc Esc. */
export function KhMenuButton<T extends string | null>({
  icon,
  label,
  value,
  options,
  onChange,
  active
}: {
  readonly icon: KhIconName
  readonly label: string
  readonly value: T
  readonly options: readonly { value: T; label: string; hint?: string }[]
  readonly onChange: (v: T) => void
  /** Đang lọc (khác mặc định) → tô nút. */
  readonly active?: boolean
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])
  return (
    <div ref={ref} className="relative min-w-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-pressed={active}
        className="kh-ctl flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 text-xs"
        onClick={() => setOpen((v) => !v)}
      >
        <KhIcon name={icon} size={14} className="text-muted" />
        <span className="text-content min-w-0 flex-1 truncate text-left">{label}</span>
        <KhIcon name="chevron" size={13} className="text-subtle" />
      </button>
      {open && (
        <div role="menu" className="ui-menu border-edge bg-elevated absolute top-full left-0 z-30 mt-1 max-h-72 w-max min-w-full max-w-80 overflow-y-auto rounded border p-1 shadow-xl">
          {options.map((o) => (
            <button
              key={String(o.value)}
              type="button"
              role="menuitemradio"
              aria-checked={o.value === value}
              className={`hover:bg-hover flex w-full cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-left text-xs ${o.value === value ? 'text-content font-medium' : 'text-muted'}`}
              onClick={() => {
                onChange(o.value)
                setOpen(false)
              }}
            >
              <span className="min-w-0 flex-1 truncate">{o.label}</span>
              {o.hint && <span className="text-subtle tabular-nums">{o.hint}</span>}
              {o.value === value && <KhIcon name="check" size={12} />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function KhCopy({ text, title, onCopied, className }: { readonly text: string; readonly title: string; readonly onCopied: () => void; readonly className?: string }) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      className={`kh-ibtn flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md ${className ?? ''}`}
      onClick={(e) => {
        e.stopPropagation()
        void navigator.clipboard.writeText(text).then(onCopied)
      }}
    >
      <KhIcon name="copy" size={14} />
    </button>
  )
}

export function KhRow({ icon, k, children }: { readonly icon: KhIconName; readonly k: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,8.5rem)_minmax(0,1fr)] items-start gap-2 py-1.5 text-xs">
      <dt className="text-muted flex items-center gap-1.5">
        <KhIcon name={icon} size={13} className="text-subtle" />
        {k}
      </dt>
      <dd className="text-content min-w-0 break-words">{children}</dd>
    </div>
  )
}
