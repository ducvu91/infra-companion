import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { DIcon, type DIconName } from '../docker/DockerArt'

/** Mảnh giao diện dùng chung của trang Replication. Dùng lại class `um-*` của trang Theo dõi URL
 *  cho ô số / nút icon / nút phân đoạn để hai trang trông cùng một bộ. */

/**
 * Icon radar của nút "Đo ngay": khung 4 góc + 3 vòng đồng tâm + chấm tâm. Khi đang đo, một quạt
 * quét xoay quanh tâm (class `rp-radar-sweep`); đứng yên thì không vẽ quạt.
 */
export function RadarIcon({ size = 28, busy = false }: { size?: number; busy?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden>
      <path d="M2 9V4a2 2 0 0 1 2-2h5M23 2h5a2 2 0 0 1 2 2v5M30 23v5a2 2 0 0 1-2 2h-5M9 30H4a2 2 0 0 1-2-2v-5" strokeWidth="2" />
      <circle cx="16" cy="16" r="10" strokeWidth="1.6" opacity="0.55" />
      <circle cx="16" cy="16" r="6.5" strokeWidth="1.8" opacity="0.8" />
      <circle cx="16" cy="16" r="3" strokeWidth="2" />
      <circle cx="16" cy="16" r="1.1" fill="currentColor" stroke="none" />
      {busy && <path className="rp-radar-sweep" d="M16 16 L16 6 A10 10 0 0 1 24.7 11 Z" fill="currentColor" stroke="none" opacity="0.45" />}
    </svg>
  )
}

export function StatTile({
  icon,
  tone,
  label,
  value,
  sub,
  alert
}: {
  readonly icon: ReactNode
  readonly tone: string
  readonly label: string
  readonly value: string
  readonly sub?: string
  readonly alert?: boolean
}) {
  return (
    <div className="um-stat ui-card flex min-w-0 items-center gap-3 px-3 py-2.5" style={{ '--tone': tone } as CSSProperties} data-alert={alert || undefined}>
      <span className="um-stat-icon flex size-10 shrink-0 items-center justify-center rounded-full">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="text-muted block truncate text-[11px]">{label}</span>
        <span className={`block truncate leading-[30px] font-semibold tabular-nums ${value.length > 10 ? 'text-lg' : 'text-2xl'} ${alert ? '' : 'text-content'}`} style={alert ? { color: 'var(--tone)' } : undefined} title={value}>
          {value}
        </span>
        {sub && (
          <span className="text-subtle block truncate text-[11px]" title={sub}>
            {sub}
          </span>
        )}
      </span>
    </div>
  )
}

/** Thẻ có tiêu đề: icon + chữ + phần phải tuỳ ý. */
export function Card({ icon, title, right, children, className = '' }: { icon?: DIconName | ReactNode; title: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`ui-card min-w-0 p-3.5 ${className}`}>
      <div className="mb-3 flex min-h-7 items-center gap-2">
        {icon && <span className="text-accent-fg flex shrink-0 items-center">{typeof icon === 'string' ? <DIcon name={icon as DIconName} size={16} /> : icon}</span>}
        <h3 className="text-content min-w-0 truncate text-sm font-semibold">{title}</h3>
        <span className="flex-1" />
        {right}
      </div>
      {children}
    </section>
  )
}

export interface PickItem {
  id: string
  label: string
  sub?: string
  /** Màu chấm trạng thái bên trái; vắng = không có chấm. */
  dot?: string
  danger?: boolean
  icon?: DIconName
  /** Vạch ngăn phía trên mục này. */
  divider?: boolean
  disabled?: boolean
}

/**
 * Nút + menu nổi (portal, tự lật lên khi gần đáy). Thay `<select>` gốc: popup gốc của Windows nền
 * trắng mà chữ ăn màu theme nên không đọc được (xem select-goc-nen-trong-suot-popup-trang).
 */
export function PickMenu({
  button,
  items,
  value,
  onPick,
  align = 'left',
  width = 260,
  className = '',
  title
}: {
  readonly button: ReactNode
  readonly items: PickItem[]
  readonly value?: string
  readonly onPick: (id: string) => void
  readonly align?: 'left' | 'right'
  readonly width?: number
  readonly className?: string
  readonly title?: string
}) {
  const [box, setBox] = useState<DOMRect | null>(null)
  const ref = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (!box) return
    const close = (): void => setBox(null)
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
    }
  }, [box])
  const h = Math.min(360, items.length * 34 + 12)
  const up = box ? box.bottom + h + 8 > window.innerHeight && box.top > h : false
  return (
    <>
      <button
        ref={ref}
        type="button"
        title={title}
        aria-haspopup="menu"
        aria-expanded={box !== null}
        className={className}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={() => setBox(box ? null : (ref.current?.getBoundingClientRect() ?? null))}
      >
        {button}
      </button>
      {box &&
        createPortal(
          <div
            role="menu"
            className="ui-menu border-edge bg-elevated fixed z-[80] overflow-y-auto rounded-lg border p-1 shadow-xl"
            style={{
              width,
              maxHeight: 360,
              ...(up ? { bottom: window.innerHeight - box.top + 4 } : { top: box.bottom + 4 }),
              left: align === 'right' ? Math.max(8, box.right - width) : Math.min(box.left, window.innerWidth - width - 8)
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {items.map((it) => (
              <div key={it.id}>
                {it.divider && <div className="bg-edge mx-1 my-1 h-px" />}
                <button
                  type="button"
                  role="menuitem"
                  disabled={it.disabled}
                  className={`hover:bg-hover flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs disabled:cursor-default disabled:opacity-45 ${it.danger ? 'text-danger' : value === it.id ? 'text-content font-medium' : 'text-content'}`}
                  onClick={() => {
                    setBox(null)
                    onPick(it.id)
                  }}
                >
                  {it.dot && <span className="size-2 shrink-0 rounded-full" style={{ background: it.dot }} />}
                  {it.icon && <DIcon name={it.icon} size={13} />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{it.label}</span>
                    {it.sub && <span className="text-subtle block truncate text-[10.5px]">{it.sub}</span>}
                  </span>
                  {value === it.id && <span className="text-accent-fg shrink-0">✓</span>}
                </button>
              </div>
            ))}
          </div>,
          document.body
        )}
    </>
  )
}

/** Đèn trạng thái thread: xanh chạy, đỏ dừng, xám chưa biết. */
export function ThreadState({ state, label }: { state: 'yes' | 'no' | 'connecting' | 'unknown' | null; label?: string }) {
  const tone = state === 'yes' ? 'var(--c-success)' : state === 'connecting' ? 'var(--c-warning)' : state === 'no' ? 'var(--c-danger)' : 'var(--c-edge-strong)'
  return (
    <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: state === 'yes' || state === null || state === 'unknown' ? undefined : tone }}>
      <span className="rp-check flex size-[18px] shrink-0 items-center justify-center rounded-full" style={{ '--tone': tone } as CSSProperties}>
        {state === 'yes' ? '✓' : state === 'no' ? '✕' : state === 'connecting' ? '…' : '?'}
      </span>
      {label && <span className={state === 'yes' ? 'text-content' : ''}>{label}</span>}
    </span>
  )
}
