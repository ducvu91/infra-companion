import { describe, expect, it } from 'vitest'
import type { ReplDiagnosisDto, ReplSampleDto, ReplSettingsDto, ReplSnapshotDto, ReplTableDiffDto } from '@infra/shared'
import {
  appendBinlogMark,
  binlogRates,
  columnDiffKinds,
  columnSignatureText,
  indexDiffKinds,
  latestBinlogRate,
  replClusterSummary,
  replDiffStats,
  tableShowStatus,
  worthCounting,
  replLagWarnSec,
  replicaBucket,
  replicaHeadline,
  replicaTone,
  schemaDiffTables,
  visibleTableDiffs
} from '@infra/shared'

function sample(over: { io?: 'yes' | 'no'; sql?: 'yes' | 'no'; lag?: number | null; healthy?: boolean; ok?: boolean; apply?: number | null; fetch?: number | null; ts?: number; masterError?: string; notReplica?: boolean } = {}): ReplSampleDto {
  const io = over.io ?? 'yes'
  const sql = over.sql ?? 'yes'
  return {
    pairId: 'p',
    replicaId: 'r',
    replicaLabel: 'db-02',
    ts: over.ts ?? 1000,
    ok: over.ok ?? true,
    mode: 'driver',
    master: { file: 'mysql-bin.000010', position: 500, doDb: '', ignoreDb: '' },
    replica: over.notReplica
      ? null
      : ({ ioRunning: io, sqlRunning: sql } as unknown as ReplSampleDto['replica']),
    masterVars: null,
    replicaVars: null,
    drift: {
      lagSec: over.lag ?? 0,
      effectiveLagSec: over.lag === undefined ? 0 : over.lag,
      fetchGapBytes: over.fetch === undefined ? 0 : over.fetch,
      applyGapBytes: over.apply === undefined ? 0 : over.apply,
      fetchFilesBehind: null,
      applyFilesBehind: null,
      healthy: over.healthy ?? (io === 'yes' && sql === 'yes')
    },
    masterError: over.masterError
  }
}

const diag = (severity: ReplDiagnosisDto['severity']): ReplDiagnosisDto => ({ id: severity, severity, title: '', why: '', checks: [], fixes: [] })
const snap = (s: ReplSampleDto, diagnoses: ReplDiagnosisDto[] = []): ReplSnapshotDto => ({ sample: s, diagnoses })

describe('replicaTone / replicaHeadline', () => {
  it('khớp nhau ở mọi trạng thái', () => {
    expect(replicaTone(sample())).toBe('ok')
    expect(replicaHeadline(sample())).toEqual({ kind: 'inSync', lagSec: 0 })
    expect(replicaTone(sample({ lag: 5 }))).toBe('ok')
    expect(replicaHeadline(sample({ lag: 5 }))).toEqual({ kind: 'behind', lagSec: 5 })
    expect(replicaTone(sample({ lag: 60 }))).toBe('lag')
    expect(replicaTone(sample({ lag: null }))).toBe('unknown')
    expect(replicaHeadline(sample({ lag: null })).kind).toBe('unknownLag')
    expect(replicaTone(sample({ sql: 'no' }))).toBe('broken')
    expect(replicaHeadline(sample({ sql: 'no' })).kind).toBe('broken')
    expect(replicaTone(sample({ ok: false }))).toBe('broken')
    expect(replicaHeadline(sample({ ok: false })).kind).toBe('unreadable')
    expect(replicaHeadline(sample({ notReplica: true })).kind).toBe('notReplica')
  })
})

describe('replicaBucket', () => {
  it('chẩn đoán mức cảnh báo đẩy replica đang bám sát vào nhóm Cảnh báo', () => {
    expect(replicaBucket(null)).toBe('none')
    expect(replicaBucket(snap(sample()))).toBe('ok')
    expect(replicaBucket(snap(sample(), [diag('warn')]))).toBe('warn')
    expect(replicaBucket(snap(sample(), [diag('info')]))).toBe('ok')
    expect(replicaBucket(snap(sample({ lag: 300 })))).toBe('warn')
    expect(replicaBucket(snap(sample({ io: 'no' })))).toBe('error')
    expect(replicaBucket(snap(sample(), [diag('critical')]))).toBe('error')
  })
})

describe('replClusterSummary', () => {
  it('cộng dồn số đo, giữ null khi không replica nào có số', () => {
    const s = replClusterSummary([
      snap(sample({ lag: 3, apply: 100, fetch: 10, ts: 2000 })),
      snap(sample({ lag: 90, apply: null, fetch: 5, ts: 3000 }), [diag('warn')]),
      snap(sample({ sql: 'no', lag: null, masterError: 'denied', ts: 2500 }), [diag('critical'), diag('warn')]),
      null
    ])
    expect(s).toMatchObject({
      total: 4,
      measured: 3,
      running: 2,
      ok: 1,
      warn: 1,
      error: 1,
      maxLagSec: 90,
      applyGapBytes: 100,
      fetchGapBytes: 15,
      critical: 1,
      warnings: 2,
      overall: 'broken',
      lastTs: 3000,
      masterError: 'denied'
    })
  })

  it('chưa đo gì thì là unmeasured, không phải ổn định', () => {
    const s = replClusterSummary([null, null])
    expect(s.overall).toBe('unmeasured')
    expect(s.maxLagSec).toBeNull()
    expect(s.applyGapBytes).toBeNull()
    expect(replClusterSummary([snap(sample())]).overall).toBe('ok')
    expect(replClusterSummary([snap(sample()), snap(sample({ lag: 100 }))]).overall).toBe('warn')
  })
})

describe('ngưỡng trễ theo cài đặt cảnh báo', () => {
  const settings = (lagSec: number | null, own?: number | null): ReplSettingsDto =>
    ({ defaults: { lagSec, applyGapBytes: null, threads: true, error: true, writable: true, probe: true }, perPair: own === undefined ? {} : { p: { lagSec: own } }, webhookUrl: '', osNotify: true }) as unknown as ReplSettingsDto

  it('override của cụm → mặc định chung → 60s; tắt (null) thì về 60s', () => {
    expect(replLagWarnSec(null, 'p')).toBe(60)
    expect(replLagWarnSec(settings(300), 'p')).toBe(300)
    expect(replLagWarnSec(settings(300, 30), 'p')).toBe(30)
    expect(replLagWarnSec(settings(300, 30), 'other')).toBe(300)
    expect(replLagWarnSec(settings(null), 'p')).toBe(60)
    expect(replLagWarnSec(settings(300, null), 'p')).toBe(60)
  })

  it('màu, nhóm lọc và tổng hợp đi theo cùng một ngưỡng', () => {
    const s = sample({ lag: 100 })
    expect(replicaTone(s)).toBe('lag')
    expect(replicaTone(s, 300)).toBe('ok')
    expect(replicaBucket(snap(s), 300)).toBe('ok')
    expect(replClusterSummary([snap(s)], 300).overall).toBe('ok')
    expect(replClusterSummary([snap(s)], 30).overall).toBe('warn')
  })
})

describe('tốc độ ghi binlog', () => {
  it('bỏ mốc cùng chu kỳ đo và giới hạn độ dài', () => {
    let marks = appendBinlogMark([], { ts: 1000, file: 'b.1', pos: 100 })
    marks = appendBinlogMark(marks, { ts: 1005, file: 'b.1', pos: 100 })
    expect(marks).toHaveLength(1)
    marks = appendBinlogMark(marks, null)
    expect(marks).toHaveLength(1)
    for (let i = 1; i <= 5; i++) marks = appendBinlogMark(marks, { ts: 1000 + i * 10_000, file: 'b.1', pos: 100 + i }, 3)
    expect(marks.map((m) => m.pos)).toEqual([103, 104, 105])
  })

  it('đổi file binlog hay vị trí lùi thì không bịa số', () => {
    const marks = [
      { ts: 0, file: 'b.1', pos: 1000 },
      { ts: 10_000, file: 'b.1', pos: 51_000 },
      { ts: 20_000, file: 'b.2', pos: 400 },
      { ts: 30_000, file: 'b.2', pos: 100 }
    ]
    expect(binlogRates(marks)).toEqual([
      { ts: 10_000, bps: 5000 },
      { ts: 20_000, bps: null },
      { ts: 30_000, bps: null }
    ])
    expect(latestBinlogRate(marks)).toBe(5000)
    expect(latestBinlogRate(marks.slice(0, 1))).toBeNull()
  })
})

const table = (name: string, status: ReplTableDiffDto['status'], filtered = false): ReplTableDiffDto => ({
  schema: 'shop',
  name,
  status,
  master: null,
  replica: null,
  rowDelta: null,
  filtered
})

describe('replDiffStats', () => {
  const result = {
    tables: [
      table('orders', 'same'),
      table('carts', 'same'),
      table('items', 'rows-suspect'),
      table('old_tmp', 'missing-on-replica'),
      table('only_slave', 'missing-on-master'),
      table('logs', 'engine-differs'),
      table('cache', 'missing-on-replica', true)
    ],
    columns: [{ table: 'shop.carts', item: 'qty', status: 'differs' as const, masterSignature: 'float | NO |  | ', replicaSignature: 'float | YES |  | ' }],
    indexes: []
  }

  it('bảng khớp số dòng mà lệch cột được tính là khác cấu trúc', () => {
    expect(replDiffStats(result)).toEqual({ tables: 7, same: 1, suspect: 1, small: 0, oneSide: 2, structure: 2, filtered: 1 })
  })

  it('lọc "chỉ khác biệt" giữ lại bảng khớp số dòng nhưng lệch cột', () => {
    const sch = schemaDiffTables(result)
    expect(sch.get('shop.carts')).toEqual({ columns: 1, indexes: 0 })
    expect(visibleTableDiffs(result.tables, sch, 'diff').map((t) => t.name)).toEqual(['carts', 'items', 'old_tmp', 'only_slave', 'logs', 'cache'])
    expect(visibleTableDiffs(result.tables, sch, 'all')).toHaveLength(7)
  })

  // Lỗi thật: số dòng ước lượng chênh −14 / 50 nghìn (dưới ngưỡng nhiễu) mà dòng vẫn ghi "Khớp"
  it('chênh số dòng ước lượng ít thì KHÔNG tính là khớp, vẫn hiện khi lọc khác biệt và đáng đếm', () => {
    const info = { engine: 'InnoDB', collation: 'utf8mb4_general_ci', rowsEstimate: 1 } as unknown as ReplTableDiffDto['master']
    const small: ReplTableDiffDto = { ...table('images', 'same'), master: info, replica: info, rowDelta: -14 }
    const zero: ReplTableDiffDto = { ...table('purpose', 'same'), master: info, replica: info, rowDelta: 0 }
    const smallFiltered: ReplTableDiffDto = { ...small, name: 'tmp', filtered: true }
    expect(tableShowStatus(small)).toBe('rows-small')
    expect(tableShowStatus(zero)).toBe('same')
    expect(tableShowStatus({ status: 'rows-suspect', rowDelta: 900 })).toBe('rows-suspect')
    const res = { tables: [small, zero, smallFiltered], columns: [], indexes: [] }
    expect(replDiffStats(res)).toMatchObject({ same: 1, small: 1, filtered: 1 })
    expect(visibleTableDiffs(res.tables, new Map(), 'diff').map((t) => t.name)).toEqual(['images', 'tmp'])
    expect(worthCounting(small)).toBe(true)
    expect(worthCounting(zero)).toBe(false)
    expect(worthCounting(smallFiltered)).toBe(false)
    // thiếu một bên thì không đếm được
    expect(worthCounting({ ...small, replica: null })).toBe(false)
  })
})

describe('columnDiffKinds / indexDiffKinds', () => {
  const col = (m: string | null, r: string | null, status: 'differs' | 'missing-on-replica' | 'missing-on-master' = 'differs') => ({ status, masterSignature: m, replicaSignature: r })

  it('nói đúng chỗ khác của cột', () => {
    expect(columnDiffKinds(col('char(60) | NO |  | ', 'char(8) | NO |  | '))).toEqual(['length'])
    expect(columnDiffKinds(col('varchar(8) | YES |  | ', 'varchar(8) | NO |  | '))).toEqual(['nullable'])
    expect(columnDiffKinds(col('int(11) | NO |  | ', 'int(11) | NO |  | auto_increment'))).toEqual(['extra'])
    expect(columnDiffKinds(col('decimal(15,4) | NO |  | ', 'decimal(15,4) | NO | 0.0000 | '))).toEqual(['default'])
    expect(columnDiffKinds(col('float | NO |  | ', 'float | YES |  | '))).toEqual(['nullable'])
    expect(columnDiffKinds(col('int(11) | NO |  | ', 'bigint(20) | YES |  | '))).toEqual(['type', 'nullable'])
    expect(columnDiffKinds(col('int(11) unsigned | NO |  | ', 'int(10) unsigned | NO |  | '))).toEqual(['length'])
    expect(columnDiffKinds(col('weird', 'other'))).toEqual(['type'])
    expect(columnDiffKinds(col('int | NO |  | ', null, 'missing-on-replica'))).toEqual(['missingReplica'])
    expect(columnDiffKinds(col(null, 'int | NO |  | ', 'missing-on-master'))).toEqual(['missingMaster'])
  })

  it('nói đúng chỗ khác của index', () => {
    expect(indexDiffKinds(col('INDEX(a)', 'UNIQUE(a)'))).toEqual(['unique'])
    expect(indexDiffKinds(col('INDEX(a, b)', 'INDEX(a)'))).toEqual(['columns'])
    expect(indexDiffKinds(col('UNIQUE(a)', 'INDEX(b)'))).toEqual(['unique', 'columns'])
    expect(indexDiffKinds(col('UNIQUE(id)', null, 'missing-on-replica'))).toEqual(['missingReplica'])
  })
})

describe('columnSignatureText', () => {
  it('viết chữ ký cột theo kiểu DDL', () => {
    expect(columnSignatureText('int(11) | NO |  | auto_increment')).toBe('int(11) NOT NULL AUTO_INCREMENT')
    expect(columnSignatureText('decimal(15,4) | YES | 0.0000 | ')).toBe('decimal(15,4) NULL DEFAULT 0.0000')
    expect(columnSignatureText('lạ')).toBe('lạ')
    expect(columnSignatureText(null)).toBeNull()
  })
})
