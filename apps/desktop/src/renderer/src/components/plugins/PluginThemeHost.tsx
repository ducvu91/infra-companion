import { useEffect, useRef } from 'react'
import { appViewOf, parseThemeRef, pluginThemeProblem, themeDisplayName, type PluginV2ActiveThemeDto, type PluginV2ThemeProblem } from '@infra/shared'
import { translate, type I18nKey } from '../../i18n'
import { usePluginThemeStore } from '../../stores/pluginTheme'
import { usePluginsV2Store } from '../../stores/pluginsV2'
import { setPluginThemeOverride, useSettingsStore } from '../../stores/settings'
import { useTabsStore } from '../../stores/tabs'
import { useToastsStore } from '../../stores/toasts'
import { useUiStore } from '../../stores/ui'

/**
 * Theme plugin tô giao diện app (docs/PLUGIN-V2.md, mục "Theme"). Nơi DUY NHẤT đụng tới <link> của
 * theme và các thuộc tính `data-theme-plugin` / `data-view` / `data-modal` trên <html>.
 *
 * Thứ tự: hỏi main (main kiểm lại đủ điều kiện và từ đó mới phục vụ file), nạp <link>, CSS nạp xong
 * mới đặt theme gốc + `data-theme-plugin`. CSS nạp lỗi → về theme có sẵn và báo; không thử lại cùng
 * bản đó. Theme hết dùng được (tắt plugin, khoá vault, bản cập nhật đổi CSS) → gỡ sạch; dùng được trở
 * lại → tự áp lại, vì lựa chọn trong Cài đặt vẫn còn.
 */

const LINK_ATTR = 'data-infra-plugin-theme'

function removeLinks(except?: HTMLLinkElement): void {
  for (const el of document.querySelectorAll(`link[${LINK_ATTR}]`)) if (el !== except) el.remove()
}

/** Lý do theme không dùng được, thành câu cho toast / Cài đặt. */
export function themeProblemKey(problem: PluginV2ThemeProblem): I18nKey {
  return `theme.plugin.problem.${problem}` as I18nKey
}

/** Về theme có sẵn (khay, Command Palette, nút trong Cài đặt): bỏ lựa chọn theme plugin. */
export function resetToBuiltInTheme(): void {
  useSettingsStore.getState().setPluginTheme(null)
}

export function PluginThemeHost() {
  const ref = useSettingsStore((s) => s.pluginTheme)
  const overview = usePluginsV2Store((s) => s.overview)
  const active = usePluginThemeStore((s) => s.active)
  const view = useTabsStore((s) => appViewOf(s.tabs.find((tab) => tab.id === s.activeId) ?? null))
  const modal = useUiStore((s) => s.modal)

  /** href mà trang đang muốn áp (đang nạp hoặc đã áp). */
  const wanted = useRef<string | null>(null)
  /** Main đang giữ một theme cho trang này (rào ở session đang mở cho file của nó). */
  const mainHolds = useRef(false)
  /** Các bản CSS đã nạp lỗi: không thử lại cho tới khi người dùng chọn lại. */
  const failed = useRef(new Set<string>())
  const seq = useRef(0)

  // Chọn lại (hoặc bỏ) theme trong Cài đặt → cho phép thử lại bản từng nạp lỗi
  useEffect(() => {
    failed.current.clear()
  }, [ref])

  useEffect(() => {
    const my = ++seq.current
    const lang = useSettingsStore.getState().language
    const toast = (key: I18nKey, params: Record<string, string>, kind: 'error' | 'info' = 'error'): void =>
      useToastsStore.getState().push(translate(lang, key, params), kind)
    const nameOf = (r: string): string => {
      const parsed = parseThemeRef(r)
      const p = overview?.plugins.find((x) => x.id === parsed?.pluginId)
      const th = p?.themes.find((x) => x.id === parsed?.themeId)
      return th ? themeDisplayName(th, lang) : r
    }

    const clear = (problem: PluginV2ThemeProblem | null): void => {
      const was = usePluginThemeStore.getState().active
      wanted.current = null
      removeLinks()
      delete document.documentElement.dataset.themePlugin
      setPluginThemeOverride(null)
      usePluginThemeStore.setState({ active: null, problem })
      if (mainHolds.current) {
        mainHolds.current = false
        void window.infra.pluginsV2.setTheme(null).catch(() => undefined)
      }
      // Theme đang tô mà bị gỡ vì một lý do (không phải người dùng tự đổi): nói ra, đừng đổi màu im lặng
      if (was && problem && problem !== 'css-failed') {
        toast('theme.plugin.droppedToast', { name: nameOf(was.ref), reason: translate(lang, themeProblemKey(problem)) }, 'info')
      }
    }

    const load = (theme: PluginV2ActiveThemeDto): void => {
      wanted.current = theme.href
      const link = document.createElement('link')
      link.rel = 'stylesheet'
      link.setAttribute(LINK_ATTR, theme.ref)
      link.onload = () => {
        if (wanted.current !== theme.href) {
          link.remove()
          return
        }
        removeLinks(link)
        setPluginThemeOverride(theme.base)
        document.documentElement.dataset.themePlugin = theme.ref
        usePluginThemeStore.setState({ active: theme, problem: null })
      }
      link.onerror = () => {
        link.remove()
        if (wanted.current !== theme.href) return
        failed.current.add(theme.href)
        clear('css-failed')
        toast('theme.plugin.cssFailedToast', { name: nameOf(theme.ref) })
      }
      link.href = theme.href
      document.head.appendChild(link)
    }

    if (ref === null) {
      clear(null)
      return
    }
    // Danh sách plugin chưa về (vừa mở app): giữ nguyên, lần sau sẽ quyết
    if (!overview) return
    const problem = pluginThemeProblem(overview.plugins, ref)
    if (problem) {
      clear(problem)
      return
    }
    window.infra.pluginsV2
      .setTheme(ref)
      .then((res) => {
        if (my !== seq.current) return
        if (!res.ok || !res.theme) {
          clear(res.ok ? null : res.problem)
          return
        }
        mainHolds.current = true
        const theme = res.theme
        if (wanted.current === theme.href) {
          // Đang nạp / đã áp đúng bản này (danh sách plugin đổi vì việc khác)
          if (usePluginThemeStore.getState().problem !== null) usePluginThemeStore.setState({ problem: null })
          return
        }
        if (failed.current.has(theme.href)) {
          clear('css-failed')
          return
        }
        load(theme)
      })
      .catch(() => {
        if (my === seq.current) clear('missing')
      })
  }, [ref, overview])

  // Khay "Dùng theme mặc định": lối thoát mà CSS của theme không che được
  useEffect(
    () =>
      window.infra.app.onThemeResetRequested(() => {
        if (useSettingsStore.getState().pluginTheme === null) return
        resetToBuiltInTheme()
        const lang = useSettingsStore.getState().language
        useToastsStore.getState().push(translate(lang, 'theme.plugin.resetToast'), 'info')
      }),
    []
  )

  // Móc cho CSS của theme: màn đang hiện, hộp đang mở. Luôn đặt (là trạng thái của app, không của theme).
  useEffect(() => {
    document.documentElement.dataset.view = view
  }, [view])
  useEffect(() => {
    if (modal) document.documentElement.dataset.modal = modal
    else delete document.documentElement.dataset.modal
  }, [modal])

  // Lớp trang trí: chỉ có khi một theme plugin đang tô. Không bắt chuột, không đọc màn hình.
  if (!active) return null
  return (
    <>
      <div id="theme-deco-back" aria-hidden="true">
        <div className="theme-deco-paper" />
        <div className="theme-deco-tl" />
        <div className="theme-deco-tr" />
        <div className="theme-deco-bl" />
        <div className="theme-deco-br" />
        <div className="theme-deco-side" />
      </div>
      <div id="theme-deco-front" aria-hidden="true">
        <div className="theme-deco-front-tl" />
        <div className="theme-deco-front-tr" />
        <div className="theme-deco-front-bl" />
        <div className="theme-deco-front-br" />
      </div>
    </>
  )
}
