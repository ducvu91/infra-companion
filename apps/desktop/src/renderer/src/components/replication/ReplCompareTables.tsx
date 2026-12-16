import { useState, type CSSProperties, type ReactNode } from 'react'
import {
  columnDiffKinds,
  columnSignatureText,
  indexDiffKinds,
  tableShowStatus,
  type ReplChecksumRowDto,
  type ReplColumnDiffKind,
  type ReplIndexDiffKind,
  type ReplSchemaDiffDto,
  type ReplTableDiffDto,
  type ReplTableShowStatus,
  type ReplVarDiffDto
} from '@infra/shared'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { DIcon } from '../docker/DockerArt'

/**
 * Phần HIỂN THỊ kết quả so lệch master ↔ slave, dùng chung cho tab "So lệch dữ liệu" (có tick chọn
 * bảng để đếm/checksum) và tab "Lịch sử" (chỉ đọc). Hai nơi phải trông GIỐNG HỆT nhau: đọc lại lịch
 * sử mà bố cục khác lúc quét thì người xem phải học lại cách đọc đúng lúc đang so hai lần chạy.
 */

const STATUS: Record<ReplTableShowStatus, { key: I18nKey; tone: string; mark: string; tip?: I18nKey }> = {
  'missing-on-replica': { key: 'repl.cmp.st.missingReplica', tone: 'var(--c-danger)', mark: '✕' },
  'missing-on-master': { key: 'repl.cmp.st.missingMaster', tone: 'var(--c-warning)', mark: '!' },
  'engine-differs': { key: 'repl.cmp.st.engine', tone: 'var(--c-warning)', mark: '!' },
  'collation-differs': { key: 'repl.cmp.st.collation', tone: 'var(--c-warning)', mark: '!' },
  /**
   * Xám chứ KHÔNG vàng: đây là **gợi ý đi đếm**, không phải kết luận. Nguồn là `TABLE_ROWS` ước
   * lượng, InnoDB cho con số lệch 40–50% giữa hai máy cùng dữ liệu. Tô cảnh báo ở đây là nói một
   * điều tool không biết — user tin, đếm tay thấy đủ, rồi mất niềm tin vào cả cảnh báo thật.
   */
  'rows-suspect': { key: 'repl.cmp.st.rows', tone: 'var(--c-muted)', mark: '?', tip: 'rp.cmp.st.rowsTip' },
  /** Chênh dưới ngưỡng nhiễu: core gọi là `same`, nhưng nói "Khớp" cạnh con số chênh là sai. Xám như trên. */
  'rows-small': { key: 'rp.cmp.st.small', tone: 'var(--c-muted)', mark: '≈', tip: 'rp.cmp.st.smallTip' },
  same: { key: 'repl.cmp.st.same', tone: 'var(--c-success)', mark: '✓', tip: 'rp.cmp.st.sameTip' }
}

export function StatusMark({ tone, mark, title, children }: { tone: string; mark: string; title?: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={title} style={{ color: `color-mix(in srgb, ${tone} 75%, var(--c-content))` }}>
      <span className="rp-check flex size-4 shrink-0 items-center justify-center rounded-full text-[9px]" style={{ '--tone': tone } as CSSProperties}>
        {mark}
      </span>
      {children}
    </span>
  )
}

const fmtNum = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : n.toLocaleString())

/**
 * Bảng kiểm kê. `onToggle` vắng = CHỈ ĐỌC (lịch sử) → không có cột tick. `schema` = số cột / index
 * lệch của từng bảng (khoá `schema.table`), để dòng khớp số dòng mà lệch cấu trúc vẫn được đánh dấu.
 */
export function TableDiffTable({
  diffs,
  schema,
  picked,
  onToggle,
  selected,
  onSelect,
  emptyText
}: {
  diffs: ReplTableDiffDto[]
  schema?: ReadonlyMap<string, { columns: number; indexes: number }>
  picked?: Set<string>
  onToggle?: (key: string) => void
  selected?: string | null
  onSelect?: (key: string | null) => void
  emptyText: string
}) {
  const t = useT()
  const selectable = onToggle !== undefined
  return (
    <div className="rp-table max-h-[46vh] overflow-auto rounded-md">
      <table className="w-full text-xs">
        <thead className="sticky top-0 z-[1] text-left">
          <tr>
            {selectable && <th className="w-8 px-2.5 py-2" />}
            <th className="px-2.5 py-2 font-medium">{t('repl.cmp.table')}</th>
            <th className="w-44 px-2.5 py-2 font-medium">{t('repl.cmp.status')}</th>
            <th className="w-32 px-2.5 py-2 text-right font-medium">{t('repl.cmp.rowsMaster')}</th>
            <th className="w-32 px-2.5 py-2 text-right font-medium">{t('repl.cmp.rowsReplica')}</th>
            <th className="w-28 px-2.5 py-2 text-right font-medium">{t('rp.cmp.delta')}</th>
            {onSelect && <th className="w-16 px-2.5 py-2 text-center font-medium">{t('rp.cmp.detail')}</th>}
          </tr>
        </thead>
        <tbody>
          {diffs.map((d) => {
            const key = `${d.schema}.${d.name}`
            const st = STATUS[tableShowStatus(d)]
            const sch = schema?.get(key)
            return (
              <tr key={key} className={`rp-tr ${d.filtered ? 'opacity-50' : ''}`} aria-selected={selected === key} onClick={onSelect ? () => onSelect(selected === key ? null : key) : undefined} style={onSelect ? { cursor: 'pointer' } : undefined}>
                {selectable && (
                  <td className="px-2.5 py-1.5" onClick={(e) => e.stopPropagation()}>
                    {/* Chỉ bảng có ở CẢ HAI bên mới đếm/checksum được */}
                    <input type="checkbox" className="accent-accent" checked={picked?.has(key) ?? false} disabled={!d.master || !d.replica} onChange={() => onToggle(key)} />
                  </td>
                )}
                <td className="text-content px-2.5 py-1.5">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="text-subtle shrink-0">
                      <DIcon name="table" size={13} />
                    </span>
                    <span className="font-mono break-all">{key}</span>
                    {d.filtered && <span className="text-subtle shrink-0 text-[10px]">({t('repl.cmp.filtered')})</span>}
                  </span>
                </td>
                <td className="px-2.5 py-1.5">
                  <div className="grid gap-0.5">
                    <StatusMark tone={st.tone} mark={st.mark} title={st.tip ? t(st.tip, { n: Math.abs(d.rowDelta ?? 0).toLocaleString() }) : undefined}>
                      {t(st.key)}
                    </StatusMark>
                    {sch && (
                      <StatusMark tone="var(--c-warning)" mark="!">
                        {t('rp.cmp.structure', { c: sch.columns, i: sch.indexes })}
                      </StatusMark>
                    )}
                  </div>
                </td>
                <td className="text-muted px-2.5 py-1.5 text-right font-mono">{fmtNum(d.master?.rowsEstimate)}</td>
                <td className="text-muted px-2.5 py-1.5 text-right font-mono">{fmtNum(d.replica?.rowsEstimate)}</td>
                <td className={`px-2.5 py-1.5 text-right font-mono ${d.rowDelta ? 'text-content' : 'text-subtle'}`}>
                  {d.rowDelta === null ? '—' : d.rowDelta > 0 ? `+${d.rowDelta.toLocaleString()}` : d.rowDelta.toLocaleString()}
                </td>
                {onSelect && (
                  <td className="px-2.5 py-1 text-center">
                    {sch ? (
                      <button
                        type="button"
                        className="um-icon-btn inline-flex size-7 cursor-pointer items-center justify-center"
                        aria-pressed={selected === key}
                        title={t('rp.cmp.detailTip')}
                        onClick={(e) => {
                          e.stopPropagation()
                          onSelect(selected === key ? null : key)
                        }}
                      >
                        <DIcon name="list" size={13} />
                      </button>
                    ) : (
                      <span className="text-subtle">—</span>
                    )}
                  </td>
                )}
              </tr>
            )
          })}
          {diffs.length === 0 && (
            <tr>
              <td colSpan={(selectable ? 1 : 0) + (onSelect ? 1 : 0) + 5} className="text-subtle px-2.5 py-8 text-center">
                {emptyText}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Một dòng đếm/checksum có lệch không. Cùng quy ước với `isChecksumMismatch` ở core: `null` là
 * KHÔNG ĐỌC ĐƯỢC chứ không phải "khác" — coi null là lệch sẽ báo động giả hàng loạt.
 * (Renderer không được import @infra/core nên chép lại đúng 3 dòng này.)
 */
export function isChecksumMismatch(r: ReplChecksumRowDto): boolean {
  return (
    (r.masterCount !== null && r.replicaCount !== null && r.masterCount !== r.replicaCount) ||
    (r.masterChecksum !== null && r.replicaChecksum !== null && r.masterChecksum !== r.replicaChecksum)
  )
}

export function ChecksumTable({ rows }: { rows: ReplChecksumRowDto[] }) {
  const t = useT()
  return (
    <div className="rp-table max-h-[40vh] overflow-auto rounded-md">
      <table className="w-full text-xs">
        <thead className="sticky top-0 z-[1] text-left">
          <tr>
            <th className="px-2.5 py-2 font-medium">{t('repl.cmp.table')}</th>
            <th className="w-40 px-2.5 py-2 text-right font-medium">{t('rp.cmp.master')}</th>
            <th className="w-40 px-2.5 py-2 text-right font-medium">{t('rp.cmp.slave')}</th>
            <th className="w-40 px-2.5 py-2 font-medium">{t('repl.cmp.status')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const bad = isChecksumMismatch(r)
            return (
              <tr key={`${r.schema}.${r.name}`} className="rp-tr">
                <td className="text-content px-2.5 py-1.5 font-mono break-all">
                  {r.schema}.{r.name}
                </td>
                <td className="text-muted px-2.5 py-1.5 text-right font-mono">{r.masterCount?.toLocaleString() ?? r.masterChecksum ?? '—'}</td>
                <td className="text-muted px-2.5 py-1.5 text-right font-mono">{r.replicaCount?.toLocaleString() ?? r.replicaChecksum ?? '—'}</td>
                <td className="px-2.5 py-1.5">
                  {r.error ? (
                    <span className="text-subtle text-[11px]">{r.error}</span>
                  ) : (
                    <StatusMark tone={bad ? 'var(--c-danger)' : 'var(--c-success)'} mark={bad ? '✕' : '✓'}>
                      {bad ? t('repl.cmp.mismatch') : t('repl.cmp.match')}
                    </StatusMark>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const COL_KIND: Record<ReplColumnDiffKind, { key: I18nKey; tone: string }> = {
  missingReplica: { key: 'rp.ck.missingReplica', tone: 'var(--c-danger)' },
  missingMaster: { key: 'rp.ck.missingMaster', tone: 'var(--c-warning)' },
  type: { key: 'rp.ck.type', tone: 'var(--c-danger)' },
  length: { key: 'rp.ck.length', tone: 'var(--c-danger)' },
  nullable: { key: 'rp.ck.nullable', tone: 'var(--c-warning)' },
  default: { key: 'rp.ck.default', tone: 'var(--tone-blue)' },
  extra: { key: 'rp.ck.extra', tone: 'var(--tone-blue)' }
}
const IDX_KIND: Record<ReplIndexDiffKind, { key: I18nKey; tone: string }> = {
  missingReplica: { key: 'rp.ck.missingReplica', tone: 'var(--c-danger)' },
  missingMaster: { key: 'rp.ck.missingMaster', tone: 'var(--c-warning)' },
  unique: { key: 'rp.ik.unique', tone: 'var(--c-warning)' },
  columns: { key: 'rp.ik.columns', tone: 'var(--c-warning)' }
}

const PREVIEW = 6

/** Lệch cột hoặc index — mỗi dòng: tên, định nghĩa ở master, ở slave, và CHỖ khác. */
export function SchemaDiffTable({ kind, diffs, showTable }: { kind: 'columns' | 'indexes'; diffs: ReplSchemaDiffDto[]; showTable: boolean }) {
  const t = useT()
  const [all, setAll] = useState(false)
  const shown = all ? diffs : diffs.slice(0, PREVIEW)
  if (diffs.length === 0) return <p className="text-subtle px-2 py-6 text-center text-xs">{kind === 'columns' ? t('rp.cmp.noColDiff') : t('rp.cmp.noIdxDiff')}</p>
  const sig = (s: string | null): string => (s === null ? t('repl.cmp.absent') : kind === 'columns' ? (columnSignatureText(s) ?? s) : s)
  return (
    <>
      <div className="rp-table overflow-auto rounded-md">
        <table className="w-full table-fixed text-xs">
          <thead className="text-left">
            <tr>
              <th className="w-[30%] px-2.5 py-2 font-medium">{kind === 'columns' ? t('rp.cmp.column') : t('rp.cmp.index')}</th>
              <th className="px-2.5 py-2 font-medium">{t('rp.cmp.master')}</th>
              <th className="px-2.5 py-2 font-medium">{t('rp.cmp.slave')}</th>
              <th className="w-36 px-2.5 py-2 font-medium">{t('rp.cmp.diff')}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((d) => {
              const kinds = kind === 'columns' ? columnDiffKinds(d).map((k) => COL_KIND[k]) : indexDiffKinds(d).map((k) => IDX_KIND[k])
              return (
                <tr key={`${d.table}::${d.item}`} className="rp-tr align-top">
                  <td className="text-content px-2.5 py-1.5 font-mono">
                    {showTable && (
                      <span className="text-subtle block truncate text-[10.5px]" title={d.table}>
                        {d.table}
                      </span>
                    )}
                    <span className="block font-semibold [overflow-wrap:anywhere]">{d.item}</span>
                  </td>
                  <td className={`px-2.5 py-1.5 font-mono text-[11px] break-all ${d.masterSignature === null ? 'text-subtle italic' : 'text-muted'}`}>{sig(d.masterSignature)}</td>
                  <td className={`px-2.5 py-1.5 font-mono text-[11px] break-all ${d.replicaSignature === null ? 'text-subtle italic' : 'text-muted'}`}>{sig(d.replicaSignature)}</td>
                  <td className="px-2.5 py-1.5">
                    <div className="flex flex-wrap gap-1">
                      {kinds.map((k) => (
                        <span key={k.key} className="um-pill px-1.5 py-px text-[10.5px] whitespace-nowrap" style={{ '--tone': k.tone } as CSSProperties}>
                          {t(k.key)}
                        </span>
                      ))}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {diffs.length > PREVIEW && (
        <div className="mt-2 flex items-center">
          <span className="text-subtle text-[11px]">{t('rp.cmp.shown', { n: shown.length, total: diffs.length })}</span>
          <button type="button" className="text-accent-fg ml-auto cursor-pointer text-[11px] hover:underline" onClick={() => setAll((v) => !v)}>
            {all ? t('rp.cmp.less') : t('rp.cmp.all')} {all ? '↑' : '→'}
          </button>
        </div>
      )}
    </>
  )
}

export function VarsTable({ variables }: { variables: ReplVarDiffDto[] }) {
  const t = useT()
  if (variables.length === 0) return <p className="text-subtle px-2 py-5 text-center text-xs">{t('repl.cmp.varsOk')}</p>
  return (
    <div className="rp-table overflow-auto rounded-md">
      <table className="w-full text-xs">
        <thead className="text-left">
          <tr>
            <th className="w-56 px-2.5 py-2 font-medium">{t('rp.cmp.var')}</th>
            <th className="w-32 px-2.5 py-2 font-medium">{t('rp.cmp.master')}</th>
            <th className="w-32 px-2.5 py-2 font-medium">{t('rp.cmp.slave')}</th>
            <th className="px-2.5 py-2 font-medium">{t('rp.cmp.note')}</th>
          </tr>
        </thead>
        <tbody>
          {variables.map((v) => (
            <tr key={v.name} className={`rp-tr ${v.expected ? 'opacity-60' : ''}`}>
              <td className="text-content px-2.5 py-1.5 font-mono">{v.name}</td>
              <td className="text-muted px-2.5 py-1.5 font-mono">{v.master}</td>
              <td className="text-muted px-2.5 py-1.5 font-mono">{v.replica}</td>
              <td className="text-subtle px-2.5 py-1.5 text-[11px]">{v.expected ? `${t('repl.cmp.expected')} — ${v.note}` : v.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
