import { existsSync, readFileSync } from 'node:fs'
import { afterAll, describe, expect, test } from 'vitest'
import {
  LOG_HISTORY_PER_HOST,
  LOG_REPORT_SCHEMA,
  logHistorySummary,
  parseLogHistorySummary,
  parseAccessOutput,
  parseStoredLogReport,
  shouldStoreLogReport,
  type AccessReport,
  type LogReportDto
} from '@infra/shared'
import type { VaultService as VaultServiceType } from '../vault/VaultService'
import { vaultTemplate } from '../vault/testVaultTemplate'

/**
 * Lịch sử Phân tích log: hàm thuần ở `@infra/shared/logHistory` + vault v23 (bảng `log_reports`,
 * nội dung mã hoá). IP/đường dẫn trong fixture đều là dải tài liệu / tên mẫu.
 */

const SECRET_PATH = '/account/reset?token=sample-token-value'

/** Báo cáo đầy đủ trường — dựng bằng chính bộ đọc output của awk. */
function access(total: number, c5: number): AccessReport {
  const out = [
    'H\t20261216120000\t20261215120000\t20261214120000\t10',
    'SF\t0\t/var/log/httpd/access_log\t1\t0',
    'F\t/var/log/httpd/access_log\t' + total + '\t' + total + '\t0',
    'S\t' + total + '\t5000\t1\t0\t' + c5 + '\t0\t0\t0\t0\t0',
    'TI\t203.0.113.10\t' + total + '\t0\t' + c5 + '\t0',
    'TP\t0 ' + SECRET_PATH + '\t' + total + '\t0\t' + c5,
    'END'
  ].join('\n')
  const res = parseAccessOutput(out)
  if (!res.ok) throw new Error('fixture: ' + res.problem)
  return res.report
}

function dto(runId: string, hostId: string, finishedAt: number, over: Partial<LogReportDto> = {}): LogReportDto {
  return {
    runId,
    hostId,
    range: '24h',
    accessPaths: ['/var/log/httpd/access_log'],
    errorPaths: [],
    access: { ok: true, report: access(1000, 3) },
    error: null,
    cancelled: false,
    startedAt: finishedAt - 5000,
    finishedAt,
    ...over
  }
}

describe('logHistory — pure', () => {
  test('stores only a finished run with at least one part read', () => {
    expect(shouldStoreLogReport(dto('a', 'h', 1))).toBe(true)
    expect(shouldStoreLogReport(dto('a', 'h', 1, { cancelled: true }))).toBe(false)
    expect(shouldStoreLogReport(dto('a', 'h', 1, { access: { ok: false, problem: 'nofile' } }))).toBe(false)
  })

  test('the plain-text summary holds counts only, never addresses or paths', () => {
    const s = logHistorySummary(dto('a', 'h', 1))
    expect(s).toMatchObject({ requests: 1000, c5: 3, errors: null, accessFiles: 1, errorFiles: 0, failed: false })
    const json = JSON.stringify(s)
    expect(json).not.toContain('203.0.113.10')
    expect(json).not.toContain('/account')
  })

  test('reads back a stored report, and refuses another schema or a broken one', () => {
    const json = JSON.stringify({ dto: dto('a', 'h', 1), ai: '## Cause' })
    expect(parseStoredLogReport(json, LOG_REPORT_SCHEMA)).toMatchObject({ dto: { runId: 'a' }, ai: '## Cause' })
    expect(parseStoredLogReport(json, LOG_REPORT_SCHEMA + 1)).toBeNull()
    expect(parseStoredLogReport('{', LOG_REPORT_SCHEMA)).toBeNull()
    expect(parseStoredLogReport(JSON.stringify({ dto: { ...dto('a', 'h', 1), range: '2y' } }), LOG_REPORT_SCHEMA)).toBeNull()
    expect(parseStoredLogReport(JSON.stringify({ dto: { ...dto('a', 'h', 1), access: { ok: true } } }), LOG_REPORT_SCHEMA)).toBeNull()
  })

  test('a damaged summary column still gives a listable item', () => {
    expect(parseLogHistorySummary('not json')).toMatchObject({ severity: 'ok', requests: null })
    expect(parseLogHistorySummary(JSON.stringify({ severity: 'boom', requests: 'x', findings: 2 }))).toMatchObject({ severity: 'ok', requests: null, findings: 2 })
  })
})

let VaultService: typeof VaultServiceType | null = null
try {
  await import('node:sqlite')
  VaultService = (await import('../vault/VaultService')).VaultService
} catch {
  // node:sqlite không có trên runtime này (Node 20) → bỏ qua phần vault
}
const tpl = VaultService ? vaultTemplate(VaultService, 'loghistory') : null
afterAll(() => tpl?.dispose())

describe.skipIf(VaultService === null)('vault v23 — log_reports', () => {
  test('saves, lists newest first and opens again; the report is not readable in the DB file', () => {
    const v = tpl!.make('save')
    v.saveLogReport(dto('run-1', 'h-1', 1_000))
    v.saveLogReport(dto('run-2', 'h-1', 2_000))
    v.saveLogReport(dto('run-x', 'h-2', 3_000))
    const list = v.listLogReports('h-1')
    expect(list.map((i) => i.id)).toEqual(['run-2', 'run-1'])
    expect(list[0]).toMatchObject({ hostId: 'h-1', range: '24h', finishedAt: 2_000, hasAi: false, summary: { requests: 1000 } })
    expect(v.getLogReport('run-1')).toMatchObject({ dto: { runId: 'run-1', hostId: 'h-1' }, ai: null })

    // Đọc cả file DB lẫn WAL (dữ liệu mới có thể còn nằm ở WAL)
    const path = (v as unknown as { dbPath: string }).dbPath
    const raw = [path, `${path}-wal`].filter((p) => existsSync(p)).map((p) => readFileSync(p, 'latin1')).join('')
    expect(raw).toContain('run-1') // đối chứng: đúng file, id để trần
    expect(raw).not.toContain('203.0.113.10')
    expect(raw).not.toContain('sample-token-value')
  })

  test('keeps the AI answer with its run', () => {
    const v = tpl!.make('ai')
    v.saveLogReport(dto('run-1', 'h-1', 1_000))
    v.setLogReportAi('run-1', '## Main cause\nWorkers ran out.')
    expect(v.getLogReport('run-1')?.ai).toBe('## Main cause\nWorkers ran out.')
    expect(v.listLogReports('h-1')[0]!.hasAi).toBe(true)
    v.setLogReportAi('missing', 'x') // no row → nothing happens
    expect(v.getLogReport('missing')).toBeNull()
  })

  test(`keeps the last ${LOG_HISTORY_PER_HOST} runs per server, without touching other servers`, () => {
    const v = tpl!.make('cap')
    v.saveLogReport(dto('other', 'h-2', 1))
    for (let i = 0; i < LOG_HISTORY_PER_HOST + 3; i++) v.saveLogReport(dto(`run-${i}`, 'h-1', 100 + i))
    const ids = v.listLogReports('h-1').map((i) => i.id)
    expect(ids.length).toBe(LOG_HISTORY_PER_HOST)
    expect(ids[0]).toBe(`run-${LOG_HISTORY_PER_HOST + 2}`)
    expect(ids).not.toContain('run-0')
    expect(v.listLogReports('h-2').map((i) => i.id)).toEqual(['other'])
  })

  test('deletes one run', () => {
    const v = tpl!.make('del')
    v.saveLogReport(dto('run-1', 'h-1', 1_000))
    v.saveLogReport(dto('run-2', 'h-1', 2_000))
    v.deleteLogReport('run-2')
    expect(v.listLogReports('h-1').map((i) => i.id)).toEqual(['run-1'])
  })
})
