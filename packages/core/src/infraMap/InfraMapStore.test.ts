import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ConnScanDto } from '@infra/shared'
import { InfraMapStore, NEW_PORT_WINDOW_MS, cleanConnScan } from './InfraMapStore'
import type { ParsedTraffic } from './traffic'

const scanWith = (ports: number[]): ConnScanDto => ({
  ips: ['10.20.30.43'],
  listens: ports.map((port) => ({ port, loopbackOnly: false, process: null })),
  conns: [{ dir: 'in', localPort: 3306, peerIp: '10.20.30.41', peerPort: 0, state: 'estab', count: 4, process: null }],
  webTotal: null,
  truncated: false
})

let dir = ''
let file = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'infra-map-'))
  file = join(dir, 'infra-map.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('InfraMapStore', () => {
  it('ghi theo lô: record chỉ sửa bộ nhớ, flush mới ghi file, mở lại đọc được', () => {
    const store = new InfraMapStore(file)
    store.record('h1', { ok: true, scan: scanWith([3306]) }, 1000)
    expect(() => readFileSync(file, 'utf8')).toThrow()
    store.flush()
    const again = new InfraMapStore(file)
    const [row] = again.list(1000)
    expect(row).toMatchObject({ hostId: 'h1', ok: true, scanAt: 1000, error: null })
    expect(row!.scan?.conns[0]?.count).toBe(4)
  })

  it('lần lỗi giữ lại bản quét thành công trước đó', () => {
    const store = new InfraMapStore(file)
    store.record('h1', { ok: true, scan: scanWith([3306]) }, 1000)
    const dto = store.record('h1', { ok: false, error: 'Timeout sau 30s' }, 2000)
    expect(dto).toMatchObject({ ok: false, error: 'Timeout sau 30s', attemptAt: 2000, scanAt: 1000 })
    expect(dto.scan?.listens.map((l) => l.port)).toEqual([3306])
  })

  it('cổng nghe từ lần quét đầu là "đã có"; cổng mở sau đó là "mới" trong 24 giờ', () => {
    const store = new InfraMapStore(file)
    store.record('h1', { ok: true, scan: scanWith([22, 3306]) }, 1000)
    expect(store.list(1000)[0]!.newPorts).toEqual([])
    store.record('h1', { ok: true, scan: scanWith([22, 3306, 6379, 2222]) }, 5000)
    expect(store.list(5000)[0]!.newPorts).toEqual([6379, 2222])
    expect(store.list(5000 + NEW_PORT_WINDOW_MS)[0]!.newPorts).toEqual([])
  })

  it('cổng 22 không bao giờ là "service mới"', () => {
    const store = new InfraMapStore(file)
    store.record('h1', { ok: true, scan: scanWith([3306]) }, 1000)
    store.record('h1', { ok: true, scan: scanWith([22, 3306]) }, 2000)
    expect(store.list(2000)[0]!.newPorts).toEqual([])
  })

  it('cấu hình được làm sạch trước khi lưu', () => {
    const store = new InfraMapStore(file)
    const saved = store.saveConfig({
      positions: { 'h:1': { x: 10.4, y: 20.6 }, 'bad id with space': { x: 1, y: 1 }, 'h:2': { x: 'x', y: 1 } },
      customNodes: [{ id: 'lb', label: '  Load balancer  ', kind: 'lb' }, { id: 'lb', label: 'dup', kind: 'lb' }, { id: 'x', label: '', kind: 'cdn' }],
      manualEdges: [{ id: 'e1', from: 'c:lb', to: 'h:1', label: 'https' }, { id: 'e2', from: 'h:1', to: 'h:1', label: '' }]
    })
    expect(saved.positions).toEqual({ 'h:1': { x: 10, y: 21 } })
    expect(saved.customNodes).toEqual([{ id: 'lb', label: 'Load balancer', kind: 'lb' }])
    expect(saved.manualEdges).toEqual([{ id: 'e1', from: 'c:lb', to: 'h:1', label: 'https' }])
    expect(new InfraMapStore(file).getConfig()).toEqual(saved)
  })

  it('file hỏng → bắt đầu lại từ trống, không ném lỗi', () => {
    writeFileSync(file, '{not json', 'utf8')
    const store = new InfraMapStore(file)
    expect(store.list()).toEqual([])
    expect(store.getConfig().customNodes).toEqual([])
  })
})

describe('InfraMapStore — lưu lượng, kết nối mất, sự kiện', () => {
  const db = (count: number): ConnScanDto => ({
    ips: ['10.20.30.41'],
    listens: [],
    conns: count ? [{ dir: 'out', localPort: 0, peerIp: '10.20.30.43', peerPort: 3306, state: 'estab', count, process: 'java' }] : [],
    webTotal: null,
    truncated: false
  })
  const bytes = (sent: number, recv: number): ParsedTraffic => ({
    sawBytes: true,
    truncated: false,
    sockets: [{ key: 's1', dir: 'out', localPort: 0, peerIp: '10.20.30.43', peerPort: 3306, sent, recv }]
  })

  it('lưu lượng: lần đầu lấy mốc, lần sau có byte/giây; mốc không ghi xuống file', () => {
    const store = new InfraMapStore(file)
    expect(store.record('h1', { ok: true, scan: db(4), traffic: bytes(0, 0) }, 0).scan?.trafficState).toBe('warming')
    const dto = store.record('h1', { ok: true, scan: db(4), traffic: bytes(12_000, 24_000) }, 120_000)
    expect(dto.scan).toMatchObject({ trafficState: 'ok', trafficWindowMs: 120_000 })
    expect(dto.scan?.traffic).toEqual([{ dir: 'out', localPort: 0, peerIp: '10.20.30.43', peerPort: 3306, txBps: 100, rxBps: 200 }])
    store.flush()
    // Mở lại: số đã tính còn, nhưng mốc byte thì không → lần quét kế lại là "lấy mốc"
    const again = new InfraMapStore(file)
    expect(again.list(120_000)[0]!.scan?.traffic?.[0]?.txBps).toBe(100)
    expect(again.record('h1', { ok: true, scan: db(4), traffic: bytes(13_000, 25_000) }, 240_000).scan?.trafficState).toBe('warming')
  })

  it('kết nối ổn định rồi mất → sự kiện qua drainEvents, DTO có lost, lịch sử còn sau khi mở lại file', () => {
    const store = new InfraMapStore(file)
    for (let i = 1; i <= 3; i++) store.record('h1', { ok: true, scan: db(4) }, i * 120_000)
    store.record('h1', { ok: false, error: 'Timeout' }, 4 * 120_000) // lần lỗi không tính là vắng
    expect(store.drainEvents()).toEqual([])
    store.record('h1', { ok: true, scan: db(0) }, 5 * 120_000)
    store.flush()
    const again = new InfraMapStore(file)
    const dto = again.record('h1', { ok: true, scan: db(0) }, 6 * 120_000)
    expect(dto.lost).toEqual([{ peerIp: '10.20.30.43', peerPort: 3306, process: 'java', lostAt: 6 * 120_000, lastCount: 4 }])
    expect(again.drainEvents().map((e) => e.kind)).toEqual(['lost'])
    expect(again.drainEvents()).toEqual([])
  })

  it('lastAttempt cho canh nền biết lần thử gần nhất', () => {
    const store = new InfraMapStore(file)
    expect(store.lastAttempt('h1')).toBeNull()
    store.record('h1', { ok: true, scan: db(1) }, 1000)
    store.record('h1', { ok: false, error: 'x' }, 2000)
    expect(store.lastAttempt('h1')).toEqual({ attemptAt: 2000, ok: false, everOk: true })
  })
})

describe('cleanConnScan', () => {
  it('bỏ phần sai hình trong bản quét đọc từ file', () => {
    const clean = cleanConnScan({
      ips: ['10.20.30.43', 5],
      listens: [{ port: 3306 }, { port: 'x' }, { port: 70000 }],
      conns: [
        { dir: 'in', localPort: 3306, peerIp: '10.20.30.41', state: 'estab', count: 2 },
        { dir: 'sideways', peerIp: '10.20.30.41', state: 'estab', count: 2 },
        { dir: 'out', peerIp: '10.20.30.41', state: 'estab', count: 0 }
      ],
      webTotal: 'many'
    })
    expect(clean).toEqual({
      ips: ['10.20.30.43'],
      listens: [{ port: 3306, loopbackOnly: false, process: null }],
      conns: [{ dir: 'in', localPort: 3306, peerIp: '10.20.30.41', peerPort: 0, state: 'estab', count: 2, process: null }],
      webTotal: null,
      truncated: false,
      traffic: null,
      trafficWindowMs: null,
      root: null
    })
    expect(cleanConnScan(null)).toBeNull()
  })
})
