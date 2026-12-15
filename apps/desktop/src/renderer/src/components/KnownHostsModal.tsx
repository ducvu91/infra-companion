import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  filterKnownHosts,
  knownHostRows,
  knownHostTotals,
  knownHostsCsv,
  type KnownHostDto,
  type KnownHostFilter,
  type KnownHostGroupFilter,
  type KnownHostRow,
  type KnownHostSince
} from '@infra/shared'
import { Button, ConfirmModal, ModalOrPanel } from './ui'
import { OpenInTabButton } from './OpenInTabButton'
import { useDataStore } from '../stores/data'
import { useSettingsStore } from '../stores/settings'
import { useToastsStore } from '../stores/toasts'
import { useT } from '../i18n'
import type { I18nKey } from '../i18n/dict'
import { KhCopy, KhIcon, KhMenuButton, KhStatus, STATUS_LABEL, type KhIconName } from './knownHosts/khParts'
import { KhDetail } from './knownHosts/KhDetail'
import { KhAddForm } from './knownHosts/KhAddForm'

const LOCALES = { vi: 'vi-VN', en: 'en-US', ja: 'ja-JP' } as const
type Tab = 'list' | 'changes' | 'add' | 'export'
const TABS: readonly { id: Tab; icon: KhIconName; label: I18nKey }[] = [
  { id: 'list', icon: 'list', label: 'kh.tList' },
  { id: 'changes', icon: 'alert', label: 'kh.tChanges' },
  { id: 'add', icon: 'plus', label: 'kh.tAdd' },
  { id: 'export', icon: 'download', label: 'kh.tExport' }
]

/**
 * F44 — fingerprint đã TOFU: rà soát những host key đã tin, lần nào key ĐỔI (vault v22), quên một
 * hay nhiều mục, thêm tay một fingerprint đã đối chiếu ngoài luồng, chép danh sách ra CSV.
 *
 * Không phải để gỡ bế tắc: prompt mismatch vẫn có nút "vẫn tin". Đây là để RÀ SOÁT — trước
 * đây không có đường nào nhìn lại mình đã tin những gì, và sau khi dựng lại server thì mỗi
 * lần nối phải bấm qua một cảnh báo đỏ. Cảnh báo bị bấm quen tay là cảnh báo đã hỏng.
 *
 * Không có ở đây (và vì sao): quét lại host key của cả danh sách (cần mở kết nối SSH tới từng máy,
 * qua jump host/login script — làm nửa vời thì ra "xanh" giả), nhập file known_hosts (app chỉ lưu
 * fingerprint, không lưu public key), thẻ/ghi chú và số lần kết nối (không có dữ liệu).
 */
export function KnownHostsModal({ onClose, embedded }: { onClose?: () => void; embedded?: boolean }) {
  const t = useT()
  const locale = LOCALES[useSettingsStore((s) => s.language)]
  const hosts = useDataStore((s) => s.hosts)
  const groups = useDataStore((s) => s.groups)
  const push = useToastsStore((s) => s.push)
  const [entries, setEntries] = useState<KnownHostDto[]>([])
  const [loaded, setLoaded] = useState(false)
  const [tab, setTab] = useState<Tab>('list')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<KnownHostFilter>('all')
  const [group, setGroup] = useState<KnownHostGroupFilter>(null)
  const [since, setSince] = useState<KnownHostSince>('all')
  const [sortHost, setSortHost] = useState<'none' | 'asc' | 'desc'>('none')
  const [selId, setSelId] = useState<string | null>(null)
  const [checked, setChecked] = useState<Set<string>>(new Set())
  const [confirm, setConfirm] = useState<{ ids: string[]; label: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const load = (): void => {
    setError(null)
    void window.infra.knownHosts
      .list()
      .then((list) => {
        setEntries(list)
        setNow(Date.now())
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoaded(true))
  }
  useEffect(load, [])

  const rows = useMemo(() => knownHostRows(entries, hosts, groups, now), [entries, hosts, groups, now])
  const totals = useMemo(() => knownHostTotals(rows), [rows])
  const shown = useMemo(() => {
    const list = filterKnownHosts(rows, { query, status, group, since, now })
    if (sortHost === 'none') return list
    const dir = sortHost === 'asc' ? 1 : -1
    return [...list].sort((a, b) => dir * a.host.localeCompare(b.host, undefined, { numeric: true }))
  }, [rows, query, status, group, since, now, sortHost])
  const changes = useMemo(() => rows.filter((r) => r.changedAt !== null).sort((a, b) => (b.changedAt ?? 0) - (a.changedAt ?? 0)), [rows])
  const selected = rows.find((r) => r.id === selId) ?? shown[0] ?? null
  const detailRef = useRef<HTMLDivElement | null>(null)
  /**
   * Nút 👁: chọn dòng như bấm vào dòng, NHƯNG phải thấy được là có phản hồi — dòng thường đã được chọn
   * sẵn (bấm dòng trước), và khi hộp hẹp thì khung chi tiết nằm dưới bảng, ngoài tầm nhìn. Nên: cuộn
   * khung chi tiết vào tầm nhìn (tự cuộn đúng vùng cuộn gần nhất — scrollIntoView sẽ cuộn cả các
   * khung cha, kể cả cửa sổ app) rồi cho nó nháy viền một nhịp.
   */
  const revealDetail = (id: string): void => {
    setSelId(id)
    requestAnimationFrame(() => {
      const el = detailRef.current?.firstElementChild as HTMLElement | null
      if (!el) return
      let box: HTMLElement | null = el.parentElement
      while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement
      if (box) {
        const r = el.getBoundingClientRect()
        const b = box.getBoundingClientRect()
        if (r.top < b.top || r.bottom > b.bottom) box.scrollTop += r.top - b.top - 12
      }
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
      const accent = getComputedStyle(document.documentElement).getPropertyValue('--c-accent').trim() || '#8b5cf6'
      el.animate([{ outline: `2px solid ${accent}`, outlineOffset: '2px' }, { outline: '2px solid transparent', outlineOffset: '6px' }], { duration: 900, easing: 'ease-out' })
    })
  }
  const checkedShown = shown.filter((r) => checked.has(r.id))
  const allChecked = shown.length > 0 && checkedShown.length === shown.length

  const groupOptions = useMemo(() => {
    const count = new Map<string, number>()
    let unmatched = 0
    for (const r of rows) {
      if (r.savedHosts.length === 0) unmatched += 1
      for (const id of new Set(r.savedHosts.map((h) => h.groupId).filter((g): g is string => !!g))) count.set(id, (count.get(id) ?? 0) + 1)
    }
    return [
      { value: null as KnownHostGroupFilter, label: t('kh.allGroups') },
      ...groups.filter((g) => count.has(g.id)).map((g) => ({ value: g.id as KnownHostGroupFilter, label: g.name, hint: String(count.get(g.id)) })),
      ...(unmatched > 0 ? [{ value: '' as KnownHostGroupFilter, label: t('kh.noSaved'), hint: String(unmatched) }] : [])
    ]
  }, [rows, groups, t])

  const copied = (what: string): void => push(what, 'info')
  const run = async (fn: () => Promise<KnownHostDto[]>): Promise<void> => {
    setError(null)
    try {
      setEntries(await fn())
      setNow(Date.now())
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  const forget = (ids: string[]): void => {
    void run(() => (ids.length === 1 ? window.infra.knownHosts.forget(ids[0]!) : window.infra.knownHosts.forgetMany(ids))).then(() => {
      setChecked((cur) => new Set([...cur].filter((id) => !ids.includes(id))))
    })
  }
  const exportCsv = (list: readonly KnownHostRow[]): void => {
    void navigator.clipboard.writeText(knownHostsCsv(list)).then(() => copied(t('kh.exported', { n: list.length })))
  }
  const date = (ts: number): string => new Date(ts).toLocaleString(locale, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  const fmtDate = (ts: number | null): string => (ts === null ? '—' : date(ts))
  /** Ô ngày trong bảng: ngày ở dòng trên, giờ dòng dưới — để cột hẹp mà 3 ngôn ngữ đều không xuống dòng lung tung. */
  const dateCell = (ts: number, first = false) => (
    <span className={`kh-col-date ${first ? 'kh-col-first ' : ''}text-[11px] leading-tight tabular-nums`} title={date(ts)}>
      <span className="text-muted block">{new Date(ts).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric' })}</span>
      <span className="text-subtle block">{new Date(ts).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</span>
    </span>
  )

  const header = (
    <div className="flex min-w-0 items-center gap-3">
      <span className="kh-hero flex size-11 shrink-0 items-center justify-center rounded-xl">
        <KhIcon name="fingerprint" size={26} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-content truncate text-base font-semibold">{t('knownHosts.title')}</div>
        <div className="text-muted truncate text-xs">{t('kh.subtitle')}</div>
      </div>
      {!embedded && <OpenInTabButton kind="known-hosts" onDone={onClose} />}
    </div>
  )

  const footer =
    tab === 'list' && rows.length > 0 ? (
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-muted flex cursor-pointer items-center gap-2 text-xs">
          <input
            type="checkbox"
            className="accent-accent"
            checked={allChecked}
            onChange={() => setChecked(allChecked ? new Set([...checked].filter((id) => !shown.some((r) => r.id === id))) : new Set([...checked, ...shown.map((r) => r.id)]))}
          />
          {t('kh.selected', { n: checkedShown.length, total: shown.length })}
        </label>
        <span className="flex-1" />
        <button
          type="button"
          className="kh-danger flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
          disabled={checkedShown.length === 0}
          onClick={() => setConfirm({ ids: checkedShown.map((r) => r.id), label: t('kh.nItems', { n: checkedShown.length }) })}
        >
          <KhIcon name="trash" size={14} />
          {t('kh.forgetSelected')}
        </button>
        <Button type="button" className="!py-1.5 !text-xs" onClick={() => exportCsv(checkedShown.length > 0 ? checkedShown : shown)}>
          <span className="inline-flex items-center gap-1.5">
            <KhIcon name="download" size={14} />
            {checkedShown.length > 0 ? t('kh.exportSelected') : t('kh.exportList')}
          </span>
        </Button>
        <Button type="button" variant="primary" className="!py-1.5 !text-xs" onClick={() => setTab('add')}>
          <span className="inline-flex items-center gap-1.5">
            <KhIcon name="plus" size={14} />
            {t('kh.addBtn')}
          </span>
        </Button>
      </div>
    ) : undefined

  const tile = (icon: KhIconName, tone: string, label: string, value: string, sub?: string, filter?: KnownHostFilter) => {
    const on = filter !== undefined && status === filter
    const body = (
      <>
        <span className="kh-tile-icon flex size-10 shrink-0 items-center justify-center rounded-lg">
          <KhIcon name={icon} size={20} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="text-muted block truncate text-[11px]">{label}</span>
          <span className="text-content block truncate text-xl leading-tight font-semibold tabular-nums">{value}</span>
          {sub && <span className="text-subtle block truncate text-[10.5px]">{sub}</span>}
        </span>
      </>
    )
    const cls = 'kh-tile ui-card flex min-w-0 items-center gap-3 px-3 py-2.5 text-left'
    const style = { '--tone': tone } as CSSProperties
    return filter === undefined ? (
      <div className={cls} style={style}>
        {body}
      </div>
    ) : (
      <button
        type="button"
        className={`${cls} cursor-pointer`}
        style={style}
        aria-pressed={on}
        title={t('kh.tileFilter')}
        onClick={() => {
          setStatus(on ? 'all' : filter)
          setTab('list')
        }}
      >
        {body}
      </button>
    )
  }

  const statusOptions: { value: KnownHostFilter; label: string; hint: string }[] = [
    { value: 'all', label: t('kh.allStatus'), hint: String(totals.total) },
    { value: 'trusted', label: t('kh.sTrusted'), hint: String(totals.trusted) },
    { value: 'changed', label: t('kh.sChanged'), hint: String(totals.changed) },
    { value: 'stale', label: t('kh.sStale'), hint: String(totals.stale) },
    { value: 'shared', label: t('kh.sShared'), hint: String(totals.shared) }
  ]
  const sinceOptions: { value: KnownHostSince; label: string }[] = [
    { value: 'all', label: t('kh.sinceAll') },
    { value: '1d', label: t('kh.since1d') },
    { value: '7d', label: t('kh.since7d') },
    { value: '30d', label: t('kh.since30d') }
  ]

  return (
    <ModalOrPanel embedded={embedded} title={t('knownHosts.title')} onClose={onClose} header={header} footer={footer} width="w-[min(1240px,95vw)]">
      {/* Popup giữ chiều cao tối thiểu để đổi tab không làm hộp nhảy lên xuống. */}
      <div className={`@container w-full ${embedded ? '' : 'min-h-[min(660px,70vh)]'}`}>
        <div className="kh-tabs mb-3 grid grid-cols-2 gap-1 p-1 @2xl:grid-cols-4" role="tablist">
          {TABS.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} className="kh-tab relative flex cursor-pointer items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium" onClick={() => setTab(x.id)}>
              <KhIcon name={x.icon} size={15} />
              <span className="truncate">{t(x.label)}</span>
              {x.id === 'changes' && totals.changed > 0 && <span className="kh-badge tabular-nums">{totals.changed}</span>}
            </button>
          ))}
        </div>

        {error && <p className="text-danger mb-3 text-xs">{error}</p>}

        {tab === 'list' && (
          <>
            <div className="mb-3 grid grid-cols-2 gap-2.5 @3xl:grid-cols-3 @6xl:grid-cols-6">
              {tile('fingerprint', 'var(--c-accent)', t('kh.total'), String(totals.total), undefined, 'all')}
              {tile('shield', 'var(--c-success)', t('kh.sTrusted'), String(totals.trusted), undefined, 'trusted')}
              {tile('alert', totals.changed > 0 ? 'var(--c-warning)' : 'var(--c-muted)', t('kh.sChanged'), String(totals.changed), t('kh.changedSub'), 'changed')}
              {tile('clock', 'var(--tone-blue)', t('kh.sStale'), String(totals.stale), t('kh.staleSub'), 'stale')}
              {tile('link', 'var(--tone-violet)', t('kh.sShared'), String(totals.shared), t('kh.sharedSub'), 'shared')}
              {tile('refresh', 'var(--tone-cyan)', t('kh.lastUpdate'), totals.lastUpdate === null ? '—' : new Date(totals.lastUpdate).toLocaleDateString(locale), totals.lastUpdate === null ? undefined : new Date(totals.lastUpdate).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }))}
            </div>

            <div className="kh-info mb-3 flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-xs leading-relaxed">
              <KhIcon name="info" size={16} className="text-accent-fg mt-px" />
              <p className="text-muted min-w-0 flex-1">
                <b className="text-content">TOFU (Trust On First Use):</b> {t('knownHosts.desc')}
              </p>
            </div>

            {!loaded ? (
              <p className="text-subtle py-8 text-center text-xs">{t('kh.loading')}</p>
            ) : rows.length === 0 ? (
              <div className="ui-card text-subtle flex flex-col items-center gap-2 px-6 py-10 text-center text-xs">
                <KhIcon name="fingerprint" size={32} />
                <p>{t('knownHosts.empty')}</p>
                <p className="max-w-md">{t('kh.emptyHint')}</p>
                <Button type="button" className="mt-1 !py-1 !text-xs" onClick={() => setTab('add')}>
                  {t('kh.addBtn')}
                </Button>
              </div>
            ) : (
              <div className="grid items-start gap-3 @5xl:grid-cols-[minmax(0,1fr)_minmax(18rem,21rem)]">
                <div className="@container min-w-0">
                  <div className="mb-2 grid grid-cols-[repeat(3,minmax(0,1fr))_auto] gap-2 @2xl:grid-cols-[minmax(0,1.6fr)_repeat(3,minmax(0,1fr))_auto]">
                    <label className="kh-ctl col-span-full flex h-8 min-w-0 items-center gap-2 rounded-md px-2.5 @2xl:col-span-1">
                      <KhIcon name="search" size={14} className="text-subtle" />
                      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('kh.search')} className="text-content placeholder-subtle min-w-0 flex-1 bg-transparent text-xs outline-none" />
                      {query && (
                        <button type="button" className="text-subtle hover:text-content cursor-pointer text-xs" onClick={() => setQuery('')}>
                          ✕
                        </button>
                      )}
                    </label>
                    <KhMenuButton icon="layers" label={groupOptions.find((o) => o.value === group)?.label ?? t('kh.allGroups')} value={group} options={groupOptions} onChange={setGroup} active={group !== null} />
                    <KhMenuButton icon="shield" label={statusOptions.find((o) => o.value === status)!.label} value={status} options={statusOptions} onChange={setStatus} active={status !== 'all'} />
                    <KhMenuButton icon="clock" label={sinceOptions.find((o) => o.value === since)!.label} value={since} options={sinceOptions} onChange={setSince} active={since !== 'all'} />
                    <button type="button" className="kh-ibtn flex size-8 cursor-pointer items-center justify-center rounded-md" title={t('kh.reload')} onClick={load}>
                      <KhIcon name="refresh" size={15} />
                    </button>
                  </div>

                  {shown.length === 0 ? (
                    <p className="ui-card text-subtle py-8 text-center text-xs">{t('knownHosts.noMatch')}</p>
                  ) : (
                    <div className="ui-card kh-table overflow-hidden">
                      <div className="kh-thead text-muted grid items-center gap-2 px-3 py-2 text-[11px] font-medium">
                        <span />
                        <button type="button" className="hover:text-content flex cursor-pointer items-center gap-1 text-left" onClick={() => setSortHost(sortHost === 'none' ? 'asc' : sortHost === 'asc' ? 'desc' : 'none')}>
                          {t('kh.colHost')}
                          <span className="text-subtle">{sortHost === 'asc' ? '▲' : sortHost === 'desc' ? '▼' : '↕'}</span>
                        </button>
                        <span className="kh-col-group">{t('kh.colGroup')}</span>
                        <span>Fingerprint (SHA256)</span>
                        <span>{t('kh.colStatus')}</span>
                        <span className="kh-col-date kh-col-first">{t('kh.firstSeen')}</span>
                        <span className="kh-col-date">{t('kh.lastSeen')}</span>
                        <span className="text-right">{t('kh.colActions')}</span>
                      </div>
                      {shown.map((r) => {
                        const isSel = selected?.id === r.id
                        const h = r.savedHosts[0]
                        return (
                          <div
                            key={r.id}
                            role="row"
                            aria-selected={isSel}
                            data-status={r.status}
                            className="kh-row grid cursor-pointer items-center gap-2 px-3 py-2"
                            onClick={() => setSelId(r.id)}
                          >
                            <input
                              type="checkbox"
                              className="accent-accent"
                              checked={checked.has(r.id)}
                              aria-label={r.hostPattern}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => {
                                const next = new Set(checked)
                                if (next.has(r.id)) next.delete(r.id)
                                else next.add(r.id)
                                setChecked(next)
                              }}
                            />
                            <div className="flex min-w-0 items-center gap-2">
                              <span className="kh-hosticon flex size-7 shrink-0 items-center justify-center rounded-md">
                                <KhIcon name="layers" size={14} />
                              </span>
                              <div className="min-w-0">
                                <div className="text-content truncate font-mono text-xs font-medium" title={r.hostPattern}>
                                  {r.host}
                                  {r.port !== 22 && <span className="text-muted">:{r.port}</span>}
                                </div>
                                <div className="text-subtle truncate text-[11px]">
                                  {h ? h.label : t('kh.noSaved')}
                                  {r.savedHosts.length > 1 && ` +${r.savedHosts.length - 1}`}
                                </div>
                              </div>
                            </div>
                            <span className="kh-col-group min-w-0">{h?.groupName ? <span className="kh-group truncate px-2 py-0.5 text-[10.5px] font-medium">{h.groupName}</span> : <span className="text-subtle text-xs">—</span>}</span>
                            <div className="kh-fp flex min-w-0 items-center gap-1 rounded-md py-0.5 pr-0.5 pl-2">
                              <span className="text-content min-w-0 flex-1 truncate font-mono text-[11px]" title={r.fingerprintSha256}>
                                {r.fingerprintSha256}
                              </span>
                              <KhCopy text={r.fingerprintSha256} title={t('kh.copyFp')} onCopied={() => copied(t('kh.copiedFp'))} className="!size-6" />
                            </div>
                            <span className="min-w-0">
                              <KhStatus status={r.status} label={t(STATUS_LABEL[r.status])} />
                            </span>
                            {dateCell(r.firstSeen, true)}
                            {dateCell(r.lastSeen)}
                            <div className="flex justify-end gap-1">
                              <button type="button" className="kh-ibtn flex size-7 cursor-pointer items-center justify-center rounded-md" title={t('kh.view')}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  revealDetail(r.id)
                                }}
                              >
                                <KhIcon name="eye" size={14} />
                              </button>
                              <button
                                type="button"
                                className="kh-ibtn kh-ibtn-danger flex size-7 cursor-pointer items-center justify-center rounded-md"
                                title={t('knownHosts.forget')}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setConfirm({ ids: [r.id], label: r.hostPattern })
                                }}
                              >
                                <KhIcon name="trash" size={14} />
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
                <div ref={detailRef} className="min-w-0">
                  <KhDetail row={selected} locale={locale} onCopied={copied} onForget={(r) => setConfirm({ ids: [r.id], label: r.hostPattern })} />
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'changes' && (
          <div className="grid gap-3">
            <div className="kh-info flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-xs leading-relaxed">
              <KhIcon name="alert" size={16} className="text-warning mt-px" />
              <p className="text-muted">{t('kh.changesHint')}</p>
            </div>
            {changes.length === 0 ? (
              <div className="ui-card text-subtle flex flex-col items-center gap-2 px-6 py-10 text-center text-xs">
                <KhIcon name="shield" size={30} />
                {t('kh.changesNone')}
              </div>
            ) : (
              changes.map((r) => (
                <div key={r.id} className="ui-card kh-change grid gap-2 p-3" style={{ '--tone': r.status === 'changed' ? 'var(--c-warning)' : 'var(--c-edge-strong)' } as CSSProperties}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-content font-mono text-sm font-semibold">{r.hostPattern}</span>
                    {r.savedHosts[0] && <span className="text-muted text-xs">{r.savedHosts.map((h) => h.label).join(', ')}</span>}
                    <span className="text-subtle font-mono text-[11px]">{r.keyType}</span>
                    <span className="flex-1" />
                    {r.status === 'changed' && <KhStatus status="changed" label={t('kh.sChanged')} />}
                    <span className="text-muted text-[11px] tabular-nums">{fmtDate(r.changedAt)}</span>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                  <div className="grid min-w-0 flex-1 basis-80 gap-1 font-mono text-[11px]">
                    <div className="text-subtle break-all">
                      <span className="kh-diff-old mr-1.5 px-1">−</span>
                      {r.prevFingerprint ?? '—'}
                    </div>
                    <div className="text-content break-all">
                      <span className="kh-diff-new mr-1.5 px-1">+</span>
                      {r.fingerprintSha256}
                    </div>
                  </div>
                  <div className="ml-auto flex shrink-0 gap-1.5">
                    <Button
                      type="button"
                      className="!px-2.5 !py-1 !text-xs"
                      onClick={() => {
                        setSelId(r.id)
                        setStatus('all')
                        setQuery('')
                        setGroup(null)
                        setSince('all')
                        setTab('list')
                      }}
                    >
                      {t('kh.view')}
                    </Button>
                    <button type="button" className="kh-danger flex cursor-pointer items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium" onClick={() => setConfirm({ ids: [r.id], label: r.hostPattern })}>
                      <KhIcon name="trash" size={13} />
                      {t('knownHosts.forget')}
                    </button>
                  </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'add' && (
          <KhAddForm
            entries={entries}
            onCopied={copied}
            onDone={() => setTab('list')}
            onAdd={async (input) => {
              const list = await window.infra.knownHosts.add(input)
              setEntries(list)
              setNow(Date.now())
              const added = list.find((e) => e.keyType === input.keyType && e.hostPattern === (input.port === 22 ? input.host : `[${input.host}]:${input.port}`))
              if (added) setSelId(added.id)
              push(t('kh.added'), 'info')
            }}
          />
        )}

        {tab === 'export' && (
          <div className="grid gap-3 @4xl:grid-cols-2">
            <div className="ui-card p-4 text-xs leading-relaxed">
              <div className="text-content mb-2 flex items-center gap-2 text-sm font-semibold">
                <KhIcon name="download" size={16} className="text-accent-fg" />
                {t('kh.exportTitle')}
              </div>
              <p className="text-muted mb-3">{t('kh.exportHint')}</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="primary" className="!py-1.5 !text-xs" disabled={rows.length === 0} onClick={() => exportCsv(rows)}>
                  {t('kh.exportAll', { n: rows.length })}
                </Button>
                {shown.length !== rows.length && (
                  <Button type="button" className="!py-1.5 !text-xs" disabled={shown.length === 0} onClick={() => exportCsv(shown)}>
                    {t('kh.exportFiltered', { n: shown.length })}
                  </Button>
                )}
              </div>
            </div>
            <div className="kh-panel rounded-lg p-4 text-xs leading-relaxed">
              <div className="text-content mb-2 flex items-center gap-1.5 font-medium">
                <KhIcon name="info" size={14} className="text-accent-fg" />
                {t('kh.importTitle')}
              </div>
              <p className="text-muted">{t('kh.importHint')}</p>
            </div>
          </div>
        )}

        {confirm && (
          <ConfirmModal
            title={t('knownHosts.forget')}
            message={confirm.ids.length === 1 ? t('knownHosts.forgetConfirm', { host: confirm.label }) : t('kh.forgetManyConfirm', { n: confirm.ids.length })}
            confirmLabel={t('knownHosts.forget')}
            onConfirm={() => {
              forget(confirm.ids)
              setConfirm(null)
            }}
            onCancel={() => setConfirm(null)}
          />
        )}
      </div>
    </ModalOrPanel>
  )
}
