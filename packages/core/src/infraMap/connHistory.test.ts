import { describe, expect, it } from 'vitest'
import type { ConnScanDto, ScanConn } from '@infra/shared'
import { LOST_FORGET_MS, cleanConnHistory, lostFromHistory, updateConnHistory, type ConnHistory } from './connHistory'

const MIN = 120_000

const conn = (peerIp: string, peerPort: number, count = 4, state: ScanConn['state'] = 'estab', process: string | null = 'java'): ScanConn => ({
  dir: 'out',
  localPort: 0,
  peerIp,
  peerPort,
  state,
  count,
  process
})

const scan = (conns: ScanConn[], truncated = false): ConnScanDto => ({ ips: ['10.20.30.41'], listens: [], conns, webTotal: null, truncated })

/** Chạy lần lượt các lần quét, 2 phút một lần; trả lịch sử cuối + mọi sự kiện. */
function run(scans: ConnScanDto[], start: ConnHistory = {}, t0 = 0): { history: ConnHistory; events: ReturnType<typeof updateConnHistory>['events']; t: number } {
  let history = start
  const events: ReturnType<typeof updateConnHistory>['events'] = []
  let t = t0
  for (const s of scans) {
    t += MIN
    const r = updateConnHistory(history, s, 'app-01', t)
    history = r.history
    events.push(...r.events)
  }
  return { history, events, t }
}

const DB = conn('10.20.30.43', 3306)

describe('updateConnHistory — kết nối bị mất', () => {
  it('ổn định 3 lần rồi vắng 2 lần liên tiếp → mất (báo một lần); thấy lại → nối lại', () => {
    const r = run([scan([DB]), scan([DB]), scan([DB]), scan([]), scan([])])
    expect(r.events.map((e) => e.kind)).toEqual(['lost'])
    expect(r.events[0]).toMatchObject({ hostId: 'app-01', dir: 'out', peerIp: '10.20.30.43', port: 3306, count: 4, process: 'java' })
    expect(lostFromHistory(r.history)).toEqual([{ peerIp: '10.20.30.43', peerPort: 3306, process: 'java', lostAt: 5 * MIN, lastCount: 4 }])

    const more = run([scan([]), scan([DB])], r.history, r.t)
    expect(more.events.map((e) => e.kind)).toEqual(['recovered'])
    expect(lostFromHistory(more.history)).toEqual([])
  })

  it('vắng một lần không phải mất; kết nối lúc có lúc không (HTTP ngắn) không bao giờ mất', () => {
    expect(run([scan([DB]), scan([DB]), scan([DB]), scan([]), scan([DB])]).events).toEqual([])
    const api = conn('10.20.30.44', 8080, 1)
    const flappy = [scan([api]), scan([]), scan([]), scan([api]), scan([]), scan([]), scan([api]), scan([]), scan([])]
    expect(run(flappy).events).toEqual([])
  })

  it('lần quét bị cắt (trần dòng) không tính là vắng', () => {
    expect(run([scan([DB]), scan([DB]), scan([DB]), scan([], true), scan([], true), scan([], true)]).events).toEqual([])
  })

  it('chỉ còn SYN-SENT cũng là mất ESTAB; SYN-SENT kéo dài 2 lần báo một lần', () => {
    const syn = conn('10.20.30.43', 3306, 3, 'syn-sent')
    const r = run([scan([DB]), scan([DB]), scan([DB]), scan([syn]), scan([syn]), scan([syn])])
    expect(r.events.map((e) => e.kind).sort()).toEqual(['lost', 'syn'])
  })

  it('CLOSE-WAIT dồn ≥ 20 trong 2 lần quét → báo một lần; cả kết nối VÀO từ máy nội bộ', () => {
    const cwIn: ScanConn = { dir: 'in', localPort: 8080, peerIp: '10.20.30.41', peerPort: 0, state: 'close-wait', count: 25, process: null }
    const r = run([scan([cwIn]), scan([cwIn]), scan([cwIn])])
    expect(r.events.map((e) => [e.kind, e.dir, e.port])).toEqual([['closewait', 'in', 8080]])
    // Client internet vào: không theo dõi
    const pub: ScanConn = { ...cwIn, peerIp: '203.0.113.10' }
    expect(run([scan([pub]), scan([pub])]).events).toEqual([])
  })

  it('bỏ cổng 22; kết nối vào bình thường không được nhớ', () => {
    const ssh = conn('10.20.30.43', 22)
    const inbound: ScanConn = { dir: 'in', localPort: 3306, peerIp: '10.20.30.41', peerPort: 0, state: 'estab', count: 2, process: null }
    expect(Object.keys(run([scan([ssh, inbound])]).history)).toEqual([])
  })

  it('mất quá 24 giờ thì quên', () => {
    const r = run([scan([DB]), scan([DB]), scan([DB]), scan([]), scan([])])
    const later = updateConnHistory(r.history, scan([]), 'app-01', r.t + LOST_FORGET_MS + 1)
    expect(lostFromHistory(later.history)).toEqual([])
  })

  it('không sửa lịch sử truyền vào', () => {
    const r = run([scan([DB])])
    const frozen = JSON.stringify(r.history)
    updateConnHistory(r.history, scan([]), 'app-01', 10 * MIN)
    expect(JSON.stringify(r.history)).toBe(frozen)
  })
})

describe('cleanConnHistory', () => {
  it('giữ mục đúng hình, bỏ mục sai', () => {
    const r = run([scan([DB])])
    const back = cleanConnHistory(JSON.parse(JSON.stringify({ ...r.history, bad: { dir: 'x' }, worse: 3 })))
    expect(back).toEqual(r.history)
  })
})
