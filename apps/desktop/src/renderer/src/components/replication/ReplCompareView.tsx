import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { replDiffStats, schemaDiffTables, visibleTableDiffs, worthCounting, type ReplChecksumRowDto, type ReplCompareResultDto } from '@infra/shared'
import { errorMessage, useToastsStore } from '../../stores/toasts'
import { useT } from '../../i18n'
import { Button } from '../ui'
import { DIcon } from '../docker/DockerArt'
import { Card, PickMenu, StatTile, type PickItem } from './ReplParts'
import { ChecksumTable, SchemaDiffTable, TableDiffTable, VarsTable } from './ReplCompareTables'
import { readLs, writeLs } from './replFormat'

/** Cùng trần với main (MAX_CHECKSUM_TABLES) — hiện ra để user biết trước, không cắt âm thầm. */
const MAX_PICK = 50
const LS_ONLY_DIFF = 'infra.repl.onlyDiff'

/**
 * So lệch THỰC TẾ giữa master và MỘT slave, chạy theo yêu cầu. Hai bước cố ý tách rời:
 *  1. "Quét nhanh" đọc information_schema — vài giây, số dòng chỉ là ƯỚC LƯỢNG. Tự chạy khi mở
 *     tab: để màn hình trống thì bước 2 (chỉ hiện sau khi có kết quả) không bao giờ lộ ra.
 *  2. Tick bảng đáng ngờ rồi mới đếm chính xác / checksum — mỗi bảng quét toàn bộ ở CẢ HAI server
 *     nên phải là hành động có chủ đích, KHÔNG BAO GIỜ chạy tự động.
 * Mỗi lần chạy được main TỰ LƯU vào lịch sử (`saveRun` ở main/ipc/replication).
 */
export function ReplCompareView({
  pairId,
  replicaId,
  replicaItems,
  onReplica
}: {
  readonly pairId: string
  readonly replicaId: string
  readonly replicaItems: PickItem[]
  readonly onReplica: (id: string) => void
}) {
  const t = useT()
  const [result, setResult] = useState<ReplCompareResultDto | null>(null)
  const [scanMs, setScanMs] = useState<number | null>(null)
  const [scanAt, setScanAt] = useState<number | null>(null)
  const [scanning, setScanning] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [rows, setRows] = useState<ReplChecksumRowDto[] | null>(null)
  const [deepBusy, setDeepBusy] = useState<'count' | 'checksum' | null>(null)
  const [onlyDiff, setOnlyDiff] = useState(() => readLs(LS_ONLY_DIFF, ['1', '0'], '1') === '1')
  const [selTable, setSelTable] = useState<string | null>(null)

  const scan = async (): Promise<void> => {
    setScanning(true)
    setRows(null)
    setPicked(new Set())
    setSelTable(null)
    const t0 = performance.now()
    try {
      setResult(await window.infra.replication.compare(pairId, replicaId || undefined))
      setScanMs(performance.now() - t0)
      setScanAt(Date.now())
    } catch (error) {
      useToastsStore.getState().push(errorMessage(error))
    } finally {
      setScanning(false)
    }
  }

  const runDeep = async (mode: 'count' | 'checksum'): Promise<void> => {
    const tables = (result?.tables ?? []).filter((d) => picked.has(`${d.schema}.${d.name}`)).map((d) => ({ schema: d.schema, name: d.name }))
    if (tables.length === 0) return
    setDeepBusy(mode)
    try {
      setRows(await window.infra.replication.checksum(pairId, tables, mode, replicaId || undefined))
    } catch (error) {
      useToastsStore.getState().push(errorMessage(error))
    } finally {
      setDeepBusy(null)
    }
  }

  /**
   * Tự quét nhanh khi mở tab và khi đổi cặp / đổi slave. Đọc `scan` qua ref (hàm mới mỗi lần render,
   * để trong deps là quét liên tục); khoá theo `pairId|replicaId` để StrictMode chạy hai lần cũng không quét đôi.
   */
  const scanRef = useRef(scan)
  scanRef.current = scan
  const autoScannedFor = useRef<string | null>(null)
  useEffect(() => {
    const key = `${pairId}|${replicaId}`
    if (autoScannedFor.current === key) return
    autoScannedFor.current = key
    setResult(null)
    void scanRef.current()
  }, [pairId, replicaId])

  const toggle = (key: string): void =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else if (next.size < MAX_PICK) next.add(key)
      return next
    })

  const ok = result?.ok ? result : null
  const stats = ok ? replDiffStats(ok) : null
  const schema = ok ? schemaDiffTables(ok) : new Map<string, { columns: number; indexes: number }>()
  const visible = ok ? visibleTableDiffs(ok.tables, schema, onlyDiff ? 'diff' : 'all') : []
  const diffCount = ok ? visibleTableDiffs(ok.tables, schema, 'diff').length : 0
  const cols = ok ? (selTable ? ok.columns.filter((c) => c.table === selTable) : ok.columns) : []
  const idxs = ok ? (selTable ? ok.indexes.filter((c) => c.table === selTable) : ok.indexes) : []
  const replicaLabel = replicaItems.find((r) => r.id === replicaId)?.label ?? ''

  const countable = ok ? ok.tables.filter(worthCounting) : []
  const pickCountable = (): void => setPicked(new Set(countable.slice(0, MAX_PICK).map((d) => `${d.schema}.${d.name}`)))
  const pickedHint = picked.size === 0 ? t('repl.cmp.needPick') : undefined
  const selChip = selTable && (
    <button type="button" className="um-chip inline-flex max-w-64 cursor-pointer items-center gap-1 px-2 py-0.5 text-[11px]" title={t('rp.cmp.clearSel')} onClick={() => setSelTable(null)}>
      <span className="truncate font-mono">{selTable}</span> ✕
    </button>
  )

  return (
    <div className="grid gap-4">
      {/* ── thanh công cụ ── */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted text-xs">{t('rp.cmp.forReplica')}</span>
        <PickMenu
          className="um-icon-btn flex h-8 min-w-52 cursor-pointer items-center gap-2 px-2.5 text-xs"
          button={
            <>
              <span className="size-2 shrink-0 rounded-full" style={{ background: replicaItems.find((r) => r.id === replicaId)?.dot ?? 'var(--c-edge-strong)' }} />
              <span className="text-content min-w-0 flex-1 truncate text-left">{replicaLabel || '—'}</span>
              <DIcon name="chevron" size={12} className="rotate-90" />
            </>
          }
          items={replicaItems}
          value={replicaId}
          onPick={onReplica}
        />
        <Button variant="primary" className="!py-1.5 !text-xs" disabled={scanning} onClick={() => void scan()}>
          <span className="inline-flex items-center gap-1.5">
            <DIcon name="search" size={13} className={scanning ? 'animate-pulse' : ''} />
            {scanning ? t('rp.cmp.scanning') : t('repl.cmp.scan')}
          </span>
        </Button>
        <Button className="!py-1.5 !text-xs" disabled={!ok || deepBusy !== null || picked.size === 0} title={pickedHint ?? t('repl.cmp.countTip')} onClick={() => void runDeep('count')}>
          <span className="inline-flex items-center gap-1.5">
            <DIcon name="hash" size={13} />
            {deepBusy === 'count' ? '…' : t('repl.cmp.count')}
          </span>
        </Button>
        <Button className="!py-1.5 !text-xs" disabled={!ok || deepBusy !== null || picked.size === 0} title={pickedHint ?? t('repl.cmp.checksumTip')} onClick={() => void runDeep('checksum')}>
          <span className="inline-flex items-center gap-1.5">
            <DIcon name="table" size={13} />
            {deepBusy === 'checksum' ? '…' : t('repl.cmp.checksum')}
          </span>
        </Button>
        <span className="flex-1" />
        {ok && (
          <label className="text-muted flex cursor-pointer items-center gap-1.5 text-xs select-none">
            <input
              type="checkbox"
              className="accent-accent"
              checked={onlyDiff}
              onChange={(e) => {
                setOnlyDiff(e.target.checked)
                writeLs(LS_ONLY_DIFF, e.target.checked ? '1' : '0')
              }}
            />
            {t('rp.cmp.onlyDiff', { n: diffCount })}
          </label>
        )}
      </div>

      {!result && <p className="ui-card text-muted px-4 py-8 text-center text-xs">{scanning ? t('repl.cmp.hint') : t('rp.cmp.idle')}</p>}
      {result && !result.ok && <p className="ui-card text-danger px-4 py-4 text-xs">{result.error}</p>}

      {ok && stats && (
        <>
          <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-3 @6xl:grid-cols-6">
            <StatTile icon={<DIcon name="table" size={18} />} tone="var(--tone-blue)" label={t('rp.cmp.tTotal')} value={String(stats.tables)} sub={stats.filtered ? t('rp.cmp.tFiltered', { n: stats.filtered }) : t('rp.cmp.tTotalSub')} />
            <StatTile icon={<span className="text-base">✓</span>} tone="var(--c-success)" label={t('rp.cmp.tSame')} value={String(stats.same)} sub={t('rp.cmp.tSameSub')} />
            <StatTile icon={<span className="text-base">?</span>} tone="var(--c-muted)" label={t('rp.cmp.tSuspect')} value={String(stats.suspect + stats.small)} sub={stats.small > 0 ? t('rp.cmp.tSuspectSplit', { a: stats.suspect, b: stats.small }) : t('rp.cmp.tSuspectSub')} />
            <StatTile icon={<span className="text-base">✕</span>} tone="var(--c-danger)" label={t('rp.cmp.tOneSide')} value={String(stats.oneSide)} sub={t('rp.cmp.tOneSideSub')} alert={stats.oneSide > 0} />
            <StatTile icon={<DIcon name="stack" size={17} />} tone="var(--c-warning)" label={t('rp.cmp.tStructure')} value={String(stats.structure)} sub={t('rp.cmp.tStructureSub', { c: ok.columns.length, i: ok.indexes.length })} alert={stats.structure > 0} />
            <StatTile
              icon={<DIcon name="clock" size={18} />}
              tone="var(--tone-violet)"
              label={t('rp.cmp.tTime')}
              value={scanMs === null ? '—' : scanMs < 60_000 ? `${(scanMs / 1000).toFixed(1)}s` : `${(scanMs / 60_000).toFixed(1)}m`}
              sub={scanAt ? new Date(scanAt).toLocaleTimeString() : undefined}
            />
          </div>

          <Card
            icon="table"
            title={t('rp.cmp.inventory')}
            right={
              <span className="flex items-center gap-2">
                {countable.length > 0 && (
                  <button type="button" className="um-chip inline-flex cursor-pointer items-center gap-1 px-2 py-0.5 text-[11px]" title={t('rp.cmp.pickDeltaTip', { max: MAX_PICK })} onClick={pickCountable}>
                    ☑ {t('rp.cmp.pickDelta', { n: countable.length })}
                  </button>
                )}
                <span className="text-subtle text-[11px]" title={t('repl.cmp.step2')}>
                  {t('repl.cmp.picked', { n: picked.size, max: MAX_PICK })}
                </span>
              </span>
            }
          >
            <p className="text-subtle mb-2.5 text-[11px] leading-relaxed">{t('repl.cmp.step2')}</p>
            {ok.hasFilters && <p className="text-subtle mb-2.5 text-[11px]">{t('repl.cmp.filterNote')}</p>}
            <TableDiffTable diffs={visible} schema={schema} picked={picked} onToggle={toggle} selected={selTable} onSelect={setSelTable} emptyText={t('repl.cmp.tablesOk')} />
            <p className="text-subtle mt-2 text-[10.5px] leading-relaxed">{t('repl.cmp.estimateNote')}</p>
          </Card>

          {rows && (
            <Card icon="hash" title={t('repl.cmp.exact')} right={<span className="um-count tabular-nums">{rows.length}</span>}>
              <ChecksumTable rows={rows} />
            </Card>
          )}

          <div className="grid items-start gap-4 @5xl:grid-cols-2">
            <Card
              icon="list"
              title={selTable ? t('rp.cmp.colTitleFor', { table: selTable }) : t('rp.cmp.colTitle')}
              right={
                <span className="flex items-center gap-2">
                  {selChip}
                  <span className="um-pill px-2 py-px text-[11px]" style={{ '--tone': cols.length ? 'var(--c-warning)' : 'var(--c-success)' } as CSSProperties}>
                    {t('rp.cmp.colCount', { n: cols.length })}
                  </span>
                </span>
              }
            >
              <SchemaDiffTable key={`c${selTable}`} kind="columns" diffs={cols} showTable={!selTable} />
            </Card>
            <Card
              icon="hash"
              title={selTable ? t('rp.cmp.idxTitleFor', { table: selTable }) : t('rp.cmp.idxTitle')}
              right={
                <span className="um-pill px-2 py-px text-[11px]" style={{ '--tone': idxs.length ? 'var(--c-warning)' : 'var(--c-success)' } as CSSProperties}>
                  {t('rp.cmp.idxCount', { n: idxs.length })}
                </span>
              }
            >
              <SchemaDiffTable key={`i${selTable}`} kind="indexes" diffs={idxs} showTable={!selTable} />
            </Card>
          </div>

          <Card icon="list" title={t('repl.cmp.vars')} right={<span className="um-count tabular-nums">{ok.variables.length}</span>}>
            <VarsTable variables={ok.variables} />
          </Card>
        </>
      )}
    </div>
  )
}
