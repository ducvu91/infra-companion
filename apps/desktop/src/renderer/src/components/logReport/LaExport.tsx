import { useEffect, useRef, useState } from 'react'
import { buildLogReportFile, type LogFinding, type LogReportDto, type LogReportFormat } from '@infra/shared'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { useLogReportStore } from '../../stores/logReport'
import { useSettingsStore } from '../../stores/settings'
import { errorMessage, useToastsStore } from '../../stores/toasts'
import { DIcon, type DIconName } from '../docker/DockerArt'
import { fmtBytes } from '../replication/replFormat'
import { deltaPct, fmtDelta, fmtN, fmtPct } from './laFormat'

const FORMATS: ReadonlyArray<{ format: LogReportFormat; icon: DIconName; label: I18nKey; sub: I18nKey }> = [
  { format: 'md', icon: 'file', label: 'la.x.md', sub: 'la.x.mdSub' },
  { format: 'html', icon: 'globe', label: 'la.x.html', sub: 'la.x.htmlSub' }
]

const p2 = (n: number): string => String(n).padStart(2, '0')
/** Có năm: file báo cáo được mở lại sau nhiều tháng, "17/12 10:05" lúc đó không còn đủ nghĩa. */
function fmtFullTime(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
}

/**
 * Nút "Xuất báo cáo": lưu lần phân tích ĐANG XEM (kể cả lần cũ mở lại từ lịch sử) ra Markdown hoặc
 * HTML. Nội dung dựng ở shared, dùng chung câu chữ và cách viết số với trang này; main chỉ mở hộp
 * chọn nơi lưu và ghi file.
 */
export function LaExport({ dto, findings, hostLabel }: { readonly dto: LogReportDto; readonly findings: readonly LogFinding[]; readonly hostLabel: string }) {
  const t = useT()
  const lang = useSettingsStore((s) => s.language)
  const ai = useLogReportStore((s) => s.ai[dto.hostId]?.text) ?? null
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement | null>(null)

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

  const save = async (format: LogReportFormat): Promise<void> => {
    setOpen(false)
    setBusy(true)
    const toast = useToastsStore.getState().push
    try {
      const file = buildLogReportFile(
        {
          dto,
          findings,
          ai,
          hostLabel,
          appVersion: __APP_VERSION__,
          lang,
          t: (key, params) => t(key as I18nKey, params),
          fmt: { n: fmtN, pct: fmtPct, delta: (now, prev) => fmtDelta(deltaPct(now, prev)), bytes: fmtBytes, time: fmtFullTime }
        },
        format
      )
      const res = await window.infra.logReport.exportFile(file)
      if (res.ok) toast(t('la.x.saved', { path: res.path ?? '' }), 'info')
      else if (res.reason !== 'canceled') toast(t('la.x.failed', { detail: res.message ?? t('la.x.invalid') }))
    } catch (err) {
      toast(t('la.x.failed', { detail: errorMessage(err) }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        className="la-hist-btn inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[11.5px] disabled:cursor-default disabled:opacity-60"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen((v) => !v)}
      >
        <DIcon name="open" size={13} className="text-accent-fg" />
        <span className="text-content">{t('la.x.button')}</span>
        <DIcon name="chevron" size={11} className="text-subtle rotate-90" />
      </button>
      {open && (
        <div className="la-hist-pop absolute top-full right-0 z-30 mt-1.5 w-[320px] max-w-[90vw] rounded-xl p-1.5" role="menu" aria-label={t('la.x.button')}>
          {FORMATS.map((f) => (
            <button key={f.format} type="button" role="menuitem" className="la-hist-row flex w-full cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-2 text-left" onClick={() => void save(f.format)}>
              <DIcon name={f.icon} size={15} className="text-accent-fg mt-0.5 shrink-0" />
              <span className="min-w-0">
                <span className="text-content block text-xs font-medium">{t(f.label)}</span>
                <span className="text-muted block text-[11px] leading-relaxed">{t(f.sub)}</span>
              </span>
            </button>
          ))}
          <div className="border-edge text-muted mt-1 grid gap-1 border-t px-2.5 pt-2 pb-1 text-[11px] leading-relaxed">
            <p>{t(ai ? 'la.x.withAi' : 'la.x.noAi')}</p>
            <p>{t('la.x.privacy')}</p>
          </div>
        </div>
      )}
    </div>
  )
}
