import type { ReplCompareResultDto, ReplSampleDto, ReplSchemaDiffDto, ReplSettingsDto, ReplSnapshotDto, ReplTableDiffDto } from './types'

/**
 * Phần TÍNH TOÁN của màn Replication (renderer chỉ vẽ). Mọi con số trên trang — ô tổng hợp, màu
 * sơ đồ, nhóm lọc, tốc độ ghi binlog, thống kê so lệch — đi qua đây để một chỗ nói một điều.
 */

/** Ngưỡng "đang trễ" mặc định — dùng khi chưa đọc được cài đặt, hoặc cảnh báo trễ đang tắt. */
export const REPL_LAG_WARN_SEC = 60

/**
 * Ngưỡng trễ hiệu lực của một cụm: override riêng của cụm → mặc định chung → 60s. Trang vẽ màu cam,
 * đường ngưỡng và câu "cảnh báo ở Ns" theo đúng con số mà cảnh báo nền dùng, để trang không nói
 * "đang trễ" ở 60s trong khi user đã đặt ngưỡng 300s (hoặc ngược lại).
 */
export function replLagWarnSec(settings: ReplSettingsDto | null, pairId: string | null): number {
  if (!settings) return REPL_LAG_WARN_SEC
  const own = pairId ? settings.perPair[pairId]?.lagSec : undefined
  const v = own !== undefined ? own : settings.defaults.lagSec
  return v !== null && v > 0 ? v : REPL_LAG_WARN_SEC
}

export type ReplTone = 'ok' | 'lag' | 'broken' | 'unknown'

/** Màu của một replica. Thứ tự kiểm giống `replicaHeadline` để sơ đồ và dòng chi tiết khớp nhau. */
export function replicaTone(sample: ReplSampleDto, lagWarnSec: number = REPL_LAG_WARN_SEC): ReplTone {
  if (!sample.ok || !sample.replica || !sample.drift?.healthy) return 'broken'
  const lag = sample.drift.effectiveLagSec
  if (lag === null) return 'unknown'
  return lag >= lagWarnSec ? 'lag' : 'ok'
}

export type ReplHeadlineKind = 'unreadable' | 'notReplica' | 'broken' | 'unknownLag' | 'inSync' | 'behind'

export function replicaHeadline(sample: ReplSampleDto): { kind: ReplHeadlineKind; lagSec: number | null } {
  if (!sample.ok) return { kind: 'unreadable', lagSec: null }
  if (!sample.replica) return { kind: 'notReplica', lagSec: null }
  if (!sample.drift?.healthy) return { kind: 'broken', lagSec: null }
  const lag = sample.drift.effectiveLagSec
  if (lag === null) return { kind: 'unknownLag', lagSec: null }
  return lag === 0 ? { kind: 'inSync', lagSec: 0 } : { kind: 'behind', lagSec: lag }
}

/**
 * Nhóm lọc của danh sách replica. `warn` gồm cả replica chạy bình thường nhưng có chẩn đoán mức
 * cảnh báo (vd slave cho phép ghi) — chỉ nhìn độ trễ thì những ca đó lọt khỏi bộ lọc "Cảnh báo".
 */
export type ReplBucket = 'ok' | 'warn' | 'error' | 'none'

export function replicaBucket(snapshot: ReplSnapshotDto | null, lagWarnSec: number = REPL_LAG_WARN_SEC): ReplBucket {
  if (!snapshot) return 'none'
  const tone = replicaTone(snapshot.sample, lagWarnSec)
  if (tone === 'broken' || snapshot.diagnoses.some((d) => d.severity === 'critical')) return 'error'
  if (tone !== 'ok' || snapshot.diagnoses.some((d) => d.severity === 'warn')) return 'warn'
  return 'ok'
}

export type ReplOverall = 'unmeasured' | 'ok' | 'warn' | 'broken'

export interface ReplClusterSummary {
  total: number
  measured: number
  /** Cả IO lẫn SQL thread đều đang chạy. */
  running: number
  ok: number
  warn: number
  error: number
  /** Trễ lớn nhất trong các replica đo được độ trễ; null = không replica nào có số. */
  maxLagSec: number | null
  /** Tổng phần đã tải về mà chưa apply; null = không replica nào có số (khác file binlog…). */
  applyGapBytes: number | null
  fetchGapBytes: number | null
  /** Số chẩn đoán theo mức, cộng dồn mọi replica. */
  critical: number
  warnings: number
  overall: ReplOverall
  /** Lần đo mới nhất trong cụm. */
  lastTs: number | null
  masterError: string | null
}

export function replClusterSummary(items: ReadonlyArray<ReplSnapshotDto | null>, lagWarnSec: number = REPL_LAG_WARN_SEC): ReplClusterSummary {
  const out: ReplClusterSummary = {
    total: items.length,
    measured: 0,
    running: 0,
    ok: 0,
    warn: 0,
    error: 0,
    maxLagSec: null,
    applyGapBytes: null,
    fetchGapBytes: null,
    critical: 0,
    warnings: 0,
    overall: 'unmeasured',
    lastTs: null,
    masterError: null
  }
  for (const snap of items) {
    if (!snap) continue
    const { sample } = snap
    out.measured += 1
    if (sample.replica?.ioRunning === 'yes' && sample.replica.sqlRunning === 'yes') out.running += 1
    const bucket = replicaBucket(snap, lagWarnSec)
    if (bucket === 'ok') out.ok += 1
    else if (bucket === 'warn') out.warn += 1
    else if (bucket === 'error') out.error += 1
    const lag = sample.drift?.effectiveLagSec ?? null
    if (lag !== null) out.maxLagSec = Math.max(out.maxLagSec ?? 0, lag)
    const apply = sample.drift?.applyGapBytes ?? null
    if (apply !== null) out.applyGapBytes = (out.applyGapBytes ?? 0) + apply
    const fetch = sample.drift?.fetchGapBytes ?? null
    if (fetch !== null) out.fetchGapBytes = (out.fetchGapBytes ?? 0) + fetch
    for (const d of snap.diagnoses) {
      if (d.severity === 'critical') out.critical += 1
      else if (d.severity === 'warn') out.warnings += 1
    }
    out.lastTs = Math.max(out.lastTs ?? 0, sample.ts)
    if (sample.masterError && !out.masterError) out.masterError = sample.masterError
  }
  if (out.measured > 0) out.overall = out.error > 0 ? 'broken' : out.warn > 0 ? 'warn' : 'ok'
  return out
}

// ---------------------------------------------------------------------------
// Tốc độ ghi binlog của master
// ---------------------------------------------------------------------------

/** Vị trí binlog của master tại một lần đo. */
export interface BinlogMark {
  ts: number
  file: string
  pos: number
}

/**
 * Hai mốc gần nhau hơn mức này là CÙNG một chu kỳ đo: master đọc một lần cho cả cụm rồi phát N
 * sample, mỗi sample một `ts` lệch nhau vài mili giây. Tính tốc độ giữa chúng ra 0 B/s hoặc số khổng lồ.
 */
export const BINLOG_MARK_MIN_GAP_MS = 2000

export function appendBinlogMark(marks: readonly BinlogMark[], mark: BinlogMark | null, max = 120): BinlogMark[] {
  if (!mark) return marks as BinlogMark[]
  const last = marks[marks.length - 1]
  if (last && mark.ts - last.ts < BINLOG_MARK_MIN_GAP_MS) return marks as BinlogMark[]
  return [...marks, mark].slice(-max)
}

/**
 * Tốc độ master ghi binlog (byte/giây) giữa từng cặp mốc liên tiếp.
 *
 * Qua lúc **đổi file binlog** thì `null`: phần cuối của file cũ dài bao nhiêu thì không biết, đoán
 * là bịa số. Vị trí lùi lại (master khởi động lại, RESET MASTER) cũng `null` chứ không ra số âm.
 */
export function binlogRates(marks: readonly BinlogMark[]): { ts: number; bps: number | null }[] {
  const out: { ts: number; bps: number | null }[] = []
  for (let i = 1; i < marks.length; i++) {
    const a = marks[i - 1]!
    const b = marks[i]!
    const dt = (b.ts - a.ts) / 1000
    const ok = a.file === b.file && b.pos >= a.pos && dt > 0
    out.push({ ts: b.ts, bps: ok ? (b.pos - a.pos) / dt : null })
  }
  return out
}

/** Tốc độ của khoảng mới nhất đo được (bỏ qua khoảng đổi file). */
export function latestBinlogRate(marks: readonly BinlogMark[]): number | null {
  const rates = binlogRates(marks)
  for (let i = rates.length - 1; i >= 0; i--) if (rates[i]!.bps !== null) return rates[i]!.bps
  return null
}

// ---------------------------------------------------------------------------
// So lệch dữ liệu
// ---------------------------------------------------------------------------

/**
 * Trạng thái HIỂN THỊ của một bảng. Core trả `same` cho cả bảng có số dòng ước lượng chênh ít
 * (dưới ngưỡng nhiễu 30% / 100 dòng) — đúng về mặt "chưa đủ để nghi", nhưng gọi nó là "Khớp"
 * ngay cạnh con số chênh −14 là nói sai với người đọc. Tách riêng thành `rows-small`: không báo
 * động (vẫn xám), nhưng cũng không nhận là khớp.
 */
export type ReplTableShowStatus = ReplTableDiffDto['status'] | 'rows-small'

export function tableShowStatus(t: Pick<ReplTableDiffDto, 'status' | 'rowDelta'>): ReplTableShowStatus {
  return t.status === 'same' && t.rowDelta !== null && t.rowDelta !== 0 ? 'rows-small' : t.status
}

/** Bảng đáng chạy "Đếm chính xác": có ở cả hai bên, trong phạm vi replication, số dòng ước lượng chênh. */
export function worthCounting(t: ReplTableDiffDto): boolean {
  if (t.filtered || !t.master || !t.replica) return false
  const st = tableShowStatus(t)
  return st === 'rows-suspect' || st === 'rows-small'
}

export interface ReplDiffStats {
  tables: number
  /** Khớp: cấu trúc giống VÀ số dòng ước lượng bằng nhau (không tính bảng ngoài phạm vi replication). */
  same: number
  /** Số dòng ƯỚC LƯỢNG chênh nhiều — gợi ý đi đếm, chưa phải kết luận. */
  suspect: number
  /** Số dòng ước lượng chênh ít (dưới ngưỡng nhiễu) — chưa kết luận được, không phải khớp. */
  small: number
  /** Chỉ có ở một bên. */
  oneSide: number
  /** Khác engine / collation, hoặc có cột / index khác. */
  structure: number
  /** Nằm ngoài phạm vi replication — chênh ở đây là cố ý. */
  filtered: number
}

const tableKey = (schema: string, name: string): string => `${schema}.${name}`

export function replDiffStats(result: Pick<ReplCompareResultDto, 'tables' | 'columns' | 'indexes'>): ReplDiffStats {
  const out: ReplDiffStats = { tables: result.tables.length, same: 0, suspect: 0, small: 0, oneSide: 0, structure: 0, filtered: 0 }
  const schemaTables = new Set([...result.columns, ...result.indexes].map((d) => d.table))
  for (const t of result.tables) {
    if (t.filtered) {
      out.filtered += 1
      continue
    }
    if (t.status === 'missing-on-master' || t.status === 'missing-on-replica') out.oneSide += 1
    else if (t.status === 'engine-differs' || t.status === 'collation-differs' || schemaTables.has(tableKey(t.schema, t.name))) out.structure += 1
    else if (t.status === 'rows-suspect') out.suspect += 1
    else if (tableShowStatus(t) === 'rows-small') out.small += 1
    else out.same += 1
  }
  return out
}

/** Bảng có lệch cột / index — để danh sách bảng đánh dấu được "khác cấu trúc" ngay trên dòng đó. */
export function schemaDiffTables(result: Pick<ReplCompareResultDto, 'columns' | 'indexes'>): Map<string, { columns: number; indexes: number }> {
  const out = new Map<string, { columns: number; indexes: number }>()
  for (const d of result.columns) {
    const cur = out.get(d.table) ?? { columns: 0, indexes: 0 }
    cur.columns += 1
    out.set(d.table, cur)
  }
  for (const d of result.indexes) {
    const cur = out.get(d.table) ?? { columns: 0, indexes: 0 }
    cur.indexes += 1
    out.set(d.table, cur)
  }
  return out
}

export type ReplDiffFilter = 'all' | 'diff'

/** Bảng hiện trong danh sách. `diff` = mọi bảng có gì đó khác, kể cả khác cấu trúc mà số dòng khớp. */
export function visibleTableDiffs(
  tables: readonly ReplTableDiffDto[],
  schemaTables: ReadonlyMap<string, unknown>,
  filter: ReplDiffFilter
): ReplTableDiffDto[] {
  if (filter === 'all') return [...tables]
  return tables.filter((t) => tableShowStatus(t) !== 'same' || schemaTables.has(tableKey(t.schema, t.name)))
}

export type ReplColumnDiffKind = 'missingReplica' | 'missingMaster' | 'type' | 'length' | 'nullable' | 'default' | 'extra'

/** Tên kiểu bỏ phần trong ngoặc: `varchar(60)` → `varchar`, `int(11) unsigned` → `int unsigned`. */
const baseType = (type: string): string => type.replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * Cột khác ở chỗ nào. Chữ ký do core dựng: `COLUMN_TYPE | IS_NULLABLE | COLUMN_DEFAULT | EXTRA`.
 * Trả mọi chỗ khác (một cột có thể vừa khác độ dài vừa khác nullable); không nhận ra hình thì
 * trả `type` — vẫn đúng là "định nghĩa khác", chỉ không nói được cụ thể hơn.
 */
export function columnDiffKinds(d: Pick<ReplSchemaDiffDto, 'status' | 'masterSignature' | 'replicaSignature'>): ReplColumnDiffKind[] {
  if (d.status === 'missing-on-replica') return ['missingReplica']
  if (d.status === 'missing-on-master') return ['missingMaster']
  const m = (d.masterSignature ?? '').split(' | ')
  const r = (d.replicaSignature ?? '').split(' | ')
  if (m.length !== 4 || r.length !== 4) return ['type']
  const out: ReplColumnDiffKind[] = []
  if (m[0] !== r[0]) out.push(baseType(m[0]!) === baseType(r[0]!) ? 'length' : 'type')
  if (m[1] !== r[1]) out.push('nullable')
  if (m[2] !== r[2]) out.push('default')
  if (m[3] !== r[3]) out.push('extra')
  return out.length ? out : ['type']
}

export type ReplIndexDiffKind = 'missingReplica' | 'missingMaster' | 'unique' | 'columns'

/** Index khác ở chỗ nào. Chữ ký do core dựng: `UNIQUE(a, b)` / `INDEX(a, b)`. */
export function indexDiffKinds(d: Pick<ReplSchemaDiffDto, 'status' | 'masterSignature' | 'replicaSignature'>): ReplIndexDiffKind[] {
  if (d.status === 'missing-on-replica') return ['missingReplica']
  if (d.status === 'missing-on-master') return ['missingMaster']
  const parse = (s: string | null): { unique: boolean; cols: string } | null => {
    const m = /^(UNIQUE|INDEX)\((.*)\)$/.exec(s ?? '')
    return m ? { unique: m[1] === 'UNIQUE', cols: m[2]! } : null
  }
  const a = parse(d.masterSignature)
  const b = parse(d.replicaSignature)
  if (!a || !b) return ['columns']
  const out: ReplIndexDiffKind[] = []
  if (a.unique !== b.unique) out.push('unique')
  if (a.cols !== b.cols) out.push('columns')
  return out.length ? out : ['columns']
}

/**
 * Chữ ký cột của core (`int(11) | NO | 0 | auto_increment`) viết lại theo kiểu DDL cho dễ đọc:
 * `int(11) NOT NULL DEFAULT 0 AUTO_INCREMENT`. Không nhận ra hình thì trả nguyên văn.
 */
export function columnSignatureText(sig: string | null): string | null {
  if (sig === null) return null
  const p = sig.split(' | ')
  if (p.length !== 4) return sig
  const [type, nullable, def, extra] = p as [string, string, string, string]
  return [type, nullable === 'YES' ? 'NULL' : 'NOT NULL', def !== '' ? `DEFAULT ${def}` : '', extra.toUpperCase()].filter(Boolean).join(' ')
}
