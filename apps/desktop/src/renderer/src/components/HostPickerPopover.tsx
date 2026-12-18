import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  groupChain,
  hostPickerView,
  pickerHighlight,
  pickerStep,
  HOST_PICKER_UNGROUPED,
  type GroupDto,
  type HostDto,
  type HostPickerTab
} from '@infra/shared'
import { useT } from '../i18n'
import { useDataStore } from '../stores/data'
import { useFavoritesStore } from '../stores/favorites'
import { useWatcherStore } from '../stores/watcher'
import { HostTagChips } from './HostTags'
import { HostGlyph } from './icons'
import { ServerStack } from './ServerStack'
import { MODAL_LAYER_ID } from './ui'

const OPEN_TERMINAL_KEY = 'infra.hostPicker.openTerminal'
const MAX_W = 640
/** Hẹp hơn mức này thì bỏ cột nhóm và nhãn trên dòng: ô tìm vẫn khớp tên nhóm. */
const COMPACT_W = 560
const DEFAULT_PORT: Partial<Record<HostDto['protocol'], number>> = { ssh: 22, telnet: 23, vnc: 5900, rdp: 3389 }
const NO_BADGES: ReadonlyMap<string, string> = new Map()

interface Placement {
  left: number
  width: number
  maxH: number
  /** Toạ độ X của mũi nhọn, tính từ mép trái hộp. */
  tailX: number
  below: boolean
  edge: number
}

/** Phần chung của hai kiểu hộp (neo vào nút / giữa cửa sổ). */
interface HostPickerProps {
  readonly title: string
  readonly subtitle: string
  /** Máy không chọn được, kèm nhãn nói vì sao (vd "Đã thêm"). */
  readonly marks: ReadonlyMap<string, string>
  readonly confirmLabel: string
  /** Nhãn nút chính khi ô "mở luôn terminal" đang tích. */
  readonly confirmOpenLabel?: string
  readonly openTerminalOption?: boolean
  readonly onPick: (host: HostDto, openTerminal: boolean) => void
  readonly onClose: () => void
}

/** Thêm cho hộp giữa cửa sổ (hộp chọn host do plugin hỏi). */
interface HostPickerDialogExtras {
  /**
   * Chỉ những máy này hiện ra và được đếm (vd plugin chỉ nhắm được host SSH). Truyền hàm ổn định
   * (khai ở module), không tạo mới mỗi lần render.
   */
  readonly allow?: (host: HostDto) => boolean
  /** Dòng tô sẵn lúc mở (vd host plugin gợi ý). */
  readonly initialId?: string | null
  /** Nhãn nhấn mạnh thêm trên dòng (vd "Gợi ý"), không khoá dòng như `marks`. */
  readonly badges?: ReadonlyMap<string, string>
  /** Icon đầu hộp thay cho chồng server (vd icon của plugin đang hỏi). */
  readonly headIcon?: ReactNode
  /** Khối nằm giữa đầu hộp và tab (vd câu hỏi của plugin). */
  readonly notice?: ReactNode
  /** Dòng chữ nhỏ ở đáy hộp, cạnh hai nút. */
  readonly footnote?: ReactNode
  /** Câu khi không có máy nào chọn được, thay cho "Chưa có server nào". */
  readonly emptyText?: string
}

/**
 * Hộp "Chọn server" neo vào một nút, thay cho `<select>` gốc.
 *
 * Vì sao không dùng `<select>`: danh sách xổ ra của nó là popup do hệ điều hành vẽ. Trên Windows nó
 * lấy nền của chính ô select (ô "+" có nền trong suốt → popup nền trắng) nhưng chữ lại ăn màu chữ
 * của app (tím nhạt), nên chữ gần như chìm vào nền. Popup gốc cũng không có ô tìm, không có nhóm:
 * với vài chục máy trở lên thì phải cuộn mò.
 *
 * Không phải modal: không phủ nền, bấm ra ngoài là đóng, Esc đóng và trả focus về nút. Bàn phím:
 * focus nằm ở ô tìm, ↑/↓ đổi dòng, Enter chọn; nhấp đúp một dòng cũng chọn luôn.
 */
export function HostPickerPopover({ anchorRef, ...props }: HostPickerProps & { readonly anchorRef: RefObject<HTMLElement | null> }) {
  const { onClose } = props
  const [place, setPlace] = useState<Placement | null>(null)
  const boxRef = useRef<HTMLDivElement | null>(null)

  // Đặt hộp: mặc định mở LÊN trên nút (nút "+" nằm sát đáy khung chat), mũi nhọn chỉ đúng nút
  useLayoutEffect(() => {
    const measure = (): void => {
      const a = anchorRef.current?.getBoundingClientRect()
      if (!a) return
      const vw = window.innerWidth
      const vh = window.innerHeight
      const cx = a.left + a.width / 2
      // Nằm trong cột chứa nút (vd dock chat AI) thì vừa đúng bề ngang cột đó, không lấn sang trang
      const bound = anchorRef.current?.closest('[data-picker-bound]')?.getBoundingClientRect()
      const width = bound ? Math.min(MAX_W, Math.max(300, bound.width - 16)) : Math.min(MAX_W, vw - 16)
      const left = bound
        ? Math.max(8, Math.min(vw - width - 8, bound.left + (bound.width - width) / 2))
        : Math.max(8, Math.min(vw - width - 8, cx - width * 0.72))
      const above = a.top - 22
      const belowSpace = vh - a.bottom - 22
      const below = above < 320 && belowSpace > above
      setPlace({
        left,
        width,
        maxH: Math.max(240, Math.min(560, below ? belowSpace : above)),
        tailX: Math.max(22, Math.min(width - 22, cx - left)),
        below,
        edge: below ? a.bottom + 12 : vh - a.top + 12
      })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [anchorRef])

  // Bấm ra ngoài là đóng. Bấm lại chính nút neo thì để nút tự bật/tắt, không đóng ở đây
  // (đóng ở đây rồi nút lại mở ra = hộp không bao giờ đóng được bằng nút).
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      const target = e.target as Node
      if (boxRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      onClose()
    }
    window.addEventListener('mousedown', onDown, true)
    return () => window.removeEventListener('mousedown', onDown, true)
  }, [anchorRef, onClose])

  // Trả focus về nút khi đóng: người dùng bàn phím không bị rơi về đầu trang
  useEffect(() => {
    const anchor = anchorRef.current
    return () => anchor?.focus({ preventScroll: true })
  }, [anchorRef])

  if (!place) return null
  return createPortal(
    <HostPickerBox
      {...props}
      boxRef={boxRef}
      width={place.width}
      maxH={place.maxH}
      className="fixed z-[90]"
      below={place.below}
      tailX={place.tailX}
      position={place.below ? { left: place.left, top: place.edge } : { left: place.left, bottom: place.edge }}
    />,
    document.body
  )
}

/** Cỡ hộp giữa cửa sổ: rộng như hộp neo, chừa lề để vẫn thấy đây là hộp nổi trên app. */
function dialogSize(): { width: number; maxH: number } {
  return { width: Math.min(MAX_W, window.innerWidth - 32), maxH: Math.max(240, Math.min(600, window.innerHeight - 48)) }
}

/**
 * Cùng hộp "Chọn server", nhưng nằm GIỮA cửa sổ, phủ nền như một hộp thoại: dành cho câu hỏi không
 * đến từ một nút nào của app (vd plugin gọi `hosts.pick`).
 *
 * Khác hộp neo: bấm ra ngoài KHÔNG đóng (bấm hụt không được thành câu trả lời "không"), chỉ Esc /
 * nút Huỷ / × mới đóng. Esc được bắt ở pha capture của `window` để luôn tới hộp này trước các
 * `Modal` đang mở bên dưới (chúng cũng nghe Esc ở `window`), kể cả khi focus đã rời ô tìm.
 */
export function HostPickerDialog(props: HostPickerProps & HostPickerDialogExtras) {
  const { onClose } = props
  const [size, setSize] = useState(dialogSize)
  const [layer] = useState(() => document.getElementById(MODAL_LAYER_ID))
  const boxRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const onResize = (): void => setSize(dialogSize())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  const node = (
    <div
      className={`${layer ? 'absolute' : 'fixed'} inset-0 z-50 flex items-center justify-center bg-black/60 p-4`}
      // Bấm nền không đóng và không lấy mất focus của ô tìm (↑/↓/Enter vẫn chạy tiếp)
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) e.preventDefault()
      }}
    >
      <HostPickerBox {...props} boxRef={boxRef} width={size.width} maxH={size.maxH} className="relative" modal />
    </div>
  )
  return createPortal(node, layer ?? document.body)
}

/** Thân hộp: đầu, tab + ô tìm, cột nhóm + danh sách, đáy. Hai kiểu hộp chỉ khác chỗ đặt. */
function HostPickerBox({
  title,
  subtitle,
  marks,
  confirmLabel,
  confirmOpenLabel,
  openTerminalOption = false,
  onPick,
  onClose,
  allow,
  initialId = null,
  badges = NO_BADGES,
  headIcon,
  notice,
  footnote,
  emptyText: emptyOverride,
  boxRef,
  width,
  maxH,
  className,
  position,
  below = false,
  tailX,
  modal = false
}: HostPickerProps &
  HostPickerDialogExtras & {
    readonly boxRef: RefObject<HTMLDivElement | null>
    readonly width: number
    readonly maxH: number
    readonly className: string
    readonly position?: CSSProperties
    readonly below?: boolean
    /** Có thì vẽ mũi nhọn chỉ vào nút neo. */
    readonly tailX?: number
    readonly modal?: boolean
  }) {
  const t = useT()
  const allHosts = useDataStore((s) => s.hosts)
  const groups = useDataStore((s) => s.groups)
  const favIds = useFavoritesStore((s) => s.ids)
  const toggleFav = useFavoritesStore((s) => s.toggle)
  const watch = useWatcherStore((s) => s.statuses)
  const hosts = useMemo(() => (allow ? allHosts.filter(allow) : allHosts), [allHosts, allow])

  const [tab, setTab] = useState<HostPickerTab>('all')
  const [groupKey, setGroupKey] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(initialId)
  const [openTerminal, setOpenTerminal] = useState(() => localStorage.getItem(OPEN_TERMINAL_KEY) === '1')

  const listRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  const view = useMemo(
    () => hostPickerView({ hosts, groups, favoriteIds: favIds, tab, groupKey, query }),
    [hosts, groups, favIds, tab, groupKey, query]
  )
  const ids = useMemo(() => view.list.map((h) => h.id), [view.list])
  const disabled = useMemo(() => new Set(marks.keys()), [marks])
  const activeIndex = pickerHighlight(ids, disabled, activeId)
  const current = activeIndex >= 0 ? view.list[activeIndex]! : null

  // Giữ dòng đang chọn trong tầm nhìn — tự chỉnh scrollTop của danh sách, KHÔNG scrollIntoView:
  // hàm đó cuộn luôn cả các khung cha (kể cả khung overflow:hidden) và làm cả app trượt đi.
  // Chạy cả khi đổi cỡ hộp (dòng chọn sẵn ở cuối danh sách dài phải hiện ra ngay lúc mở).
  useEffect(() => {
    const list = listRef.current
    const row = list?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`)
    if (!list || !row) return
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 4
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight + 4
    }
  }, [activeIndex, width, maxH])

  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups])
  const compact = width < COMPACT_W
  const hasGroups = view.groupRows.some((r) => r.key !== HOST_PICKER_UNGROUPED)
  const showGroups = !compact && hasGroups

  const confirm = (id: string | null | undefined = current?.id): void => {
    if (!id || disabled.has(id)) return
    const host = hosts.find((h) => h.id === id)
    if (host) onPick(host, openTerminalOption && openTerminal)
  }

  const emptyText = (): string => {
    if (hosts.length === 0) return emptyOverride ?? t('hostpick.empty')
    if (view.matched > 0) return t('hostpick.noMatchGroup')
    if (query.trim()) return t('hostpick.noMatch', { q: query.trim() })
    if (tab === 'recent') return t('hostpick.emptyRecent')
    if (tab === 'favorite') return t('hostpick.emptyFavorite')
    return emptyOverride ?? t('hostpick.empty')
  }

  const tabs: { id: HostPickerTab; label: string; icon: string }[] = [
    { id: 'all', label: t('hostpick.tabAll'), icon: 'all' },
    { id: 'recent', label: t('hostpick.tabRecent'), icon: 'recent' },
    { id: 'favorite', label: t('hostpick.tabFavorite'), icon: 'star' }
  ]

  const style: CSSProperties = {
    ...position,
    width,
    maxHeight: maxH,
    // Nhiều máy: cao cố định, gõ tìm / đổi nhóm không làm mép trên nhảy lên nhảy xuống
    height: hosts.length > 6 ? Math.min(maxH, modal ? 600 : 560) : undefined
  }

  return (
    <div
      ref={boxRef}
      role="dialog"
      aria-modal={modal || undefined}
      aria-label={title}
      className={`hp-box ui-dialog bg-elevated border-edge-strong ${className} flex flex-col rounded-xl border shadow-2xl`}
      data-below={below || undefined}
      style={style}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onClose()
          return
        }
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          const next = pickerStep(ids, disabled, activeIndex, e.key === 'ArrowDown' ? 1 : -1)
          if (next >= 0) setActiveId(ids[next]!)
          return
        }
        if (e.key === 'Enter' && e.target === searchRef.current && !e.nativeEvent.isComposing) {
          e.preventDefault()
          confirm()
        }
      }}
    >
      {tailX !== undefined && <span className="hp-tail" style={{ left: tailX }} aria-hidden="true" />}

      {/* Đầu hộp */}
      <div className="flex shrink-0 items-start gap-3 px-4 pt-3.5 pb-3">
        <span className="hp-head-icon" style={{ '--tone': 'var(--c-accent)' } as CSSProperties}>
          {headIcon ?? (
            <>
              <ServerStack live className="" size={34} />
              <span className="ui-classic-only">
                <HostGlyph color="var(--c-accent)" />
              </span>
            </>
          )}
        </span>
        <span className="min-w-0 flex-1">
          <span className="text-content block text-[15px] leading-tight font-semibold">{title}</span>
          {/* Cửa sổ thấp: bỏ dòng mô tả, nhường chỗ cho danh sách */}
          {maxH >= 460 && <span className="text-subtle mt-0.5 block text-[11px] leading-snug">{subtitle}</span>}
        </span>
        <button
          type="button"
          onClick={onClose}
          title={`${t('common.close')} (Esc)`}
          aria-label={t('common.close')}
          className="text-subtle hover:bg-hover hover:text-content -mt-0.5 -mr-1 shrink-0 rounded px-1.5 py-0.5 text-base leading-none"
        >
          ×
        </button>
      </div>

      {notice && <div className="shrink-0 px-4 pb-3">{notice}</div>}

      {/* Tab + ô tìm */}
      <div className="shrink-0 space-y-2.5 px-4 pb-3">
        <div className="hp-tabs" role="tablist">
          {tabs.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={tab === x.id}
              className="hp-tab"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setTab(x.id)
                setGroupKey(null)
                searchRef.current?.focus()
              }}
            >
              {!compact && <TabIcon name={x.icon} />}
              <span className="truncate">{x.label}</span>
              <span className="hp-count">{view.tabCounts[x.id]}</span>
            </button>
          ))}
        </div>
        <label className="ui-field hp-search border-edge-strong bg-input focus-within:border-accent flex items-center gap-2 rounded-lg border px-3">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" className="text-subtle shrink-0" aria-hidden="true">
            <circle cx="7" cy="7" r="4.6" />
            <path d="M10.5 10.5 14 14" strokeLinecap="round" />
          </svg>
          <input
            ref={searchRef}
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('hostpick.search')}
            aria-label={t('hostpick.search')}
            aria-controls="hp-list"
            aria-activedescendant={current ? `hp-opt-${current.id}` : undefined}
            className="text-content placeholder:text-subtle min-w-0 flex-1 bg-transparent py-2 text-[13px] outline-none"
          />
          {query && (
            <button
              type="button"
              className="text-subtle hover:text-content shrink-0 text-sm leading-none"
              aria-label={t('hostpick.clear')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => setQuery('')}
            >
              ×
            </button>
          )}
        </label>
        {/* Hẹp (dock chat): cột nhóm thành một hàng chip cuộn ngang */}
        {compact && hasGroups && (
          <div
            className="ui-chiprow hp-gchips flex gap-1.5 overflow-x-auto"
            role="group"
            aria-label={t('hostpick.groups')}
            onWheel={(e) => {
              if (e.deltaY) e.currentTarget.scrollLeft += e.deltaY
            }}
          >
            <GroupChipButton name={t('hostpick.allServers')} count={view.matched} on={groupKey === null} onClick={() => setGroupKey(null)} />
            {view.groupRows.map((r) => (
              <GroupChipButton
                key={r.key}
                name={r.key === HOST_PICKER_UNGROUPED ? t('hosts.ungrouped') : r.name}
                color={r.key === HOST_PICKER_UNGROUPED ? null : (groupById.get(r.key)?.color ?? null)}
                count={r.count}
                on={groupKey === r.key}
                onClick={() => setGroupKey(groupKey === r.key ? null : r.key)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Cột nhóm + danh sách máy */}
      <div className="border-edge flex min-h-0 flex-1 border-t">
        {showGroups && (
          <nav className="hp-groups border-edge w-44 shrink-0 overflow-y-auto border-r p-2" aria-label={t('hostpick.groups')}>
            <GroupButton name={t('hostpick.allServers')} color="var(--c-accent)" count={view.matched} depth={0} on={groupKey === null} onClick={() => setGroupKey(null)} />
            {view.groupRows.map((r) => (
              <GroupButton
                key={r.key}
                name={r.key === HOST_PICKER_UNGROUPED ? t('hosts.ungrouped') : r.name}
                color={r.key === HOST_PICKER_UNGROUPED ? null : (groupById.get(r.key)?.color ?? null)}
                count={r.count}
                depth={r.depth}
                on={groupKey === r.key}
                onClick={() => setGroupKey(groupKey === r.key ? null : r.key)}
              />
            ))}
          </nav>
        )}

        <div ref={listRef} id="hp-list" role="listbox" aria-label={title} className="hp-list relative min-w-0 flex-1 overflow-y-auto p-2">
          {view.list.length === 0 ? (
            <p className="text-subtle px-3 py-8 text-center text-xs">{emptyText()}</p>
          ) : (
            view.list.map((h, i) => {
              const chain = groupChain(groups, h.groupId)
              const leaf = chain.at(-1) ?? null
              const color = [...chain].reverse().find((g) => g.color)?.color ?? null
              const user = h.username ?? [...chain].reverse().find((g) => g.username)?.username ?? null
              const port = h.port !== DEFAULT_PORT[h.protocol] && h.protocol !== 'serial' ? `:${h.port}` : ''
              const mark = marks.get(h.id)
              const badge = badges.get(h.id)
              const fav = favIds.includes(h.id)
              const st = watch[h.id]
              const on = i === activeIndex
              return (
                <div
                  key={h.id}
                  id={`hp-opt-${h.id}`}
                  role="option"
                  data-idx={i}
                  aria-selected={on}
                  aria-disabled={mark ? true : undefined}
                  className="hp-row"
                  style={{ '--tone': color ?? 'var(--c-accent)' } as CSSProperties}
                  title={mark}
                  // Giữ focus ở ô tìm: bấm chuột chọn dòng xong vẫn dùng ↑/↓/Enter tiếp được
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => !mark && setActiveId(h.id)}
                  onDoubleClick={() => confirm(h.id)}
                >
                  <span className="hp-icon">
                    <ServerStack live={st?.ok === true} className="" size={26} />
                    <span className="ui-classic-only">
                      <HostGlyph color={color} />
                    </span>
                  </span>
                  <span
                    className="hp-dot"
                    data-state={st === undefined ? 'unknown' : st.ok ? 'up' : 'down'}
                    title={
                      st === undefined
                        ? t('hostpick.statusUnknown')
                        : st.ok
                          ? t('watcher.up', { ms: st.latencyMs ?? '?' })
                          : t('watcher.down')
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="text-content block truncate text-[13px] font-semibold">{h.label}</span>
                    <span className="text-subtle block truncate font-mono text-[10.5px]">
                      {user ? `${user}@` : ''}
                      {h.hostname}
                      {port}
                    </span>
                  </span>
                  {/* Nhãn: lý do khoá dòng đứng đầu và không bao giờ bị cắt; tên nhóm co lại trước */}
                  <span className="flex max-w-[52%] min-w-0 shrink-0 items-center justify-end gap-1 overflow-hidden">
                    {mark && <span className="hp-chip hp-chip-mark">{mark}</span>}
                    {badge && <span className="hp-chip hp-chip-hint">{badge}</span>}
                    {/* Nhóm đã tên "Production" thì chip nhóm nói đủ, không nhắc lại phần kế thừa. Khung hẹp
                        không có chip nhóm nên luôn hiện, bản viết tắt. */}
                    <HostTagChips host={h} inherited={compact || leaf?.name.trim().toLowerCase() !== 'production'} short={compact} max={compact ? 1 : 2} />
                    {!compact && h.protocol !== 'ssh' && <span className="hp-chip shrink-0">{h.protocol.toUpperCase()}</span>}
                    {!compact && leaf && <GroupChip group={leaf} color={color} />}
                  </span>
                  <button
                    type="button"
                    className="hp-star"
                    data-on={fav || undefined}
                    aria-pressed={fav}
                    title={fav ? t('hostpick.favRemove') : t('hostpick.favAdd')}
                    aria-label={fav ? t('hostpick.favRemove') : t('hostpick.favAdd')}
                    onClick={(e) => {
                      e.stopPropagation()
                      toggleFav(h.id)
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        d="M12 3.2l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.4 9.5l6-.8z"
                        strokeWidth="1.6"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </button>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Đáy hộp */}
      <div className="border-edge flex shrink-0 flex-wrap items-center gap-2 border-t px-4 py-3">
        {openTerminalOption && (
          <label className={`text-muted flex min-w-0 cursor-pointer items-center gap-2 text-xs ${compact ? 'w-full' : ''}`}>
            <input
              type="checkbox"
              className="accent-[var(--c-accent)]"
              checked={openTerminal}
              onChange={(e) => {
                setOpenTerminal(e.target.checked)
                localStorage.setItem(OPEN_TERMINAL_KEY, e.target.checked ? '1' : '0')
              }}
            />
            <span className="truncate">{t('hostpick.openTerminal')}</span>
          </label>
        )}
        {footnote ? <span className={`text-subtle min-w-0 flex-1 text-[11px] leading-snug ${compact ? 'basis-full' : ''}`}>{footnote}</span> : <span className="flex-1" />}
        <button type="button" onClick={onClose} className="ui-btn ui-btn-default border-edge-strong text-muted hover:bg-hover rounded-lg border px-4 py-1.5 text-sm font-medium">
          {t('common.cancel')}
        </button>
        <button
          type="button"
          disabled={!current}
          onClick={() => confirm()}
          className="ui-btn ui-btn-primary bg-accent hover:bg-accent-hover inline-flex items-center gap-2 rounded-lg px-4 py-1.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          {openTerminalOption && openTerminal && confirmOpenLabel ? confirmOpenLabel : confirmLabel}
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </div>
  )
}

function GroupButton({
  name,
  color = null,
  count,
  depth,
  on,
  onClick
}: {
  readonly name: string
  readonly color?: string | null
  readonly count: number
  readonly depth: number
  readonly on: boolean
  readonly onClick: () => void
}) {
  return (
    <button
      type="button"
      className="hp-group"
      aria-pressed={on}
      data-empty={count === 0 || undefined}
      style={{ paddingLeft: 8 + depth * 12 }}
      title={name}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {depth === 0 ? (
        <span className="hp-group-dot" style={color ? { background: color } : undefined} aria-hidden="true" />
      ) : (
        <span className="text-subtle w-2 shrink-0 text-[10px]" aria-hidden="true">
          └
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-left">{name}</span>
      <span className="hp-count">{count}</span>
    </button>
  )
}

function GroupChipButton({
  name,
  color = null,
  count,
  on,
  onClick
}: {
  readonly name: string
  readonly color?: string | null
  readonly count: number
  readonly on: boolean
  readonly onClick: () => void
}) {
  return (
    <button
      type="button"
      className="hp-gchip"
      aria-pressed={on}
      data-empty={count === 0 || undefined}
      title={name}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {color && <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden="true" />}
      <span className="max-w-[9rem] truncate">{name}</span>
      <span className="hp-count">{count}</span>
    </button>
  )
}

function GroupChip({ group, color }: { readonly group: GroupDto; readonly color: string | null }) {
  return (
    <span className="hp-chip min-w-0" title={group.name}>
      {color && <span className="size-1.5 shrink-0 rounded-full" style={{ background: color }} />}
      <span className="truncate">{group.name}</span>
    </span>
  )
}

function TabIcon({ name }: { readonly name: string }) {
  const common = { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': true } as const
  if (name === 'recent')
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="6" />
        <path d="M8 4.6V8l2.3 1.6" strokeLinecap="round" />
      </svg>
    )
  if (name === 'star')
    return (
      <svg {...common} strokeLinejoin="round">
        <path d="M8 1.9l1.8 3.7 4 .6-2.9 2.8.7 4-3.6-1.9-3.6 1.9.7-4-2.9-2.8 4-.6z" />
      </svg>
    )
  return (
    <svg {...common}>
      <rect x="2" y="2" width="12" height="4.6" rx="1.3" />
      <rect x="2" y="9.4" width="12" height="4.6" rx="1.3" />
    </svg>
  )
}
