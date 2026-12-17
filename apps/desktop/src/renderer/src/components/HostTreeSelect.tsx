import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { groupChain, hostTreeDefaultOpen, hostTreeSections, HOST_TREE_FAVORITES, type HostDto } from '@infra/shared'
import { useT } from '../i18n'
import { useDataStore } from '../stores/data'
import { useFavoritesStore } from '../stores/favorites'
import { useWatcherStore } from '../stores/watcher'
import { HostTagChips } from './HostTags'
import { HostGlyph } from './icons'
import { ServerStack } from './ServerStack'

const PANEL_MIN_W = 300
const PANEL_MAX_H = 440

interface Place {
  left: number
  width: number
  top?: number
  bottom?: number
  maxH: number
}

/**
 * Ô chọn MỘT server cho cột hẹp (trang MCP Installer), thay `<select>` gốc.
 *
 * `<select>` gốc trên Windows xổ ra popup do hệ điều hành vẽ: nền trắng mà chữ ăn màu của app nên
 * gần như không đọc được, lại không có ô tìm, không có nhóm. Ở đây: nút hiện máy đang chọn (tên +
 * nhóm + địa chỉ), xổ xuống một hộp rộng bằng nút với ô tìm và các nhóm thu/mở được kèm số máy.
 *
 * Khác `HostPickerPopover` (hộp 640px, cột nhóm, tab, nút xác nhận): đây là ô chọn nằm trong form,
 * bấm một dòng là chọn xong, nên không cần nút xác nhận.
 *
 * Bàn phím: focus ở ô tìm, ↑/↓ đổi dòng, Enter chọn, Esc đóng và trả focus về nút.
 */
export function HostTreeSelect({
  hosts,
  value,
  onChange,
  disabled = false,
  fallbackLabel,
  emptyLabel
}: {
  readonly hosts: readonly HostDto[]
  readonly value: string
  readonly onChange: (id: string) => void
  readonly disabled?: boolean
  /** Nhãn hiện trên nút khi `value` không còn trong `hosts` (vd phiên đang chạy trên máy đã bị xoá). */
  readonly fallbackLabel?: string
  readonly emptyLabel: string
}) {
  const t = useT()
  const groups = useDataStore((s) => s.groups)
  const favIds = useFavoritesStore((s) => s.ids)
  const watch = useWatcherStore((s) => s.statuses)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const [place, setPlace] = useState<Place | null>(null)
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState<Set<string>>(new Set())
  const [active, setActive] = useState<string | null>(null)

  const selected = hosts.find((h) => h.id === value) ?? null
  const sections = useMemo(() => hostTreeSections({ hosts, groups, favoriteIds: favIds, query }), [hosts, groups, favIds, query])
  const searching = query.trim() !== ''
  const isOpen = (key: string): boolean => searching || open.has(key)
  /** Các dòng đang thấy, theo thứ tự trên màn hình (một máy ở ★ và ở nhóm của nó là 2 dòng). */
  const visible = sections.flatMap((s) => (isOpen(s.key) ? s.hosts.map((h) => ({ key: `${s.key}:${h.id}`, id: h.id })) : []))

  const metaOf = (h: HostDto): { path: string; user: string | null; color: string | null } => {
    const chain = groupChain(groups, h.groupId)
    return {
      path: chain.map((g) => g.name).join(' / '),
      user: h.username ?? [...chain].reverse().find((g) => g.username)?.username ?? null,
      color: [...chain].reverse().find((g) => g.color)?.color ?? null
    }
  }

  const measure = (): Place | null => {
    const r = btnRef.current?.getBoundingClientRect()
    if (!r) return null
    const width = Math.max(r.width, PANEL_MIN_W)
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
    const below = window.innerHeight - r.bottom - 12
    const above = r.top - 12
    // Lật lên chỉ khi bên dưới quá chật VÀ bên trên rộng hơn
    if (below < 260 && above > below) return { left, width, bottom: window.innerHeight - r.top + 6, maxH: Math.min(PANEL_MAX_H, above) }
    return { left, width, top: r.bottom + 6, maxH: Math.min(PANEL_MAX_H, below) }
  }

  const openPanel = (): void => {
    if (disabled) return
    const all = hostTreeSections({ hosts, groups, favoriteIds: favIds, query: '' })
    setQuery('')
    setOpen(hostTreeDefaultOpen(all, value || null))
    setActive(null)
    setPlace(measure())
  }
  const close = (refocus: boolean): void => {
    setPlace(null)
    if (refocus) btnRef.current?.focus()
  }
  const pick = (id: string): void => {
    onChange(id)
    close(true)
  }

  // Dòng tô sẵn: giữ dòng đang tô nếu còn thấy, không thì máy đang chọn, không thì dòng đầu
  useEffect(() => {
    if (!place) return
    if (active && visible.some((v) => v.key === active)) return
    const cur = visible.find((v) => v.id === value)
    setActive(cur?.key ?? visible[0]?.key ?? null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, query, open, sections])

  // Giữ dòng tô trong khung nhìn. Tự đặt scrollTop của CHÍNH danh sách, không dùng scrollIntoView:
  // hàm đó cuộn cả các khung cha (kể cả khung overflow:hidden) và làm trang trượt.
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !active) return
    const el = list.querySelector<HTMLElement>(`[data-k="${CSS.escape(active)}"]`)
    if (!el) return
    if (el.offsetTop < list.scrollTop) list.scrollTop = el.offsetTop - 4
    else if (el.offsetTop + el.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = el.offsetTop + el.offsetHeight - list.clientHeight + 4
  }, [active])

  // Bấm ra ngoài / đổi cỡ cửa sổ thì đóng; trang cuộn thì bám theo nút
  useEffect(() => {
    if (!place) return
    const onDown = (e: PointerEvent): void => {
      const target = e.target as Node
      if (panelRef.current?.contains(target) || btnRef.current?.contains(target)) return
      close(false)
    }
    const onScroll = (e: Event): void => {
      if (panelRef.current?.contains(e.target as Node)) return
      setPlace(measure())
    }
    const onResize = (): void => close(false)
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place !== null])

  const onKey = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close(true)
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (visible.length === 0) return
      const at = visible.findIndex((v) => v.key === active)
      const next = at < 0 ? 0 : Math.max(0, Math.min(visible.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))
      setActive(visible[next]!.key)
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const hit = visible.find((v) => v.key === active)
      if (hit) pick(hit.id)
    }
  }

  const toggle = (key: string): void =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  const selMeta = selected ? metaOf(selected) : null
  const selSt = selected ? watch[selected.id] : undefined
  const triggerLabel = selected?.label ?? (value && fallbackLabel ? fallbackLabel : hosts.length === 0 ? emptyLabel : t('hostpick.title'))

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="hts-trigger"
        data-open={place ? true : undefined}
        disabled={disabled || hosts.length === 0}
        aria-haspopup="listbox"
        aria-expanded={place !== null}
        onClick={() => (place ? close(false) : openPanel())}
        onKeyDown={(e) => {
          if (!place && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            openPanel()
          }
        }}
      >
        <span className="hts-tile" style={{ '--tone': selMeta?.color ?? 'var(--c-accent)' } as CSSProperties}>
          <ServerStack live={selSt?.ok === true} className="" size={22} />
          <span className="ui-classic-only">
            <HostGlyph color={selMeta?.color ?? 'var(--c-accent)'} />
          </span>
        </span>
        <span className="min-w-0 flex-1 text-left">
          <span className={`block truncate text-[13px] font-semibold ${selected || (value && fallbackLabel) ? 'text-content' : 'text-muted'}`}>{triggerLabel}</span>
          {selected && selMeta && (
            <span className="text-subtle block truncate text-[10.5px]">
              {selMeta.path ? `${selMeta.path} · ` : ''}
              <span className="font-mono">
                {selMeta.user ? `${selMeta.user}@` : ''}
                {selected.hostname}
              </span>
            </span>
          )}
        </span>
        <span className="hts-chev" aria-hidden>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 4.5 6 7.5 9 4.5" />
          </svg>
        </span>
      </button>

      {place &&
        createPortal(
          <div
            ref={panelRef}
            className="hts-panel ui-menu"
            style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxH }}
            onKeyDown={onKey}
          >
            <div className="hts-search">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" className="text-subtle shrink-0" aria-hidden>
                <circle cx="7" cy="7" r="4.6" />
                <path d="m10.5 10.5 3.5 3.5" />
              </svg>
              <input
                autoFocus
                value={query}
                placeholder={t('hostpick.search')}
                aria-label={t('hostpick.search')}
                aria-activedescendant={active ? `hts-${active}` : undefined}
                className="text-content placeholder:text-subtle min-w-0 flex-1 bg-transparent text-xs outline-none"
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button type="button" className="text-subtle hover:text-content shrink-0 text-xs" title={t('hostpick.clear')} onClick={() => setQuery('')}>
                  ✕
                </button>
              )}
            </div>

            <div ref={listRef} role="listbox" className="hts-list">
              {sections.length === 0 && <div className="text-muted px-3 py-6 text-center text-xs">{t('hostpick.noMatch', { q: query.trim() })}</div>}
              {sections.map((s) => {
                const fav = s.key === HOST_TREE_FAVORITES
                const name = fav ? t('hostpick.tabFavorite') : s.kind === 'ungrouped' ? t('hosts.ungrouped') : s.path.join(' / ')
                const gColor = s.kind === 'group' ? (groups.find((g) => g.id === s.key)?.color ?? null) : null
                const shown = isOpen(s.key)
                return (
                  <div key={s.key} className="hts-section">
                    <button
                      type="button"
                      className="hts-head"
                      aria-expanded={shown}
                      disabled={searching}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => toggle(s.key)}
                    >
                      <svg width="10" height="10" viewBox="0 0 10 10" className={`text-subtle shrink-0 transition-transform ${shown ? 'rotate-90' : ''}`} aria-hidden>
                        <path d="M3.5 2 7 5l-3.5 3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                      {fav ? (
                        <span className="text-warning shrink-0 text-[13px] leading-none">★</span>
                      ) : (
                        <span className="hts-gdot" style={{ background: gColor ?? 'color-mix(in srgb, var(--c-accent) 70%, transparent)' }} />
                      )}
                      <span className="text-content min-w-0 flex-1 truncate text-left text-xs font-semibold" title={name}>
                        {name}
                      </span>
                      <span className="hts-count">{s.hosts.length}</span>
                    </button>
                    {shown &&
                      s.hosts.map((h) => {
                        const k = `${s.key}:${h.id}`
                        const m = metaOf(h)
                        const st = watch[h.id]
                        const on = h.id === value
                        return (
                          <div
                            key={k}
                            id={`hts-${k}`}
                            data-k={k}
                            role="option"
                            aria-selected={on}
                            data-active={k === active || undefined}
                            className="hts-row"
                            style={{ '--tone': m.color ?? 'var(--c-accent)' } as CSSProperties}
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseEnter={() => setActive(k)}
                            onClick={() => pick(h.id)}
                          >
                            <span className="hp-icon">
                              <ServerStack live={st?.ok === true} className="" size={20} />
                              <span className="ui-classic-only">
                                <HostGlyph color={m.color} />
                              </span>
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="text-content block truncate text-[12.5px] font-semibold">{h.label}</span>
                              <span className="text-subtle block truncate font-mono text-[10px]">
                                {m.user ? `${m.user}@` : ''}
                                {h.hostname}
                              </span>
                            </span>
                            <HostTagChips host={h} inherited={false} short max={2} />
                            <span
                              className="hp-dot"
                              data-state={st === undefined ? 'unknown' : st.ok ? 'up' : 'down'}
                              title={st === undefined ? t('hostpick.statusUnknown') : st.ok ? t('watcher.up', { ms: st.latencyMs ?? '?' }) : t('watcher.down')}
                            />
                            <span className="hts-check" aria-hidden>
                              {on && (
                                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="m2.5 6.2 2.3 2.3 4.7-5" />
                                </svg>
                              )}
                            </span>
                          </div>
                        )
                      })}
                  </div>
                )
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}
