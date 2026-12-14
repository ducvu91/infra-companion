import { describe, expect, it } from 'vitest'
import type { ScanListen } from '@infra/shared'
import { TRAFFIC_MAX_WINDOW_MS, computeTraffic, parseScanTraffic, parseTrafficSockets, type ParsedTraffic } from './traffic'

const listens: ScanListen[] = [
  { port: 3306, loopbackOnly: false, process: null },
  { port: 22, loopbackOnly: false, process: null }
]

/** Đoạn `@@ti` như sau `grep -o` trên server. */
const ti = (...lines: string[]): string => lines.join('\n')

describe('parseTrafficSockets', () => {
  it('ghép dòng byte vào đúng socket ngay trước nó, nhận chiều theo cổng đang nghe', () => {
    const p = parseTrafficSockets(
      ti(
        '0 0 10.20.30.43:3306 10.20.30.41:51234',
        'bytes_acked:5000',
        'bytes_received:1200',
        '0 0 10.20.30.43:40100 10.20.30.44:6379',
        'bytes_acked:300',
        'bytes_received:900'
      ),
      listens,
      9000
    )
    expect(p.sawBytes).toBe(true)
    expect(p.truncated).toBe(false)
    expect(p.sockets).toEqual([
      { key: '10.20.30.43:3306|10.20.30.41:51234', dir: 'in', localPort: 3306, peerIp: '10.20.30.41', peerPort: 0, sent: 5000, recv: 1200 },
      { key: '10.20.30.43:40100|10.20.30.44:6379', dir: 'out', localPort: 0, peerIp: '10.20.30.44', peerPort: 6379, sent: 300, recv: 900 }
    ])
  })

  it('socket không có byte (ss chỉ in khi khác 0) giữ 0, không nhận byte của socket khác', () => {
    const p = parseTrafficSockets(
      ti('0 0 10.20.30.43:40100 10.20.30.44:6379', 'bytes_acked:300', 'bytes_acked:999999', 'bytes_received:888888', 'ESTAB 0 0 [::ffff:10.20.30.43]:40102 [::ffff:10.20.30.45]:3306'),
      listens,
      9000
    )
    // Dòng acked thứ hai không phải của socket này; received lẻ vẫn gắn (một lần) — server đã giữ đúng cặp
    expect(p.sockets[0]).toMatchObject({ sent: 300 })
    expect(p.sockets[1]).toMatchObject({ dir: 'out', peerIp: '10.20.30.45', peerPort: 3306, sent: 0, recv: 0 })
  })

  it('ss không in byte → sawBytes false; đủ trần dòng → truncated', () => {
    expect(parseTrafficSockets(ti('0 0 10.20.30.43:40100 10.20.30.44:6379'), listens, 9000).sawBytes).toBe(false)
    const many = Array.from({ length: 10 }, (_, i) => `0 0 10.20.30.43:${40000 + i} 10.20.30.44:6379`)
    expect(parseTrafficSockets(ti(...many), listens, 10).truncated).toBe(true)
  })

  it('đọc từ output đầy đủ của lệnh quét (đoạn @@ti)', () => {
    const stdout = ['@@ip', '10.20.30.43', '@@ss', '@@ti', '0 0 10.20.30.43:40100 10.20.30.44:6379', 'bytes_acked:10', '@@end'].join('\n')
    expect(parseScanTraffic(stdout, listens).sockets).toHaveLength(1)
  })
})

const parsed = (sockets: Array<[string, 'in' | 'out', number, string, number, number, number]>, truncated = false): ParsedTraffic => ({
  sawBytes: true,
  truncated,
  sockets: sockets.map(([key, dir, localPort, peerIp, peerPort, sent, recv]) => ({ key, dir, localPort, peerIp, peerPort, sent, recv }))
})

describe('computeTraffic', () => {
  it('lần đầu chỉ lấy mốc; lần sau ra byte/giây theo nhóm, cộng các socket cùng nhóm', () => {
    const t0 = 1_000_000
    const first = computeTraffic(
      null,
      parsed([
        ['a|1', 'out', 0, '10.20.30.44', 3306, 1000, 5000],
        ['a|2', 'out', 0, '10.20.30.44', 3306, 0, 0]
      ]),
      t0
    )
    expect(first.state).toBe('warming')
    expect(first.groups).toBeNull()
    const second = computeTraffic(
      first.snapshot,
      parsed([
        ['a|1', 'out', 0, '10.20.30.44', 3306, 3000, 15_000],
        ['a|2', 'out', 0, '10.20.30.44', 3306, 1000, 5000]
      ]),
      t0 + 100_000
    )
    expect(second.state).toBe('ok')
    expect(second.windowMs).toBe(100_000)
    // (2000 + 1000) byte / 100 giây = 30 B/s gửi; (10000 + 5000) / 100 = 150 B/s nhận
    expect(second.groups).toEqual([{ dir: 'out', localPort: 0, peerIp: '10.20.30.44', peerPort: 3306, txBps: 30, rxBps: 150 }])
  })

  it('socket mới: tính cả nếu mốc trước đủ, bỏ nếu mốc trước bị cắt; số đếm tụt = socket mới cùng cổng', () => {
    const base = computeTraffic(null, parsed([['old', 'out', 0, '10.20.30.44', 3306, 9000, 9000]]), 0).snapshot
    const next = parsed([
      ['old', 'out', 0, '10.20.30.44', 3306, 100, 100],
      ['new', 'out', 0, '10.20.30.44', 3306, 900, 900]
    ])
    expect(computeTraffic(base, next, 100_000).groups![0]).toMatchObject({ txBps: 10, rxBps: 10 })
    const cut = computeTraffic(null, parsed([['old', 'out', 0, '10.20.30.44', 3306, 9000, 9000]], true), 0).snapshot
    expect(computeTraffic(cut, next, 100_000).groups![0]).toMatchObject({ txBps: 1, rxBps: 1 })
  })

  it('máy không in byte → unsupported; hai mốc quá xa → lấy mốc lại', () => {
    expect(computeTraffic(null, { sawBytes: false, truncated: false, sockets: [] }, 0).state).toBe('unsupported')
    const base = computeTraffic(null, parsed([['a', 'out', 0, '10.20.30.44', 3306, 0, 0]]), 0).snapshot
    expect(computeTraffic(base, parsed([['a', 'out', 0, '10.20.30.44', 3306, 10, 10]]), TRAFFIC_MAX_WINDOW_MS + 1).state).toBe('warming')
    expect(computeTraffic(base, parsed([['a', 'out', 0, '10.20.30.44', 3306, 10, 10]]), 2000).state).toBe('warming')
  })
})
