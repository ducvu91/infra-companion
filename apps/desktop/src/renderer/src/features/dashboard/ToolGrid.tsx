import { useMemo, useState } from 'react'
import { orderTools, toolScore, type PluginV2Dto } from '@infra/shared'
import { useT, type I18nKey } from '../../i18n'
import { useLocaldevStore } from '../../stores/localdev'
import { pluginsWithPages, usePluginsV2Store } from '../../stores/pluginsV2'
import { useTabsStore } from '../../stores/tabs'
import { pluginToolId, useToolUsageStore, TOOL_GRID_SLOTS } from '../../stores/toolUsage'
import { PluginIcon } from '../../components/plugins/PluginIcon'
import { TOOLS, openTool, splitMenuLabel, toolKey, type ToolEntry } from '../../lib/toolCatalog'
import { toneStyle } from '../../components/surface'
import { TOOL_ART } from '../../lib/toolArt'

/**
 * Lưới công cụ ở đầu Dashboard — **MỘT hàng** gồm {@link TOOL_GRID_SLOTS} ô + ô "Tất cả".
 *
 * Trước đây là 2 hàng theo thứ tự khai trong danh mục: ai cũng thấy đúng những ô giống nhau,
 * kể cả công cụ chưa từng mở, và lưới chiếm gần nửa màn hình đầu của Dashboard. Hàng đơn thì
 * chỗ ít hơn hẳn nên chỗ đó phải thuộc về công cụ user thật sự dùng:
 *
 *  · **ghim** (`✎`) → user tự chốt công cụ nào luôn có ô, kéo thả sắp thứ tự;
 *  · phần ô còn lại → xếp theo **mức dùng có suy giảm theo thời gian** ({@link toolScore}),
 *    đếm ở `ui.setModal` + `tabs.openToolTab` nên tính cả lượt mở từ menu `⋯` và Palette;
 *  · quá chỗ thì **CẮT** — ô cuối luôn là "Tất cả", nên không công cụ nào biến mất.
 *
 * Nhãn lấy từ chính khoá i18n của menu (`menu.*`) rồi **tách icon ra khỏi tên** — không khai
 * lại emoji ở đây, để đổi emoji trong `dict.ts` là dashboard đổi theo, không lệch hai nơi.
 */

/**
 * Danh sách công cụ lấy từ `lib/toolCatalog` — CÙNG nguồn với menu `⋯` và tab "Tất cả tính
 * năng". Trước đây file này khai danh sách riêng, nên thêm một công cụ là phải nhớ sửa hai chỗ.
 */
const CATALOG_TOOLS: ReadonlyArray<{ key: I18nKey; tool: ToolEntry }> = TOOLS.map((tool) => ({
  key: tool.menuKey,
  tool
}))

/**
 * Vài công cụ có tên menu quá dài cho một ô (dropdown thì rộng bao nhiêu cũng được, ô này thì
 * không) → khai bản NGẮN riêng. Mục không có trong bảng này dùng thẳng tên trong `menu.*`.
 */
const SHORT_LABEL: Partial<Record<I18nKey, I18nKey>> = {
  'menu.compare': 'dashboard.toolCompare',
  'menu.hostmap': 'dashboard.toolHostmap',
  'menu.recordings': 'dashboard.toolRecordings',
  'menu.net': 'dashboard.toolNet',
  'menu.doImport': 'dashboard.toolDoImport'
}

/** Hằng ở module: mặc định đặt trong selector zustand là mảng MỚI mỗi lần → React #185 lặp vô hạn. */
const NO_PLUGINS: readonly PluginV2Dto[] = []

interface GridItem {
  id: string
  icon: string
  label: string
  title: string
  run: () => void
  /** Ô của một plugin: vẽ icon riêng của nó thay cho emoji / hình công cụ. */
  plugin?: PluginV2Dto
}

function Tile({
  id,
  icon,
  label,
  title,
  pinned,
  plugin,
  onClick
}: {
  readonly id: string
  readonly icon: string
  readonly label: string
  readonly title: string
  readonly pinned?: boolean
  readonly plugin?: PluginV2Dto
  readonly onClick: () => void
}) {
  // Ô plugin lấy màu của Market (`plugins`) nhưng KHÔNG lấy hình của nó
  const look = TOOL_ART[plugin ? 'plugins' : id]
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      style={toneStyle(look?.tone)}
      // Móc cho theme đổi icon theo công cụ. Ô plugin có icon riêng nên không gắn, kẻo theme thay
      // mất icon của plugin; `data-plugin` để theme vẫn nhắm riêng được nếu muốn.
      data-tool={plugin ? undefined : id}
      data-plugin={plugin?.id}
      className="ui-tool border-edge bg-panel text-muted hover:bg-hover hover:text-content relative flex h-16 w-full min-w-0 flex-col items-center justify-center gap-1 rounded border px-1"
    >
      {/* Dấu ghim nhỏ ở góc: cho biết ô này ở đây vì user CHỐT, không phải vì đang dùng nhiều
          — nếu không thì thứ tự lưới trông như tự nhảy vô cớ. */}
      {pinned && <span className="ui-tool-pin text-warning absolute top-0.5 right-1 text-[9px] leading-none">📌</span>}
      {plugin ? (
        // Cỡ theo ô công cụ bên cạnh: Neon dùng hình 40px, Tối/Sáng dùng cỡ emoji
        <>
          <span className="ui-neon-only ui-tool-art flex items-center justify-center">
            <PluginIcon plugin={plugin} size={40} />
          </span>
          <span className="ui-classic-only flex">
            <PluginIcon plugin={plugin} size={24} />
          </span>
        </>
      ) : look?.art ? (
        <>
          <img src={look.art} alt="" width={40} height={40} data-tool-art={id} className="ui-neon-only ui-tool-art" draggable={false} />
          <span className="ui-classic-only text-2xl leading-none">{icon}</span>
        </>
      ) : (
        <span className="ui-tool-emoji text-2xl leading-none">{icon}</span>
      )}
      {/* Ô hẹp thì cắt bớt — tooltip/aria vẫn giữ tên đầy đủ của menu */}
      <span className="ui-tool-label w-full truncate text-center text-[10px] leading-tight">{label}</span>
    </button>
  )
}

export function ToolGrid() {
  const t = useT()
  const localdevEnabled = useLocaldevStore((s) => s.enabled)
  const usage = useToolUsageStore((s) => s.usage)
  const pinned = useToolUsageStore((s) => s.pinned)
  const installed = usePluginsV2Store((s) => s.overview?.plugins ?? NO_PLUGINS)
  const withPages = useMemo(() => pluginsWithPages(installed), [installed])
  const [customizing, setCustomizing] = useState(false)

  /** Icon + tên đầy đủ (tooltip) + tên ngắn (nhãn dưới icon) của một khoá menu. */
  const read = (key: I18nKey) => {
    const { icon, name } = splitMenuLabel(t(key))
    const short = SHORT_LABEL[key]
    return { icon, title: name, label: short ? t(short) : name }
  }

  // Dựng danh sách phẳng rồi mới xếp, để tab Local dev cũng được xếp theo mức dùng như mọi công cụ
  const items: GridItem[] = []
  for (const { key, tool } of CATALOG_TOOLS) {
    // id = khoá đếm mức dùng (modal hoặc tab) → `usage[id]` khớp với chỗ `setModal`/`openToolTab` ghi
    items.push({ id: toolKey(tool), ...read(key), run: () => openTool(tool) })
  }
  // Local dev chỉ hiện khi user đã bật ở Cài đặt (giống menu ⋯); nó mở TAB, không phải modal
  if (localdevEnabled) {
    items.push({
      id: 'localdev',
      ...read('menu.localdev'),
      run: () => useTabsStore.getState().openLocaldevTab()
    })
  }
  // Plugin đang chạy và có trang — CÙNG danh sách với nhóm Plugin ở "Tất cả tính năng"; bấm mở
  // trang đầu tiên. Xếp sau công cụ của app khi cùng điểm (chưa dùng), ghim / dùng nhiều thì lên.
  for (const p of withPages) {
    const first = p.tabs[0]!
    items.push({
      id: pluginToolId(p.id),
      icon: '🧩',
      label: p.name,
      title: p.description?.trim() ? `${p.name} — ${p.description.trim()}` : p.name,
      run: () => useTabsStore.getState().openPluginTab(p.id, first.id),
      plugin: p
    })
  }

  /**
   * `now` chốt MỘT lần cho mỗi lượt xếp: gọi `Date.now()` bên trong hàm so sánh thì hai ô
   * cùng điểm có thể được tính ở hai mốc thời gian khác nhau và sort mất tính bắc cầu.
   * Không đưa `items` vào deps: nó là mảng dựng mới mỗi lần render (đổi tham chiếu liên tục)
   * — `usage`/`pinned`/`localdevEnabled` đã bao đủ mọi thứ làm đổi thứ tự.
   */
  const ordered = useMemo(
    () => orderTools({ tools: items, id: (it) => it.id, usage, pinned, now: Date.now() }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [usage, pinned, localdevEnabled, withPages, t]
  )

  const shown = ordered.slice(0, TOOL_GRID_SLOTS)
  const allFeatures = splitMenuLabel(t('menu.features'))
  const pinnedSet = new Set(pinned)

  return (
    <section>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-subtle text-[10px] font-semibold tracking-wider uppercase">{t('dashboard.tools')}</h2>
        <button
          type="button"
          className={`text-[11px] hover:underline ${customizing ? 'text-accent' : 'text-subtle hover:text-accent'}`}
          onClick={() => setCustomizing((v) => !v)}
          title={t('dashboard.toolCustomizeHint')}
        >
          {customizing ? t('dashboard.toolCustomizeDone') : `✎ ${t('dashboard.toolCustomize')}`}
        </button>
      </div>

      {/* ĐÚNG 1 hàng: `grid-cols-11` = 10 ô công cụ + ô "Tất cả". Cột cố định (không auto-fit)
          để ô "Tất cả" luôn ở đúng cuối hàng, kể cả khi số công cụ hiện có ít hơn 10. */}
      <div
        className="grid w-full gap-2"
        style={{ gridTemplateColumns: `repeat(${TOOL_GRID_SLOTS + 1}, minmax(0, 1fr))` }}
      >
        {shown.map((it) => (
          <Tile
            key={it.id}
            id={it.id}
            icon={it.icon}
            label={it.label}
            title={it.title}
            pinned={pinnedSet.has(it.id)}
            plugin={it.plugin}
            onClick={it.run}
          />
        ))}
        <Tile
          key="all-features"
          id="all-features"
          icon={allFeatures.icon}
          label={t('dashboard.toolAll')}
          title={allFeatures.name}
          onClick={() => useTabsStore.getState().openToolTab('features')}
        />
      </div>

      {customizing && <CustomizePanel items={ordered} />}
    </section>
  )
}

/**
 * Hộp cấu hình lưới — mở bằng nút `✎`, đóng lại thì lưới về đúng chỗ cũ.
 *
 * Hai phần, cố ý tách rời:
 *  · **Đã ghim** — kéo thả sắp thứ tự, đây là phần user toàn quyền;
 *  · **Mọi công cụ** — tick để ghim, kèm số lượt đã dùng để user thấy TẠI SAO lưới đang xếp
 *    như vậy. Không nói ra con số thì thứ tự tự đổi trông như lỗi.
 */
function CustomizePanel({ items }: { readonly items: readonly GridItem[] }) {
  const t = useT()
  const usage = useToolUsageStore((s) => s.usage)
  const pinned = useToolUsageStore((s) => s.pinned)
  const togglePin = useToolUsageStore((s) => s.togglePin)
  const movePin = useToolUsageStore((s) => s.movePin)
  const reset = useToolUsageStore((s) => s.reset)
  const [dragId, setDragId] = useState<string | null>(null)

  const byId = new Map(items.map((it) => [it.id, it]))
  const pinnedItems = pinned.flatMap((id) => {
    const it = byId.get(id)
    return it ? [it] : []
  })
  const pinnedSet = new Set(pinned)

  return (
    <div className="border-edge bg-panel mt-2 space-y-3 rounded border p-3">
      <div>
        <div className="text-subtle mb-1.5 text-[10px] font-semibold tracking-wider uppercase">
          📌 {t('dashboard.toolPinned')}
        </div>
        {pinnedItems.length === 0 ? (
          <p className="text-subtle text-[11px]">{t('dashboard.toolNoPins')}</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {pinnedItems.map((it) => (
              <div
                key={it.id}
                draggable
                onDragStart={() => setDragId(it.id)}
                onDragEnd={() => setDragId(null)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  // Chỉ số trong danh sách ghim GỐC, không phải danh sách đang vẽ: ghim của plugin
                  // đang tắt / đã gỡ vẫn nằm trong danh sách gốc mà không có thẻ ở đây
                  if (dragId && dragId !== it.id) movePin(dragId, pinned.indexOf(it.id))
                  setDragId(null)
                }}
                className={`border-edge bg-app text-content flex cursor-grab items-center gap-1.5 rounded border px-2 py-1 text-[11px] ${
                  dragId === it.id ? 'opacity-40' : ''
                }`}
                title={t('dashboard.toolDragHint')}
              >
                <span className="text-subtle">⠿</span>
                <ItemIcon item={it} />
                <span className="max-w-[10rem] truncate">{it.label}</span>
                <button
                  type="button"
                  className="text-subtle hover:text-danger"
                  onClick={() => togglePin(it.id)}
                  title={t('dashboard.toolUnpin')}
                  aria-label={t('dashboard.toolUnpin')}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <div className="text-subtle mb-1.5 text-[10px] font-semibold tracking-wider uppercase">
          {t('dashboard.toolAllTools')}
        </div>
        {/* Danh sách theo ĐÚNG thứ tự lưới đang dùng: user đọc từ trên xuống là thấy ngay
            công cụ nào đang được ưu tiên và cái nào đã rơi khỏi hàng.
            Mục KHÔNG có ô thì làm MỜ — dùng được ở mọi số cột, khác với một vạch ngăn ở
            mục thứ 10 (lưới 2–3 cột thì vạch đó rơi vào giữa cột và không chỉ ra điều gì). */}
        <div className="grid gap-1 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((it, i) => {
            const uses = usage[it.id]?.count ?? 0
            const inRow = i < TOOL_GRID_SLOTS
            return (
              <label
                key={it.id}
                title={inRow ? undefined : t('dashboard.toolNotInRow')}
                className={`hover:bg-hover flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[11px] ${
                  inRow ? '' : 'opacity-50'
                }`}
              >
                <input
                  type="checkbox"
                  checked={pinnedSet.has(it.id)}
                  onChange={() => togglePin(it.id)}
                  className="accent-accent"
                />
                <ItemIcon item={it} />
                <span className="text-content min-w-0 flex-1 truncate">{it.label}</span>
                <span className="text-subtle shrink-0 tabular-nums">
                  {uses > 0 ? t('dashboard.toolUses', { n: uses }) : '—'}
                </span>
              </label>
            )
          })}
        </div>
      </div>

      <button type="button" className="text-subtle hover:text-danger text-[10px] hover:underline" onClick={reset}>
        {t('dashboard.toolResetUsage')}
      </button>
    </div>
  )
}

/** Icon nhỏ trong hộp cấu hình: emoji của công cụ, hoặc icon riêng của plugin. */
function ItemIcon({ item }: { readonly item: GridItem }) {
  return item.plugin ? <PluginIcon plugin={item.plugin} size={16} /> : <span>{item.icon}</span>
}
