import { useMemo } from 'react'
import { parseThemeRef, pluginThemeProblem, themeDisplayName, usablePluginThemes, type PluginV2Dto, type PluginV2ThemeDto } from '@infra/shared'
import { useT } from '../i18n'
import { usePluginThemeStore } from '../stores/pluginTheme'
import { usePluginsV2Store } from '../stores/pluginsV2'
import { useSettingsStore, type Language, type LayoutTheme, type StartupPage, type ThemeMode } from '../stores/settings'
import { CustomPaletteSection } from './CustomPaletteSection'
import { resetToBuiltInTheme, themeProblemKey } from './plugins/PluginThemeHost'
import { LayoutPreview } from './LayoutPreview'
import { MonGlyph } from './MonitorGlyphs'
import { RadioDot, SettingsCard, choiceCls } from './SettingsParts'

/** Màu nhấn gợi ý — chỉ là lối tắt cho ô chọn màu, giá trị lưu vẫn là một mã hex như trước. */
const ACCENT_PRESETS = ['#2563eb', '#0891b2', '#7c3aed', '#db2777', '#dc2626', '#ea580c', '#ca8a04', '#16a34a']

/** Bảng màu của ảnh thu nhỏ từng chế độ màu (vẽ tĩnh, không đọc CSS của theme đang bật). */
const THEME_THUMBS: Record<ThemeMode, { app: string; panel: string; line: string }> = {
  dark: { app: '#0b0e14', panel: '#161b26', line: '#2b3242' },
  light: { app: '#eef0f3', panel: '#ffffff', line: '#d3d8e0' },
  neon: { app: 'linear-gradient(135deg, #1b1038, #0a1a30)', panel: 'rgba(139, 92, 246, 0.28)', line: '#22d3ee' }
}

/** Cửa sổ app thu nhỏ vẽ bằng màu của một chế độ — để thấy khác biệt trước khi bấm. */
function ThemeThumb({ mode }: { readonly mode: ThemeMode }) {
  const c = THEME_THUMBS[mode]
  return (
    <span aria-hidden className="border-edge-strong flex h-12 overflow-hidden rounded-lg border" style={{ background: c.app }}>
      <span className="flex w-1/4 flex-col gap-1 p-1.5" style={{ background: c.panel }}>
        <span className="bg-accent h-1 w-3/4 rounded-full" />
        <span className="h-1 w-full rounded-full" style={{ background: c.line }} />
        <span className="h-1 w-2/3 rounded-full" style={{ background: c.line }} />
      </span>
      <span className="flex flex-1 flex-col gap-1 p-1.5">
        <span className="h-3 rounded" style={{ background: c.panel }} />
        <span className="flex flex-1 gap-1">
          <span className="flex-1 rounded" style={{ background: c.panel }} />
          <span className="flex-1 rounded" style={{ background: c.panel }} />
        </span>
      </span>
    </span>
  )
}

/** Mặc định đặt NGOÀI selector: `?? []` trong selector là mảng mới mỗi lần → zustand lặp vô hạn. */
const NO_PLUGINS: readonly PluginV2Dto[] = []

/** Ảnh xem trước của theme plugin (file trong gói), không có thì vẽ theo theme gốc. */
function PluginThemeThumb({ plugin, theme, usable }: { readonly plugin: PluginV2Dto; readonly theme: PluginV2ThemeDto; readonly usable: boolean }) {
  // Main chỉ phục vụ ảnh xem trước khi theme dùng được; chưa dùng được thì vẽ theo theme gốc
  if (!theme.preview || !usable) return <ThemeThumb mode={theme.base} />
  const src = `infra-plugin://${plugin.id}/${theme.preview.split('/').map(encodeURIComponent).join('/')}`
  return <img src={src} alt="" draggable={false} className="border-edge-strong h-12 w-full rounded-lg border object-cover" />
}

/**
 * Theme do plugin góp (docs/PLUGIN-V2.md, mục "Theme"): một thẻ cho mỗi theme dùng được, cộng theme
 * đang chọn mà chưa dùng được (kèm lý do, và lối về theme có sẵn).
 */
function PluginThemeChoices() {
  const t = useT()
  const lang = useSettingsStore((s) => s.language)
  const selected = useSettingsStore((s) => s.pluginTheme)
  const plugins = usePluginsV2Store((s) => s.overview?.plugins) ?? NO_PLUGINS
  const problem = usePluginThemeStore((s) => s.problem)
  const usable = useMemo(() => usablePluginThemes(plugins), [plugins])

  const parsed = selected ? parseThemeRef(selected) : null
  const selPlugin = parsed ? plugins.find((p) => p.id === parsed.pluginId) : undefined
  const selTheme = selPlugin?.themes.find((th) => th.id === parsed?.themeId)
  // Theme đang chọn không nằm trong danh sách dùng được: vẫn hiện thẻ của nó để người dùng biết vì sao
  const selectedReason = selected ? (problem ?? pluginThemeProblem(plugins, selected)) : null
  const extra = selected && selPlugin && selTheme && !usable.some((u) => u.ref === selected) ? [{ plugin: selPlugin, theme: selTheme, ref: selected }] : []
  const cards = [...usable, ...extra]
  if (cards.length === 0 && !selected) return null

  return (
    <div className="mt-3">
      <div className="text-muted mb-1.5 text-[11px] font-semibold tracking-wide uppercase">{t('theme.plugin.heading')}</div>
      {selected && selectedReason && (
        <div className="border-warning/40 bg-warning/10 text-content mb-2 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-1.5 text-[11px]">
          <span className="min-w-0 flex-1">
            {t('theme.plugin.unusable', { name: selTheme ? themeDisplayName(selTheme, lang) : selected, reason: t(themeProblemKey(selectedReason)) })}
          </span>
          <button type="button" onClick={resetToBuiltInTheme} className="text-accent shrink-0 hover:underline">
            {t('theme.plugin.useBuiltIn')}
          </button>
        </div>
      )}
      {cards.length > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {cards.map(({ plugin, theme, ref }) => {
            const on = selected === ref
            const ok = usable.some((u) => u.ref === ref)
            const source = plugin.origin?.sourceName ? t('theme.plugin.source', { source: plugin.origin.sourceName }) : t('theme.plugin.sourceLocal')
            return (
              <button
                key={ref}
                type="button"
                data-plugin-theme-card={ref}
                onClick={() => useSettingsStore.getState().setPluginTheme(ref)}
                aria-pressed={on}
                title={`${plugin.name} · ${source}`}
                className={`flex flex-col gap-1.5 rounded-xl border p-2 text-left transition-colors ${choiceCls(on)} ${ok ? '' : 'opacity-70'}`}
              >
                <PluginThemeThumb plugin={plugin} theme={theme} usable={ok} />
                <span className="flex items-center justify-between gap-1 px-0.5">
                  <span className="text-content truncate text-xs font-medium">{themeDisplayName(theme, lang)}</span>
                  <RadioDot on={on} />
                </span>
                <span className="text-subtle truncate px-0.5 text-[10px]">
                  🧩 {plugin.name} · {source}
                </span>
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

export function SettingsAppearance() {
  const t = useT()
  const { theme, layout, language, accentColor, startupPage, setTheme, setLayout, setLanguage, setAccentColor, setStartupPage } =
    useSettingsStore()
  const pluginTheme = useSettingsStore((s) => s.pluginTheme)
  const pluginThemeActive = usePluginThemeStore((s) => s.active !== null)

  const layoutOptions: Array<{ value: LayoutTheme; label: string; desc: string }> = [
    { value: 'infra', label: t('settings.layoutInfra'), desc: t('settings.layoutInfraDesc') },
    { value: 'navigator', label: t('settings.layoutNavigator'), desc: t('settings.layoutNavigatorDesc') },
    { value: 'workbench', label: t('settings.layoutWorkbench'), desc: t('settings.layoutWorkbenchDesc') }
  ]
  const themeOptions: Array<{ value: ThemeMode; label: string }> = [
    { value: 'dark', label: t('settings.themeDark') },
    { value: 'light', label: t('settings.themeLight') },
    { value: 'neon', label: t('settings.themeNeon') }
  ]
  const langOptions: Array<{ value: Language; label: string }> = [
    { value: 'vi', label: t('settings.langVi') },
    { value: 'en', label: t('settings.langEn') },
    { value: 'ja', label: t('settings.langJa') }
  ]
  // Theme Navigator: "home" là mục menu đang nhớ (thường Hosts), nên nhãn nói "trang chính"
  const startupOptions: Array<{ value: StartupPage; label: string; desc: string }> = [
    {
      value: 'dashboard',
      label: layout === 'navigator' ? t('settings.startupHome') : t('settings.startupDashboard'),
      desc: t('settings.startupDashboardDesc')
    },
    { value: 'terminal', label: t('settings.startupTerminal'), desc: t('settings.startupTerminalDesc') }
  ]
  const accentNow = (accentColor ?? '').toLowerCase()

  return (
    <div className="@container space-y-3">
      {/* Theme bố cục đứng ĐẦU: nó đổi cả cách bày màn hình, các thẻ dưới chỉ tô màu lên bố cục đã chọn. */}
      <SettingsCard glyph="grid" title={t('settings.layout')} sub={t('settings.layoutSub')}>
        <div className="grid gap-3 @2xl:grid-cols-3">
          {layoutOptions.map((opt) => {
            const on = layout === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => setLayout(opt.value)}
                aria-pressed={on}
                className={`flex flex-col gap-2 rounded-xl border p-2.5 text-left transition-colors ${choiceCls(on)}`}
              >
                {/* Ảnh thấp hơn tỉ lệ 16:9 một chút để cả trang vừa một màn hình, khỏi cuộn */}
                <LayoutPreview layout={opt.value} short />
                <span className="flex items-center justify-between gap-2">
                  <span className="text-content text-sm font-semibold">{opt.label}</span>
                  <RadioDot on={on} />
                </span>
                <span className="text-subtle text-[11px] leading-snug">{opt.desc}</span>
              </button>
            )
          })}
        </div>
        <p className="border-edge bg-app/40 text-subtle mt-2.5 flex items-start gap-2 rounded-lg border px-3 py-1.5 text-[11px] leading-relaxed">
          <MonGlyph id="info" size={14} className="text-accent mt-px" />
          {t('settings.layoutHint')}
        </p>
      </SettingsCard>

      <div className="grid gap-3 @3xl:grid-cols-2">
        <SettingsCard glyph="palette" title={t('settings.theme')} sub={t('settings.themeSub')}>
          <div className="grid grid-cols-3 gap-2">
            {themeOptions.map((opt) => {
              // Đang chọn theme plugin thì không ô có sẵn nào sáng; bấm một ô là thôi dùng theme plugin
              const on = pluginTheme === null && theme === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setTheme(opt.value)}
                  aria-pressed={on}
                  className={`flex flex-col gap-2 rounded-xl border p-2 text-left transition-colors ${choiceCls(on)}`}
                >
                  <ThemeThumb mode={opt.value} />
                  <span className="flex items-center justify-between gap-1 px-0.5">
                    <span className="text-content truncate text-xs font-medium">{opt.label}</span>
                    <RadioDot on={on} />
                  </span>
                </button>
              )
            })}
          </div>
          <PluginThemeChoices />
        </SettingsCard>

        <SettingsCard glyph="globe" title={t('settings.language')} sub={t('settings.languageSub')}>
          <div className="grid gap-1.5">
            {langOptions.map((opt) => {
              const on = language === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setLanguage(opt.value)}
                  aria-pressed={on}
                  className={`flex items-center gap-3 rounded-lg border px-3 py-1.5 text-left text-sm transition-colors ${choiceCls(on)}`}
                >
                  <span className="border-edge-strong bg-app/50 text-muted grid h-6 w-8 shrink-0 place-items-center rounded border font-mono text-[10px] font-semibold uppercase">
                    {opt.value}
                  </span>
                  <span className="text-content flex-1">{opt.label}</span>
                  <RadioDot on={on} />
                </button>
              )
            })}
          </div>
        </SettingsCard>

        <SettingsCard glyph="play" title={t('settings.startupPage')} sub={t('settings.startupSub')}>
          <div className="@container">
          <div className="grid gap-2 @sm:grid-cols-2">
            {startupOptions.map((opt) => {
              const on = startupPage === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setStartupPage(opt.value)}
                  aria-pressed={on}
                  className={`flex items-start gap-2.5 rounded-lg border p-2 text-left transition-colors ${choiceCls(on)}`}
                >
                  <span className="border-edge-strong bg-app/50 text-accent grid size-8 shrink-0 place-items-center rounded-lg border">
                    <MonGlyph id={opt.value === 'dashboard' ? 'grid' : 'term'} size={16} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="text-content block text-sm font-medium">{opt.label}</span>
                    <span className="text-subtle block text-[11px] leading-relaxed">{opt.desc}</span>
                  </span>
                  <RadioDot on={on} />
                </button>
              )
            })}
          </div>
          </div>
        </SettingsCard>

        <SettingsCard
          glyph="spark"
          title={t('settings.accent')}
          sub={t('settings.accentSub')}
          extra={
            accentColor && (
              <button
                type="button"
                onClick={() => setAccentColor(null)}
                className="ui-tbtn border-edge text-muted hover:bg-hover hover:text-content flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs"
              >
                <MonGlyph id="refresh" size={12} />
                {t('settings.accentReset')}
              </button>
            )
          }
        >
          <div className="flex items-center gap-3">
            <input
              type="color"
              value={accentColor ?? '#2563eb'}
              onChange={(e) => setAccentColor(e.target.value)}
              className="border-edge-strong h-9 w-12 shrink-0 cursor-pointer rounded-lg border bg-transparent"
              title={t('settings.accent')}
            />
            <span className="border-edge bg-input text-muted flex-1 truncate rounded-md border px-2.5 py-2 font-mono text-xs">
              {accentColor ?? t('settings.accentDefault')}
            </span>
          </div>
          {/* Màu nhấn là style inline trên <html>, thắng cả CSS của theme plugin → tạm gỡ khi theme plugin tô giao diện */}
          {pluginThemeActive && <p className="text-warning mt-2 text-[11px] leading-relaxed">{t('theme.plugin.accentNote')}</p>}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {ACCENT_PRESETS.map((hex) => {
              const on = accentNow === hex
              return (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setAccentColor(hex)}
                  aria-pressed={on}
                  title={hex}
                  className={`grid size-6 place-items-center rounded-full border-2 text-white transition-transform hover:scale-110 ${
                    on ? 'border-content' : 'border-transparent'
                  }`}
                  style={{ background: hex }}
                >
                  {on && <MonGlyph id="check" size={12} />}
                </button>
              )
            })}
          </div>
        </SettingsCard>
      </div>

      <CustomPaletteSection />
    </div>
  )
}
