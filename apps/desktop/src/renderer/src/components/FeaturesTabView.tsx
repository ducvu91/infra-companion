import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PluginV2Dto } from '@infra/shared'
import { TOOLS, TOOL_CATEGORIES, openTool, splitMenuLabel, toolKey, type ToolCategory } from '../lib/toolCatalog'
import { TOOL_ART, artFeatures, artFeaturesBanner } from '../lib/toolArt'
import { useLocaldevStore } from '../stores/localdev'
import { pluginText, pluginsWithPages, usePluginsV2Store } from '../stores/pluginsV2'
import { useSettingsStore } from '../stores/settings'
import { useTabsStore } from '../stores/tabs'
import { CategoryGlyph, SearchIcon } from './icons'
import { PluginIcon } from './plugins/PluginIcon'
import { toneStyle } from './surface'
import { useT, type I18nKey } from '../i18n'

/**
 * Tab "Tất cả tính năng" — nơi ở chính thức của mọi công cụ.
 *
 * Menu `⋯` chỉ giữ những thứ dùng hằng ngày; danh sách đầy đủ ở đây, chia nhóm, có mô tả và ô
 * tìm kiếm. Một dropdown hai chục dòng là dropdown không ai đọc — chưa kể nó chỉ dài thêm mãi.
 * Công cụ MỚI vào thẳng đây, không chen vào menu.
 *
 * Bố cục: đầu trang (biểu tượng + tên + câu giới thiệu + ô tìm, `Ctrl+K` để nhảy vào ô tìm),
 * rồi từng nhóm có tiêu đề + một câu mô tả + nút gập (nhớ theo máy). Mỗi công cụ là một thẻ:
 * hình, tên, mô tả 2 dòng (rê chuột xem đủ), mũi tên. Theme Neon thêm hình riêng cho từng công
 * cụ, ảnh trang trí ở đầu trang và quầng sáng; theme khác giữ emoji và vẻ phẳng.
 */

/** Một câu giải thích dưới tên mỗi nhóm. */
const CATEGORY_DESC: Record<ToolCategory, I18nKey> = {
  session: 'features.catSessionDesc',
  fleet: 'features.catFleetDesc',
  diagnostics: 'features.catDiagnosticsDesc',
  security: 'features.catSecurityDesc',
  data: 'features.catDataDesc',
  app: 'features.catAppDesc'
}

const FOLDED_KEY = 'infra.features.folded'
const IS_MAC = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)
/** Nhóm "Plugin" không nằm trong danh mục công cụ (nội dung là plugin user đã cài) nhưng gập/mở như mọi nhóm. */
const PLUGINS_SECTION = 'plugins'
type SectionId = ToolCategory | typeof PLUGINS_SECTION
const NO_PLUGINS: readonly PluginV2Dto[] = []

function readFolded(): SectionId[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FOLDED_KEY) || '[]') as unknown
    return Array.isArray(raw) ? raw.filter((v): v is SectionId => v === PLUGINS_SECTION || TOOL_CATEGORIES.some((c) => c.id === v)) : []
  } catch {
    return []
  }
}

function ChevronRight() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true" className="ui-feature-go shrink-0">
      <path d="M6 3.5 10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** Mũi tên gập nhóm: chỉ lên khi đang mở (bấm là gập), xoay xuống khi đã gập. */
function FoldChevron({ open }: { open: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden="true"
      className={`shrink-0 transition-transform ${open ? '' : 'rotate-180'}`}
    >
      <path d="M3.5 10 8 5.5 12.5 10" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Một thẻ công cụ. `id` = khoá trong `TOOL_ART` (toolKey, hoặc `localdev`; thẻ plugin dùng `plugins`
 * để cùng màu với Plugin Center). `visual` thay cho hình/emoji (vd icon riêng của plugin).
 */
function FeatureCard({
  id,
  icon,
  visual,
  name,
  desc,
  onClick
}: {
  readonly id: string
  readonly icon: string
  readonly visual?: ReactNode
  readonly name: string
  readonly desc: string
  readonly onClick: () => void
}) {
  const look = TOOL_ART[id]
  return (
    <button
      type="button"
      onClick={onClick}
      title={desc}
      style={toneStyle(look?.tone)}
      // Móc cho theme (đổi icon theo công cụ). Thẻ plugin có hình riêng (`visual`) không phải công cụ
      // "plugins" nên không gắn, kẻo theme thay mất icon của plugin.
      data-tool={visual ? undefined : id}
      className="ui-feature group border-edge bg-panel hover:border-accent/60 hover:bg-hover flex w-full min-w-0 items-center gap-3 rounded-md border px-3 py-2.5 text-left"
    >
      <span className="ui-feature-icon flex size-10 shrink-0 items-center justify-center">
        {visual ?? (look?.art ? (
          <>
            <img src={look.art} alt="" width={40} height={40} data-tool-art={id} className="ui-neon-only size-10" draggable={false} />
            <span className="ui-classic-only text-xl leading-none">{icon}</span>
          </>
        ) : (
          <span className="text-xl leading-none">{icon}</span>
        ))}
      </span>
      <span className="min-w-0 flex-1">
        <span className="text-content block truncate text-[13px] font-semibold">{name}</span>
        <span className="text-subtle mt-0.5 line-clamp-2 text-[11px] leading-snug">{desc}</span>
      </span>
      <span className="text-subtle group-hover:text-content">
        <ChevronRight />
      </span>
    </button>
  )
}

export function FeaturesTabView({ active }: { active: boolean }) {
  const t = useT()
  const openLocaldevTab = useTabsStore((s) => s.openLocaldevTab)
  const localdevEnabled = useLocaldevStore((s) => s.enabled)
  const lang = useSettingsStore((s) => s.language)
  // Theo store: bật / tắt / gỡ / cài plugin (kể cả từ main qua onChanged) là nhóm Plugin đổi theo
  const overview = usePluginsV2Store((s) => s.overview)
  const installed = overview?.plugins ?? NO_PLUGINS
  const withPages = useMemo(() => pluginsWithPages(installed), [installed])
  const [query, setQuery] = useState('')
  const [folded, setFolded] = useState<SectionId[]>(readFolded)
  const searchRef = useRef<HTMLInputElement>(null)

  // Ctrl+K (⌘K) nhảy vào ô tìm — chỉ khi tab này đang hiện, để không giành phím của terminal
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active])

  const toggleFold = (id: SectionId): void => {
    setFolded((cur) => {
      const next = cur.includes(id) ? cur.filter((c) => c !== id) : [...cur, id]
      try {
        localStorage.setItem(FOLDED_KEY, JSON.stringify(next))
      } catch {
        /* không lưu được thì chỉ mất phần nhớ, gập/mở vẫn chạy */
      }
      return next
    })
  }

  const needle = query.trim().toLowerCase()
  const searching = needle !== ''
  const matches = (name: string, desc: string): boolean =>
    !searching || name.toLowerCase().includes(needle) || desc.toLowerCase().includes(needle)

  const groups = TOOL_CATEGORIES.map((category) => ({
    category,
    tools: TOOLS.filter((tool) => tool.category === category.id).filter((tool) => {
      const { name } = splitMenuLabel(t(tool.menuKey))
      return matches(name, t(tool.descKey))
    })
  }))

  const localdevName = splitMenuLabel(t('menu.localdev'))
  const showLocaldev = localdevEnabled && matches(localdevName.name, t('features.dLocaldev'))
  // Local dev không nằm trong danh mục (chỉ có khi đã bật ở Cài đặt) nhưng vẫn phải tìm thấy
  // được ở đây → tính vào số mục của nhóm nó thuộc về
  const sections: { id: SectionId; title: string; desc: string; count: number; cards: ReactNode[] }[] = groups.map(({ category, tools }) => ({
    id: category.id,
    title: t(category.titleKey),
    desc: t(CATEGORY_DESC[category.id]),
    count: tools.length + (category.id === 'app' && showLocaldev ? 1 : 0),
    cards: [
      ...tools.map((tool) => {
        const { icon, name } = splitMenuLabel(t(tool.menuKey))
        return <FeatureCard key={tool.id} id={toolKey(tool)} icon={icon} name={name} desc={t(tool.descKey)} onClick={() => openTool(tool)} />
      }),
      ...(category.id === 'app' && showLocaldev
        ? [<FeatureCard key="localdev" id="localdev" icon={localdevName.icon} name={localdevName.name} desc={t('features.dLocaldev')} onClick={() => openLocaldevTab()} />]
        : [])
    ]
  }))

  // Nhóm Plugin: mỗi plugin đang chạy có trang là một thẻ, bấm mở trang đầu tiên của nó. Ô tìm khớp
  // cả tên các trang, nhãn và tác giả. Chưa có plugin nào thì một thẻ dẫn tới Plugin Center.
  const pluginCards = withPages.flatMap((p) => {
    const first = p.tabs[0]!
    const pages = p.tabs.map((page) => pluginText(page, lang))
    const desc = p.description?.trim() || t('features.pluginOpen', { page: pages[0]! })
    if (searching && ![p.name, desc, ...pages, ...p.tags, p.author ?? ''].some((s) => s.toLowerCase().includes(needle))) return []
    return [
      <FeatureCard
        key={`plugin:${p.id}`}
        id="plugins"
        icon="🧩"
        visual={
          // Cỡ theo thẻ công cụ bên cạnh: Neon dùng hình 40px, Tối/Sáng dùng emoji cỡ chữ (icon to bằng cả ô thì nặng hơn hẳn)
          <>
            <span className="ui-neon-only flex">
              <PluginIcon plugin={p} size={40} />
            </span>
            <span className="ui-classic-only flex">
              <PluginIcon plugin={p} size={26} />
            </span>
          </>
        }
        name={p.name}
        desc={desc}
        onClick={() => useTabsStore.getState().openPluginTab(p.id, first.id)}
      />
    ]
  })
  const pluginSection: (typeof sections)[number] = { id: PLUGINS_SECTION, title: t('features.catPlugins'), desc: t('features.catPluginsDesc'), count: pluginCards.length, cards: pluginCards }
  // Chưa nạp xong danh sách plugin thì chưa nói "chưa cài plugin nào"
  if (withPages.length === 0 && overview) {
    const none = installed.length === 0
    const name = t(none ? 'features.pluginsFind' : 'features.pluginsManage')
    const desc = t(none ? 'features.pluginsFindDesc' : 'features.pluginsManageDesc')
    if (matches(name, desc)) {
      pluginSection.cards = [
        <FeatureCard key="plugins-empty" id="plugins" icon="🧩" name={name} desc={desc} onClick={() => usePluginsV2Store.getState().openCenter(none ? 'market' : 'installed')} />
      ]
    }
  }
  sections.push(pluginSection)
  const shown = sections.filter((s) => s.cards.length > 0)

  return (
    <div className={`ui-features bg-app absolute inset-0 flex flex-col ${active ? '' : 'hidden'}`}>
      <div className="@container min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1280px] px-5 pb-8">
          {/* ════ Đầu trang ════ */}
          <header className="ui-features-head relative flex flex-wrap items-center gap-x-8 gap-y-3 py-5">
            {/* Ảnh trang trí (Neon, cửa sổ đủ rộng): nằm dưới chữ, không nhận chuột */}
            <img src={artFeaturesBanner} alt="" data-tool-art="features-banner" className="ui-neon-only ui-features-banner pointer-events-none absolute right-0 bottom-0 hidden h-full @6xl:block" draggable={false} />
            <div className="relative flex min-w-0 items-center gap-4">
              <span className="ui-features-logo border-edge bg-panel flex size-12 shrink-0 items-center justify-center rounded-xl border">
                <img src={artFeatures} alt="" width={32} height={32} data-tool-art="features" className="ui-neon-only size-8" draggable={false} />
                <span className="ui-classic-only text-content text-xl leading-none">⊞</span>
              </span>
              <div className="min-w-0">
                <h1 className="ui-features-title text-content text-lg leading-tight font-semibold">{t('features.title')}</h1>
                <p className="text-subtle mt-0.5 text-xs">{t('features.subtitle')}</p>
              </div>
            </div>
            <label className="ui-features-search border-edge bg-input text-subtle relative flex w-full max-w-md items-center gap-2 rounded-md border px-3 py-1.5 focus-within:border-[var(--c-accent)]">
              <SearchIcon />
              <input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && query) {
                    e.stopPropagation()
                    setQuery('')
                  }
                }}
                placeholder={t('features.search')}
                className="text-content placeholder:text-subtle min-w-0 flex-1 bg-transparent text-sm outline-none"
              />
              <kbd className="border-edge text-subtle shrink-0 rounded border px-1.5 py-px font-sans text-[10px]">{IS_MAC ? '⌘ K' : 'Ctrl + K'}</kbd>
            </label>
          </header>

          {/* ════ Từng nhóm ════ */}
          {shown.length === 0 ? (
            <p className="text-subtle py-10 text-center text-xs">{t('features.noMatch')}</p>
          ) : (
            shown.map((section) => {
              // Đang tìm thì mở hết: kết quả nằm trong nhóm đã gập là kết quả không ai thấy
              const open = searching || !folded.includes(section.id)
              return (
                <section key={section.id} className="mt-4 first:mt-0">
                  <button
                    type="button"
                    aria-expanded={open}
                    disabled={searching}
                    onClick={() => toggleFold(section.id)}
                    title={searching ? undefined : t(open ? 'features.fold' : 'features.unfold')}
                    className="ui-features-cat border-edge flex w-full min-w-0 items-center gap-3 border-b pb-2 text-left enabled:cursor-pointer"
                  >
                    <span className="ui-features-cat-icon text-accent">
                      <CategoryGlyph id={section.id} size={20} />
                    </span>
                    <span className="ui-features-cat-title text-content shrink-0 text-sm font-semibold">{section.title}</span>
                    <span className="text-subtle min-w-0 flex-1 truncate text-xs">{section.desc}</span>
                    <span className="text-subtle shrink-0 text-[11px] tabular-nums">{section.count}</span>
                    {!searching && (
                      <span className="text-subtle">
                        <FoldChevron open={open} />
                      </span>
                    )}
                  </button>
                  {open && <div className="mt-3 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">{section.cards}</div>}
                </section>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
