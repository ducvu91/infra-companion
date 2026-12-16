import { useEffect, useRef, useState } from 'react'
import { LOG_HISTORY_PER_HOST, type LogHistoryItem, type LogRange } from '@infra/shared'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { DIcon } from '../docker/DockerArt'
import { fmtCompact, SEV_COLOR, SEV_KEY } from './laFormat'

/**
 * Các lần phân tích đã lưu của máy đang chọn: mở lại một lần cũ, hoặc xoá. Danh sách tự làm (không
 * dùng `<select>` gốc — popup của Windows không theo màu app).
 */

const RANGE_KEY: Record<LogRange, I18nKey> = { '1h': 'la.range.1h', '24h': 'la.range.24h', '3d': 'la.range.3d', '7d': 'la.range.7d' }

const p2 = (n: number): string => String(n).padStart(2, '0')
/** Giờ của MÁY NÀY (lúc chạy xong) — khác "giờ server" của số liệu trong báo cáo. */
export function fmtRunTime(ms: number): string {
  const d = new Date(ms)
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

export function LaHistory({
  items,
  currentId,
  onOpen,
  onDelete
}: {
  readonly items: readonly LogHistoryItem[]
  readonly currentId: string | null
  readonly onOpen: (id: string) => void
  readonly onDelete: (id: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const box = useRef<HTMLDivElement | null>(null)
  const current = items.find((i) => i.id === currentId) ?? null

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (items.length === 0) return null
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        className="la-hist-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[11.5px]"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          setOpen((v) => !v)
          setConfirmId(null)
        }}
      >
        <DIcon name="clock" size={13} className="text-accent-fg" />
        <span className="text-content tabular-nums">{current ? t('la.hist.button', { time: fmtRunTime(current.finishedAt) }) : t('la.hist.title')}</span>
        <span className="la-count rounded-full px-1.5 text-[10px] tabular-nums">{items.length}</span>
        <DIcon name="chevron" size={11} className="text-subtle rotate-90" />
      </button>
      {open && (
        <div className="la-hist-pop absolute top-full right-0 z-30 mt-1.5 w-[360px] max-w-[90vw] rounded-xl p-1.5" role="listbox" aria-label={t('la.hist.title')}>
          <p className="text-subtle px-2 pt-1 pb-1.5 text-[10.5px] leading-relaxed">{t('la.hist.note', { n: LOG_HISTORY_PER_HOST })}</p>
          <ul className="grid max-h-80 grid-cols-[minmax(0,1fr)] gap-0.5 overflow-y-auto">
            {items.map((h) => {
              const on = h.id === currentId
              const s = h.summary
              const parts = [
                s.requests !== null ? t('la.hist.requests', { n: fmtCompact(s.requests) }) : null,
                s.errors !== null ? t('la.hist.errors', { n: fmtCompact(s.errors) }) : null,
                s.failed ? t('la.hist.failed') : null
              ].filter((x): x is string => !!x)
              return (
                <li key={h.id} className="la-hist-row group flex items-center gap-2 rounded-lg" data-on={on ? '' : undefined}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={on}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-2 py-1.5 text-left"
                    onClick={() => {
                      setOpen(false)
                      if (!on) onOpen(h.id)
                    }}
                  >
                    <span className="size-2.5 shrink-0 rounded-full" style={{ background: SEV_COLOR[s.severity] }} title={t(SEV_KEY[s.severity])} />
                    <span className="min-w-0 flex-1">
                      <span className="text-content flex items-center gap-1.5 text-xs font-medium tabular-nums">
                        {fmtRunTime(h.finishedAt)}
                        <span className="text-subtle font-normal">· {t(RANGE_KEY[h.range])}</span>
                        {h.hasAi && <span className="la-src-tag rounded px-1 text-[9.5px]">AI</span>}
                        {on && <span className="text-accent-fg text-[10px] font-normal">{t('la.hist.current')}</span>}
                      </span>
                      <span className="text-subtle block truncate text-[10.5px] tabular-nums">{parts.join(' · ') || t(SEV_KEY[s.severity])}</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className={`mr-1.5 shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[10.5px] ${confirmId === h.id ? 'la-hist-del-confirm' : 'text-subtle hover:text-danger'}`}
                    title={t('la.hist.delete')}
                    aria-label={t('la.hist.delete')}
                    onClick={() => {
                      if (confirmId === h.id) {
                        setConfirmId(null)
                        onDelete(h.id)
                      } else setConfirmId(h.id)
                    }}
                  >
                    {confirmId === h.id ? t('la.hist.confirm') : '×'}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}
