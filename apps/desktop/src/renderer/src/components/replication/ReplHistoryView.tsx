import { useCallback, useEffect, useState, type CSSProperties } from 'react'
import { schemaDiffTables, type ReplRunDetailDto, type ReplRunDto } from '@infra/shared'
import { errorMessage, useToastsStore } from '../../stores/toasts'
import { useT } from '../../i18n'
import { Button, ConfirmModal } from '../ui'
import { DIcon } from '../docker/DockerArt'
import { Card } from './ReplParts'
import { ChecksumTable, SchemaDiffTable, TableDiffTable, VarsTable } from './ReplCompareTables'

/**
 * Lịch sử các lần so lệch. Vá dữ liệu lệch là việc kéo dài nhiều ngày, mà mỗi lần quét là kết quả
 * cũ biến khỏi màn hình — không lưu thì không ai trả lời được "so với lần trước đã bớt lệch chưa".
 * Ghi TỰ ĐỘNG (main lưu sau mỗi lần quét/đếm/checksum), xoá THỦ CÔNG: chỉ user biết bản nào còn cần.
 */

/** Cùng trần với `VaultService.REPL_RUN_CAP` — nói thẳng ra để user biết bản cũ sẽ rơi. */
const RUN_CAP = 200

export function ReplHistoryView({ pairId, pairName }: { pairId: string; pairName: string }) {
  const t = useT()
  const [allPairs, setAllPairs] = useState(false)
  const [runs, setRuns] = useState<ReplRunDto[] | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ReplRunDetailDto | null>(null)
  const [detailBusy, setDetailBusy] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      setRuns(await window.infra.replication.historyList(allPairs ? undefined : pairId))
    } catch (error) {
      useToastsStore.getState().push(errorMessage(error))
      setRuns([])
    }
  }, [allPairs, pairId])

  useEffect(() => {
    setOpenId(null)
    setDetail(null)
    void load()
  }, [load])

  const openRun = async (run: ReplRunDto): Promise<void> => {
    if (openId === run.id) {
      setOpenId(null)
      setDetail(null)
      return
    }
    setOpenId(run.id)
    setDetail(null)
    setDetailBusy(true)
    try {
      setDetail(await window.infra.replication.historyGet(run.id))
    } catch (error) {
      useToastsStore.getState().push(errorMessage(error))
    } finally {
      setDetailBusy(false)
    }
  }

  const remove = async (id: string): Promise<void> => {
    try {
      await window.infra.replication.historyDelete(id)
      if (openId === id) {
        setOpenId(null)
        setDetail(null)
      }
      await load()
    } catch (error) {
      useToastsStore.getState().push(errorMessage(error))
    }
  }

  const clear = async (): Promise<void> => {
    setConfirmClear(false)
    try {
      const n = await window.infra.replication.historyClear(allPairs ? undefined : pairId)
      useToastsStore.getState().push(t('repl.hist.cleared', { n }), 'info')
      setOpenId(null)
      setDetail(null)
      await load()
    } catch (error) {
      useToastsStore.getState().push(errorMessage(error))
    }
  }

  return (
    <Card
      icon="clock"
      title={t('rp.histTitle')}
      right={
        <span className="flex items-center gap-2">
          <label className="text-muted flex cursor-pointer items-center gap-1.5 text-xs select-none">
            <input type="checkbox" className="accent-accent" checked={allPairs} onChange={(e) => setAllPairs(e.target.checked)} />
            {t('repl.hist.allPairs')}
          </label>
          <span className="um-count tabular-nums">{runs?.length ?? 0}</span>
          <button type="button" className="um-icon-btn flex size-7 cursor-pointer items-center justify-center" title={t('rp.refresh')} onClick={() => void load()}>
            <DIcon name="refresh" size={13} />
          </button>
          <Button className="!px-2.5 !py-1 !text-xs" disabled={(runs?.length ?? 0) === 0} onClick={() => setConfirmClear(true)}>
            {t('repl.hist.clear')}
          </Button>
        </span>
      }
    >
      {runs !== null && runs.length === 0 && <p className="text-subtle px-2 py-10 text-center text-xs leading-relaxed">{t('repl.hist.empty')}</p>}

      <div className="grid gap-1.5">
        {(runs ?? []).map((run) => (
          <div key={run.id} className="rp-hist rounded-lg" aria-expanded={openId === run.id}>
            <div className="flex items-center gap-2 px-2.5 py-2">
              <button type="button" className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-left" onClick={() => void openRun(run)}>
                <span className={`text-subtle transition-transform ${openId === run.id ? 'rotate-90' : ''}`}>
                  <DIcon name="chevron" size={12} />
                </span>
                <span className="text-content shrink-0 font-mono text-[11.5px] tabular-nums">{new Date(run.createdAt).toLocaleString()}</span>
                <KindBadge kind={run.kind} />
                <span className="text-muted min-w-0 truncate text-xs">
                  {run.masterLabel || '—'} → {run.replicaLabel || '—'}
                  {allPairs && <span className="text-subtle"> · {run.pairName}</span>}
                </span>
                <Summary run={run} />
              </button>
              <button type="button" className="um-icon-btn flex size-7 shrink-0 cursor-pointer items-center justify-center" title={t('repl.hist.delete')} onClick={() => void remove(run.id)}>
                ✕
              </button>
            </div>
            {openId === run.id && (
              <div className="border-edge/60 border-t px-3 py-3">
                {detailBusy && <p className="text-subtle px-2 py-4 text-center text-xs">…</p>}
                {!detailBusy && detail && <RunDetail detail={detail} />}
                {!detailBusy && !detail && <p className="text-subtle px-2 py-4 text-center text-xs">{t('repl.hist.gone')}</p>}
              </div>
            )}
          </div>
        ))}
      </div>

      <p className="text-subtle mt-3 text-[10.5px] leading-relaxed">{t('repl.hist.note', { n: RUN_CAP })}</p>

      {confirmClear && (
        <ConfirmModal
          title={t('repl.hist.clearTitle')}
          message={allPairs ? t('repl.hist.clearAllAsk') : t('repl.hist.clearPairAsk', { name: pairName })}
          confirmLabel={t('repl.hist.clear')}
          onConfirm={() => void clear()}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </Card>
  )
}

function KindBadge({ kind }: { kind: ReplRunDto['kind'] }) {
  const t = useT()
  const label = t(kind === 'scan' ? 'repl.hist.kind.scan' : kind === 'count' ? 'repl.hist.kind.count' : 'repl.hist.kind.checksum')
  // Quét nhanh chỉ là ước lượng; đếm/checksum là kết luận chắc chắn → tô khác để nhìn là biết
  const tone = kind === 'scan' ? 'var(--c-muted)' : 'var(--c-accent)'
  return (
    <span className="um-pill shrink-0 px-2 py-px text-[10px] font-semibold uppercase" style={{ '--tone': tone } as CSSProperties}>
      {label}
    </span>
  )
}

function Summary({ run }: { run: ReplRunDto }) {
  const t = useT()
  const chips: string[] = []
  if (run.kind === 'scan') {
    if (run.tableDiffs > 0) chips.push(t('repl.hist.sumTables', { n: run.tableDiffs }))
    if (run.columnDiffs > 0) chips.push(t('repl.hist.sumColumns', { n: run.columnDiffs }))
    if (run.indexDiffs > 0) chips.push(t('repl.hist.sumIndexes', { n: run.indexDiffs }))
    if (run.varDiffs > 0) chips.push(t('repl.hist.sumVars', { n: run.varDiffs }))
  } else if (run.mismatches > 0) chips.push(t('repl.hist.sumMismatch', { n: run.mismatches, total: run.checked }))
  else chips.push(t('repl.hist.sumChecked', { n: run.checked }))
  const clean = chips.length === 0 || (run.kind !== 'scan' && run.mismatches === 0)
  const tone = clean ? 'var(--c-success)' : 'var(--c-warning)'
  return (
    <span className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-[11.5px]" style={{ color: `color-mix(in srgb, ${tone} 75%, var(--c-content))` }}>
      <span className="size-2 rounded-full" style={{ background: tone }} />
      {chips.length > 0 ? chips.join(' · ') : t('repl.hist.clean')}
    </span>
  )
}

function RunDetail({ detail }: { detail: ReplRunDetailDto }) {
  const t = useT()
  if (detail.locked) return <p className="text-warning px-2 py-4 text-center text-xs">{t('repl.hist.locked')}</p>
  const empty = detail.tables.length === 0 && detail.columns.length === 0 && detail.indexes.length === 0 && detail.variables.length === 0 && detail.rows.length === 0
  const schema = schemaDiffTables(detail)
  const h = (title: string, n: number) => (
    <p className="text-muted mb-1.5 flex items-center gap-2 text-[11px] font-semibold tracking-wide uppercase">
      {title} <span className="um-count tabular-nums">{n}</span>
    </p>
  )
  return (
    <div className="grid gap-3">
      {detail.truncated && <p className="text-warning text-[11px]">{t('repl.hist.truncated')}</p>}
      {detail.hasFilters && <p className="text-subtle text-[11px]">{t('repl.cmp.filterNote')}</p>}
      {empty && <p className="text-subtle px-2 py-4 text-center text-xs">{t('repl.hist.clean')}</p>}
      {detail.tables.length > 0 && (
        <div>
          {h(t('repl.cmp.tables'), detail.tables.length)}
          <TableDiffTable diffs={detail.tables} schema={schema} emptyText={t('repl.cmp.tablesOk')} />
        </div>
      )}
      {detail.rows.length > 0 && (
        <div>
          {h(t('repl.cmp.exact'), detail.rows.length)}
          <ChecksumTable rows={detail.rows} />
        </div>
      )}
      {detail.columns.length > 0 && (
        <div>
          {h(t('repl.cmp.columns'), detail.columns.length)}
          <SchemaDiffTable kind="columns" diffs={detail.columns} showTable />
        </div>
      )}
      {detail.indexes.length > 0 && (
        <div>
          {h(t('repl.cmp.indexes'), detail.indexes.length)}
          <SchemaDiffTable kind="indexes" diffs={detail.indexes} showTable />
        </div>
      )}
      {detail.variables.length > 0 && (
        <div>
          {h(t('repl.cmp.vars'), detail.variables.length)}
          <VarsTable variables={detail.variables} />
        </div>
      )}
    </div>
  )
}
