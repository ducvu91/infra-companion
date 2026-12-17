import { useEffect, useMemo, useState } from 'react'
import { logSourceLabel, overallSeverity, splitLogAiAnswer, type AccessReport, type ErrorReport, type LogFinding, type LogReportDto } from '@infra/shared'
import { useT, type I18nKey } from '../../i18n'
import { useSettingsStore } from '../../stores/settings'
import { useDataStore } from '../../stores/data'
import { useLogReportStore } from '../../stores/logReport'
import { useToastsStore } from '../../stores/toasts'
import { MiniMarkdown } from '../../lib/miniMarkdown'
import { Button, TextInput } from '../ui'
import { DIcon } from '../docker/DockerArt'
import { Card, StatTile } from '../replication/ReplParts'
import { fmtBytes } from '../replication/replFormat'
import { Donut, ShareBar, StackedBars, type ChartMark } from './LaCharts'
import { AccessSourcesTable, CommandBlock, ErrorSourcesTable, FindingCard, SevBadge } from './LaParts'
import { SEV_COLOR, SEV_KEY, deltaPct, findingRec, findingTitle, fmtCompact, fmtDelta, fmtN, fmtPct, LEVEL_COLOR } from './laFormat'
import { fmtRunTime } from './LaHistory'
import type { LaTab } from './LogReportPage'

const LANG_NAME: Record<string, string> = { vi: 'Vietnamese', en: 'English', ja: 'Japanese' }

export function accessSeries(t: ReturnType<typeof useT>, a: AccessReport) {
  return [
    { id: 'ok', label: t('la.chart.ok'), color: 'var(--c-accent)', values: a.buckets.map((b) => Math.max(0, b.total - b.c4 - b.c5)) },
    { id: '4xx', label: '4xx', color: 'var(--c-warning)', values: a.buckets.map((b) => b.c4) },
    { id: '5xx', label: '5xx', color: 'var(--c-danger)', values: a.buckets.map((b) => b.c5) }
  ]
}

export function errorSeries(t: ReturnType<typeof useT>, e: ErrorReport) {
  return [
    { id: 'warn', label: t('la.level.warn'), color: LEVEL_COLOR.warn, values: e.buckets.map((b) => b.warn) },
    { id: 'error', label: t('la.level.error'), color: LEVEL_COLOR.error, values: e.buckets.map((b) => b.error) },
    { id: 'crit', label: t('la.level.crit'), color: LEVEL_COLOR.crit, values: e.buckets.map((b) => b.crit) }
  ]
}

/** Dấu bất thường trên biểu đồ: chỉ những phát hiện có ô thời gian. */
export function chartMarks(t: ReturnType<typeof useT>, keys: string[], findings: LogFinding[]): ChartMark[] {
  const marks: ChartMark[] = []
  for (const f of findings) {
    if (!f.bucketKey) continue
    const index = keys.indexOf(f.bucketKey)
    if (index >= 0) marks.push({ index, label: t(f.kind === 'spike' ? 'la.mark.spike' : 'la.mark.5xx'), color: SEV_COLOR[f.severity] })
  }
  return marks
}

export function LaOverview({ dto, findings, onTab }: { readonly dto: LogReportDto; readonly findings: LogFinding[]; readonly onTab: (tab: LaTab) => void }) {
  const t = useT()
  const a = dto.access?.ok ? dto.access.report : null
  const e = dto.error?.ok ? dto.error.report : null
  const overall = overallSeverity(findings)
  const crit = findings.filter((f) => f.severity === 'critical').length
  const warn = findings.filter((f) => f.severity === 'warning').length
  const aiText = useLogReportStore((s) => s.ai[dto.hostId]?.text)
  // Phần khắc phục của câu trả lời AI tách ra thẻ riêng, nổi hơn (splitLogAiAnswer ở shared)
  const aiParts = useMemo(() => (aiText ? splitLogAiAnswer(aiText) : null), [aiText])
  const recs = findings.filter((f) => f.severity !== 'info').slice(0, 5)

  const statusTile = (
    <StatTile
      icon={<span className="text-lg">{overall === 'ok' ? '✓' : overall === 'critical' ? '⛔' : '⚠'}</span>}
      tone={SEV_COLOR[overall]}
      label={t('la.k.overall')}
      value={t(SEV_KEY[overall])}
      sub={findings.length ? t('la.k.overallSub', { c: crit, w: warn, i: findings.length - crit - warn }) : t('la.k.overallNone')}
      alert={overall === 'critical'}
    />
  )

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4">
      {a ? (
        <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-3 @6xl:grid-cols-6">
          {statusTile}
          <StatTile icon={<DIcon name="stack" size={18} />} tone="var(--tone-violet)" label={t('la.k.requests')} value={fmtCompact(a.total)} sub={t('la.k.vsPrev', { d: fmtDelta(deltaPct(a.total, a.prev.total)) })} />
          <StatTile icon={<DIcon name="globe" size={18} />} tone="var(--tone-blue)" label={t('la.k.ips')} value={fmtCompact(a.uniqueIps)} sub={t('la.k.vsPrev', { d: fmtDelta(deltaPct(a.uniqueIps, a.prev.uniqueIps)) })} />
          <StatTile
            icon={<DIcon name="alert" size={18} />}
            tone={a.c5 / Math.max(1, a.total) >= 0.01 ? 'var(--c-danger)' : 'var(--c-warning)'}
            label={t('la.k.errors')}
            value={fmtPct(a.c4 + a.c5, a.total)}
            sub={t('la.k.errorsSub', { c4: fmtPct(a.c4, a.total), c5: fmtPct(a.c5, a.total) })}
            alert={a.c5 / Math.max(1, a.total) >= 0.05}
          />
          <StatTile
            icon={<DIcon name="clock" size={18} />}
            tone="var(--tone-cyan)"
            label={t('la.k.rate')}
            value={t('la.k.rateV', { v: fmtN(Math.round((a.total / Math.max(1, a.buckets.length * a.window.stepMin * 60)) * 10) / 10) })}
            sub={a.peakMinute ? t('la.k.rateSub', { v: fmtN(Math.round((a.peakMinute.count / 60) * 10) / 10) }) : undefined}
          />
          <StatTile icon={<DIcon name="disk" size={18} />} tone="var(--tone-amber)" label={t('la.k.bytes')} value={fmtBytes(a.bytes)} sub={t('la.k.vsPrev', { d: fmtDelta(deltaPct(a.bytes, a.prev.bytes)) })} />
        </div>
      ) : (
        e && (
          <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">
            {statusTile}
            <StatTile icon={<span className="text-lg">⛔</span>} tone={LEVEL_COLOR.crit} label={t('la.level.crit')} value={fmtN(e.byLevel.crit)} sub={t('la.k.prevN', { n: fmtN(e.prevByLevel.crit) })} alert={e.byLevel.crit > 0} />
            <StatTile icon={<DIcon name="alert" size={18} />} tone={LEVEL_COLOR.error} label={t('la.level.error')} value={fmtN(e.byLevel.error)} sub={t('la.k.prevN', { n: fmtN(e.prevByLevel.error) })} />
            <StatTile icon={<DIcon name="alert" size={18} />} tone={LEVEL_COLOR.warn} label={t('la.level.warn')} value={fmtN(e.byLevel.warn)} sub={t('la.k.prevN', { n: fmtN(e.prevByLevel.warn) })} />
          </div>
        )
      )}

      {a && (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @5xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <Card icon="status" title={t('la.c.traffic')} right={<span className="text-subtle text-[11px]">{t('la.c.bucket', { n: a.window.stepMin })}</span>}>
            <StackedBars keys={a.buckets.map((b) => b.key)} series={accessSeries(t, a)} marks={chartMarks(t, a.buckets.map((b) => b.key), findings)} height={210} />
          </Card>
          <Card icon="hash" title={t('la.c.status')}>
            <Donut
              parts={[
                { id: '2', label: '2xx', color: 'var(--c-success)', value: a.statusCodes.filter((c) => c.code.startsWith('2')).reduce((s, c) => s + c.count, 0) },
                { id: '3', label: '3xx', color: 'var(--tone-blue)', value: a.statusCodes.filter((c) => c.code.startsWith('3')).reduce((s, c) => s + c.count, 0) },
                { id: '4', label: '4xx', color: 'var(--c-warning)', value: a.c4 },
                { id: '5', label: '5xx', color: 'var(--c-danger)', value: a.c5 }
              ]}
              centerValue={fmtCompact(a.total)}
              centerLabel={t('la.c.requests')}
            />
            <div className="mt-3 flex flex-wrap gap-1.5">
              {a.statusCodes.slice(0, 8).map((c) => (
                <span key={c.code} className="rp-badge rounded px-1.5 py-px text-[10.5px] tabular-nums">
                  {c.code} · {fmtN(c.count)}
                </span>
              ))}
            </div>
          </Card>
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @5xl:grid-cols-3">
        <Card
          icon="alert"
          title={t('la.c.findings')}
          right={
            findings.length > 0 && (
              <button type="button" className="text-accent-fg cursor-pointer text-[11px] hover:underline" onClick={() => onTab('findings')}>
                {t('la.seeAll', { n: findings.length })} →
              </button>
            )
          }
        >
          {findings.length === 0 ? (
            <div className="flex items-center gap-2.5 py-3">
              <SevBadge severity="ok" />
              <span className="text-muted text-xs">{t('la.noFindings')}</span>
            </div>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
              {findings.slice(0, 5).map((f) => (
                <FindingCard key={f.id} finding={f} compact onOpen={() => onTab(f.area === 'security' ? 'security' : 'findings')} />
              ))}
            </div>
          )}
        </Card>
        <AiCard dto={dto} analysis={aiParts?.analysis ?? null} hasFix={!!aiParts?.fix} />
        {/* Cột phải KHÔNG quyết định chiều cao hàng: thẻ nằm tuyệt đối trong ô, cao bằng hai thẻ
            bên cạnh, phần dư cuộn bên trong. Một cột (cửa sổ hẹp) thì trần 560px rồi cuộn. */}
        <div className="relative min-w-0 @5xl:min-h-[420px] @5xl:self-stretch">
          <Card icon="list" title={t('la.c.recs')} className="flex max-h-[560px] flex-col @5xl:absolute @5xl:inset-0 @5xl:max-h-none">
          {recs.length === 0 ? (
            <p className="text-subtle py-3 text-xs">{t('la.noRecs')}</p>
          ) : (
            <ol className="la-scroll -mr-2 grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-2.5 overflow-y-auto pr-2">
              {recs.map((f, i) => (
                  <li key={f.id} className="flex gap-2.5">
                    <span className="la-step flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <p className="text-content text-xs font-semibold">{findingTitle(t, f)}</p>
                      <p className="text-muted mt-0.5 text-[11.5px] leading-relaxed">{findingRec(t, f)}</p>
                      {f.commands[0] && (
                        <div className="mt-1.5">
                          <CommandBlock cmd={f.commands[0]} finding={f} index={0} />
                        </div>
                      )}
                    </div>
                  </li>
                ))}
            </ol>
          )}
          </Card>
        </div>
      </div>

      {aiParts?.fix && <FixGuide text={aiParts.fix} />}

      {a && (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @4xl:grid-cols-2">
          <Card icon="folder" title={t('la.c.topPaths')} right={<LinkBtn label={t('la.seeMore')} onClick={() => onTab('access')} />}>
            <TopList
              rows={a.topPaths.slice(0, 7).map((p) => ({ label: p.path, value: p.count, extra: p.c5 > 0 ? `5xx ${fmtN(p.c5)}` : undefined, tag: a.sources.length > 1 ? logSourceLabel(dto.accessPaths[p.src] ?? '') : undefined }))}
              total={a.total}
            />
          </Card>
          <Card icon="globe" title={t('la.c.topIps')} right={<LinkBtn label={t('la.seeMore')} onClick={() => onTab('access')} />}>
            <TopList rows={a.topIps.slice(0, 7).map((p) => ({ label: p.ip, value: p.count, extra: p.c4 + p.c5 > 0 ? `4xx ${fmtN(p.c4)} · 5xx ${fmtN(p.c5)}` : undefined }))} total={a.total} mono />
          </Card>
        </div>
      )}

      {((a && a.sources.length > 1) || (e && e.sources.length > 1)) && (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @5xl:grid-cols-2">
          {a && a.sources.length > 1 && (
            <Card icon="file" title={`${t('la.c.sources')} · ${t('la.accessLog')}`}>
              <AccessSourcesTable sources={a.sources} />
            </Card>
          )}
          {e && e.sources.length > 1 && (
            <Card icon="file" title={`${t('la.c.sources')} · ${t('la.errorLog')}`}>
              <ErrorSourcesTable sources={e.sources} />
            </Card>
          )}
        </div>
      )}

      {e && (
        <Card icon="log" title={t('la.c.errorLog')} right={<LinkBtn label={t('la.seeMore')} onClick={() => onTab('errors')} />}>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 @4xl:grid-cols-2">
            <StackedBars keys={e.buckets.map((b) => b.key)} series={errorSeries(t, e)} height={170} />
            <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
              {e.signatures.filter((s) => s.level !== 'info').length === 0 && <p className="text-subtle py-4 text-xs">{t('la.noErrors')}</p>}
              {e.signatures
                .filter((s) => s.level !== 'info')
                .slice(0, 6)
                .map((s) => (
                  <div key={s.sig} className="flex items-center gap-2 text-xs">
                    <span className="size-2 shrink-0 rounded-full" style={{ background: LEVEL_COLOR[s.level] }} />
                    <span className="text-content min-w-0 flex-1 truncate font-mono text-[11px]" title={s.sig}>
                      {s.sig}
                    </span>
                    {s.prev === 0 && <span className="la-new rounded px-1 text-[9.5px] font-semibold uppercase">{t('la.new')}</span>}
                    <span className="text-content shrink-0 font-medium tabular-nums">{fmtN(s.count)}</span>
                  </div>
                ))}
            </div>
          </div>
        </Card>
      )}
    </div>
  )
}

function LinkBtn({ label, onClick }: { readonly label: string; readonly onClick: () => void }) {
  return (
    <button type="button" className="text-accent-fg cursor-pointer text-[11px] hover:underline" onClick={onClick}>
      {label} →
    </button>
  )
}

export function TopList({ rows, total, mono = false }: { readonly rows: { label: string; value: number; extra?: string; tag?: string }[]; readonly total: number; readonly mono?: boolean }) {
  const t = useT()
  const max = Math.max(1, ...rows.map((r) => r.value))
  if (rows.length === 0) return <p className="text-subtle py-4 text-center text-xs">{t('la.empty')}</p>
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      {rows.map((r) => (
        <div key={`${r.tag ?? ''} ${r.label}`} className="grid grid-cols-[minmax(0,1fr)_88px_64px_52px] items-center gap-2 text-xs">
          <span className={`text-content truncate ${mono ? 'font-mono text-[11.5px]' : ''}`} title={[r.label, r.tag, r.extra].filter(Boolean).join(' — ')}>
            {r.label}
            {r.tag && <span className="la-src-tag ml-1.5 rounded px-1.5 text-[10px]">{r.tag}</span>}
            {r.extra && <span className="text-danger ml-1.5 text-[10.5px]">{r.extra}</span>}
          </span>
          <ShareBar value={r.value} max={max} />
          <span className="text-content text-right tabular-nums">{fmtN(r.value)}</span>
          <span className="text-subtle text-right tabular-nums">{fmtPct(r.value, total, 1)}</span>
        </div>
      ))}
    </div>
  )
}

/**
 * Phân tích bằng AI — CHỈ khi user bấm. Gửi bản tóm tắt số liệu (top IP, đường dẫn, chữ ký lỗi),
 * không gửi dòng log thô; nói rõ điều đó và tên nhà cung cấp ngay cạnh nút.
 */
function AiCard({ dto, analysis, hasFix }: { readonly dto: LogReportDto; readonly analysis: string | null; readonly hasFix: boolean }) {
  const t = useT()
  const lang = useSettingsStore((s) => s.language)
  const ai = useLogReportStore((s) => s.ai[dto.hostId])
  const askAi = useLogReportStore((s) => s.askAi)
  const [provider, setProvider] = useState<string | null | undefined>(undefined)
  useEffect(() => {
    let alive = true
    window.infra.ai
      .getConfig()
      .then((c) => alive && setProvider(c ? `${c.provider}${c.model ? ` · ${c.model}` : ''}` : null))
      .catch(() => alive && setProvider(null))
    return () => {
      alive = false
    }
  }, [])
  return (
    <Card icon={<span aria-hidden>✨</span>} title={t('la.c.ai')}>
      {ai?.text ? (
        <div className="la-ai la-scroll max-h-[420px] overflow-y-auto pr-1">
          {analysis ? <MiniMarkdown source={analysis} /> : <p className="text-muted text-xs">{t('la.ai.onlyFix')}</p>}
          {hasFix && (
            <p className="la-fix-hint mt-3 inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium">
              <DIcon name="wrench" size={12} />
              {t('la.ai.fixBelow')}
            </p>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2.5">
          <p className="text-muted text-xs leading-relaxed">{t('la.ai.intro')}</p>
          <p className="text-subtle text-[11px] leading-relaxed">{provider === null ? t('la.ai.noProvider') : t('la.ai.privacy', { provider: provider ?? '…' })}</p>
          {ai?.error && <p className="text-danger text-xs break-words">{ai.error}</p>}
          {ai?.empty && (
            <p className="text-warning text-xs leading-relaxed" role="status">
              {t(ai.empty === 'cut' ? 'la.ai.emptyCut' : 'la.ai.empty')}
              {ai.finish && /SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION|content_filter/i.test(ai.finish) && <span className="block">{t('la.ai.blocked')}</span>}
              {ai.finish && <span className="text-subtle block font-mono text-[11px]">{t('la.ai.finish', { reason: ai.finish })}</span>}
              {ai.staleMain && <span className="text-danger block text-[11px]">{t('la.ai.staleMain')}</span>}
            </p>
          )}
          <div>
            <Button variant="primary" className="!text-xs" disabled={!provider || ai?.loading} onClick={() => void askAi(LANG_NAME[lang] ?? 'English')}>
              {ai?.loading ? t('la.ai.loading') : t('la.ai.ask')}
            </Button>
          </div>
        </div>
      )}
      {ai?.text && !ai.loading && <FollowUp dto={dto} />}
      {ai?.text && (
        <div className="mt-2 flex items-center justify-end gap-3">
          {ai.truncated && <span className="text-warning mr-auto text-[11px]">{t('la.ai.truncated')}</span>}
          <button type="button" className="text-accent-fg cursor-pointer text-[11px] hover:underline" disabled={ai.loading} onClick={() => void askAi(LANG_NAME[lang] ?? 'English')}>
            {ai.loading ? t('la.ai.loading') : t('la.ai.again')}
          </button>
        </div>
      )}
    </Card>
  )
}

/**
 * Hỏi tiếp câu trả lời AI. Câu trả lời của câu hỏi tiếp hiện ở khung Trợ lý AI (cột bên phải) chứ
 * không chen vào thẻ này: ở đó AI gọi được công cụ — chạy lệnh chỉ-đọc trên chính host này để kiểm
 * tra điều nó vừa đoán từ số tổng — và cuộc trò chuyện được lưu vào lịch sử như mọi cuộc khác.
 */
function FollowUp({ dto }: { readonly dto: LogReportDto }) {
  const t = useT()
  const followUp = useLogReportStore((s) => s.followUp)
  const hostLabel = useDataStore((s) => s.hosts.find((h) => h.id === dto.hostId)?.label ?? '')
  const [question, setQuestion] = useState('')
  const submit = (e: React.FormEvent): void => {
    e.preventDefault()
    const result = followUp(question, {
      askText: (host) => t('la.ai.followSeed', { host }),
      fixHeading: t('la.ai.fixTitle'),
      range: t(`la.range.${dto.range}` as I18nKey),
      time: fmtRunTime(dto.finishedAt)
    })
    if (result === 'busy') useToastsStore.getState().push(t('la.ai.followBusy'), 'info')
    if (result === 'sent') setQuestion('')
  }
  return (
    <form className="la-follow mt-3 grid grid-cols-[minmax(0,1fr)] gap-1" onSubmit={submit}>
      <div className="flex items-center gap-2">
        <TextInput
          className="!text-xs"
          value={question}
          maxLength={2000}
          placeholder={t('la.ai.followPh')}
          aria-label={t('la.ai.followPh')}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <Button type="submit" variant="primary" className="shrink-0 !text-xs" disabled={!question.trim()}>
          {t('la.ai.followSend')}
        </Button>
      </div>
      <p className="text-subtle text-[10.5px] leading-snug">{t('la.ai.followNote', { host: hostLabel })}</p>
    </form>
  )
}

/**
 * Hướng dẫn khắc phục do AI soạn — thứ user thật sự cần làm, nên đứng riêng một thẻ toàn chiều
 * ngang và nổi hơn các thẻ số liệu. Lệnh trong đây CHỈ để chép: app không chạy lệnh do AI viết
 * (nút Chạy chỉ có ở lệnh do app tự dựng trong Đề xuất xử lý).
 */
function FixGuide({ text }: { readonly text: string }) {
  const t = useT()
  return (
    <section className="la-fix rounded-2xl p-4" aria-label={t('la.ai.fixTitle')}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <span className="la-fix-icon flex size-10 shrink-0 items-center justify-center rounded-xl">
          <DIcon name="wrench" size={20} />
        </span>
        <div className="min-w-52 flex-1">
          <h3 className="text-content text-base leading-tight font-semibold">{t('la.ai.fixTitle')}</h3>
          <p className="text-muted mt-0.5 text-[11.5px] leading-relaxed">{t('la.ai.fixNote')}</p>
        </div>
        <span className="la-fix-tag inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10.5px] font-semibold">✨ AI</span>
      </div>
      <div className="la-ai la-fix-body">
        <MiniMarkdown source={text} />
      </div>
    </section>
  )
}
