import { logProgressView, type LogProgressView } from '@infra/shared'
import analystUrl from '../../assets/logReport/analyst.webp?inline'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import type { LogRunState } from '../../stores/logReport'
import { DIcon, type DIconName } from '../docker/DockerArt'
import { fmtBytes, fmtRate } from '../replication/replFormat'
import { fmtN } from './laFormat'

/**
 * Màn hình chờ lúc server đang đọc log. Mọi con số ở đây là số THẬT từ chương trình awk (file thứ
 * mấy, byte đã đọc), không phải thanh chạy giả — xem `logProgress.ts`. Hai bước cuối (đánh giá rủi
 * ro, tạo báo cáo) chạy ngay trong app khi kết quả về, nên chúng sáng lên cùng lúc với báo cáo.
 */

const STEPS: ReadonlyArray<{ icon: DIconName; key: I18nKey; sub: I18nKey }> = [
  { icon: 'terminal', key: 'la.run.s.prepare', sub: 'la.run.s.prepare.d' },
  { icon: 'log', key: 'la.run.s.read', sub: 'la.run.s.read.d' },
  { icon: 'chart', key: 'la.run.s.analyze', sub: 'la.run.s.analyze.d' },
  { icon: 'shield', key: 'la.run.s.risk', sub: 'la.run.s.risk.d' },
  { icon: 'file', key: 'la.run.s.report', sub: 'la.run.s.report.d' }
]

const STAGE_STEP: Record<LogProgressView['stage'], number> = { prepare: 0, read: 1, analyze: 2 }
const STAGE_TITLE: Record<LogProgressView['stage'], I18nKey> = { prepare: 'la.run.t.prepare', read: 'la.run.t.read', analyze: 'la.run.t.analyze' }

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

export function LaRunning({ run, now }: { readonly run: LogRunState; readonly now: number }) {
  const t = useT()
  const v = logProgressView(run.progress, now)
  const active = STAGE_STEP[v.stage]
  const pct = Math.round(v.fraction * 100)
  const elapsed = (now - run.startedAt) / 1000

  const stepSub = (i: number): string => {
    if (i === 1 && v.fileTotal > 0) {
      if (active === 1) return t('la.run.s.read.n', { i: Math.max(1, v.fileNo), n: v.fileTotal })
      if (active > 1) return t('la.run.s.read.done', { n: v.fileTotal })
    }
    return t(STEPS[i]!.sub)
  }

  const stats: Array<{ icon: DIconName; value: string; label: string; hint?: string }> = [
    { icon: 'stack', value: v.fileTotal > 0 ? `${Math.max(v.stage === 'read' ? 1 : 0, v.fileNo)} / ${v.fileTotal}` : '—', label: t('la.run.files') },
    { icon: 'disk', value: v.bytesTotal > 0 ? `~ ${fmtBytes(v.bytesTotal)}` : '—', label: t('la.run.size') },
    {
      icon: 'list',
      value: v.lines > 0 ? fmtN(v.lines) : '—',
      label: t('la.run.lines'),
      hint: v.stage === 'read' && v.linesEstimate ? t('la.run.linesEst', { n: fmtN(v.linesEstimate) }) : undefined
    },
    { icon: 'gauge', value: v.speed ? fmtRate(v.speed) : '—', label: t('la.run.speed') },
    {
      icon: 'clock',
      value: v.etaSec !== null ? `~ ${fmtClock(v.etaSec)}` : v.stage === 'read' ? t('la.run.calc') : '—',
      label: t('la.run.eta')
    }
  ]

  return (
    <section className="la-run ui-card relative overflow-hidden p-5" aria-busy>
      <div className="grid grid-cols-[minmax(0,1fr)] items-center gap-6 @3xl:grid-cols-[250px_minmax(0,1fr)]">
        <div className="la-run-art relative mx-auto h-[250px] w-[250px]" aria-hidden>
          <span className="la-run-ring" />
          <img src={analystUrl} alt="" className="la-run-avatar" draggable={false} />
          <span className="la-run-chip" style={{ left: '-2%', top: '34%', animationDelay: '0s' } as React.CSSProperties}>
            ACCESS
          </span>
          <span className="la-run-chip" style={{ right: '-4%', top: '8%', animationDelay: '-1.4s' } as React.CSSProperties}>
            LOG
          </span>
          <span className="la-run-chip" data-tone="err" style={{ right: '-4%', top: '58%', animationDelay: '-2.6s' } as React.CSSProperties}>
            ERROR
          </span>
          <span className="la-run-spark" style={{ left: '14%', top: '6%' }}>✦</span>
          <span className="la-run-spark" style={{ right: '18%', top: '0%', animationDelay: '-1s' }}>✦</span>
          <span className="la-run-spark" style={{ left: '6%', top: '62%', animationDelay: '-2s' }}>✦</span>
        </div>

        <div className="min-w-0">
          <div className="flex items-start gap-3">
            <span className="la-run-spin mt-1 size-7 shrink-0 rounded-full" aria-hidden />
            <div className="min-w-0">
              <h3 className="text-content text-xl leading-tight font-semibold" aria-live="polite">
                {t(STAGE_TITLE[v.stage])}
              </h3>
              <p className="text-muted mt-1 text-xs leading-relaxed">{t('la.run.sub')}</p>
            </div>
          </div>

          <div className="mt-5 flex items-center gap-4">
            <div className="la-run-bar h-3.5 min-w-0 flex-1 overflow-hidden rounded-full" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t('la.run.progress')}>
              <span className="la-run-fill block h-full rounded-full" style={{ width: `${Math.max(2, pct)}%` }} />
            </div>
            <span className="text-content w-12 text-right text-base font-semibold tabular-nums">{pct}%</span>
          </div>
          <div className="text-subtle mt-1.5 flex min-w-0 items-center gap-3 text-[11px]">
            <span className="min-w-0 flex-1 truncate font-mono" title={v.fileName ?? undefined}>
              {v.fileName ? t('la.run.reading', { file: v.fileName }) : ' '}
            </span>
            <span className="shrink-0 tabular-nums">{t('la.run.elapsed', { t: fmtClock(elapsed) })}</span>
          </div>

          <ol className="mt-6 grid grid-cols-5 gap-1">
            {STEPS.map((s, i) => {
              const state = i < active ? 'done' : i === active ? 'active' : 'todo'
              return (
                <li key={s.key} className="la-run-step relative flex flex-col items-center text-center" data-state={state}>
                  {i > 0 && <span className="la-run-link" aria-hidden />}
                  <span className="la-run-dot relative z-[1] flex size-11 items-center justify-center rounded-full">
                    {state === 'done' ? <DIcon name="check" size={18} /> : state === 'active' ? <span className="la-run-spin size-5 rounded-full" /> : <DIcon name={s.icon} size={18} />}
                  </span>
                  <span className="text-content mt-2 text-xs font-semibold">{t(s.key)}</span>
                  <span className="text-subtle mt-0.5 text-[10.5px] leading-snug tabular-nums">{stepSub(i)}</span>
                </li>
              )
            })}
          </ol>
        </div>
      </div>

      <div className="la-run-stats mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-xl @2xl:grid-cols-3 @5xl:grid-cols-5">
        {stats.map((x) => (
          <div key={x.icon} className="la-run-stat flex min-w-0 items-center gap-3 px-4 py-3">
            <DIcon name={x.icon} size={24} className="text-accent-fg opacity-80" />
            <div className="min-w-0">
              <p className="text-content truncate text-base font-semibold tabular-nums">{x.value}</p>
              <p className="text-subtle truncate text-[11px]">{x.label}</p>
              {x.hint && <p className="text-subtle truncate text-[10.5px] tabular-nums">{x.hint}</p>}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
