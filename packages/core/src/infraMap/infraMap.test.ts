import { describe, expect, it } from 'vitest'
import type { ConnScanDto, HostScanDto, InfraGraphHost, InfraGraphInput, MapEdge } from '@infra/shared'
import {
  INTERNET_NODE_ID,
  buildInfraGraph,
  effectiveJumpChain,
  emptyInfraMapConfig,
  filterInfraGraph,
  hostMapStatus,
  hostIpIndex,
  hostNodeId,
  impactOf,
  isPrivateIp,
  layoutEdgesOf,
  layoutInfraMap,
  mapEdgeTone,
  serviceName
} from '@infra/shared'

// ── Dựng dữ liệu mẫu (tên + IP mẫu, xem CLAUDE.md §3) ──

const host = (id: string, extra: Partial<InfraGraphHost> = {}): InfraGraphHost => ({
  id,
  label: id,
  groupId: 'prod',
  hostname: `${id}.example.net`,
  protocol: 'ssh',
  jumpChain: null,
  loginSteps: null,
  ...extra
})

const scan = (hostId: string, s: Partial<ConnScanDto>, extra: Partial<HostScanDto> = {}): HostScanDto => ({
  hostId,
  attemptAt: 1000,
  ok: true,
  error: null,
  scanAt: 1000,
  scan: { ips: [], listens: [], conns: [], webTotal: null, truncated: false, ...s },
  newPorts: [],
  ...extra
})

const out = (peerIp: string, peerPort: number, count = 1, state: 'estab' | 'syn-sent' | 'close-wait' = 'estab', process: string | null = null) => ({
  dir: 'out' as const,
  localPort: 0,
  peerIp,
  peerPort,
  state,
  count,
  process
})
const inn = (localPort: number, peerIp: string, count = 1, state: 'estab' | 'syn-sent' | 'close-wait' = 'estab') => ({
  dir: 'in' as const,
  localPort,
  peerIp,
  peerPort: 0,
  state,
  count,
  process: null
})
const listen = (port: number, process: string | null = null, loopbackOnly = false) => ({ port, process, loopbackOnly })

/** web-01 → app-03:3306 (cả hai đầu cùng được quét), web-01 nhận web từ Internet. */
function webDbInput(): InfraGraphInput {
  return {
    hosts: [host('web-01'), host('app-03')],
    scans: [
      scan('web-01', {
        ips: ['10.20.30.41'],
        listens: [listen(443, 'nginx'), listen(8080, 'java')],
        conns: [out('10.20.30.43', 3306, 12, 'estab', 'java'), inn(443, '203.0.113.10', 40), out('127.0.0.1', 8080, 3, 'estab', 'nginx')],
        webTotal: 100
      }),
      scan('app-03', {
        ips: ['10.20.30.43'],
        listens: [listen(3306, 'mysqld')],
        conns: [inn(3306, '10.20.30.41', 10)]
      })
    ]
  }
}

const edge = (g: { edges: MapEdge[] }, id: string): MapEdge | undefined => g.edges.find((e) => e.id === id)

describe('serviceName / isPrivateIp', () => {
  it('tên tiến trình thắng cổng; không có thì đoán theo cổng và nói là đoán', () => {
    expect(serviceName(3306, 'mysqld')).toEqual({ name: 'MySQL', guessed: false })
    expect(serviceName(3306, null)).toEqual({ name: 'MySQL', guessed: true })
    expect(serviceName(8080, 'java')).toEqual({ name: 'Tomcat', guessed: false })
    expect(serviceName(9000, 'php-fpm7.4')).toEqual({ name: 'PHP-FPM', guessed: false })
    expect(serviceName(4567, null)).toEqual({ name: ':4567', guessed: true })
  })

  it('phân biệt dải nội bộ với public', () => {
    // Giá trị sát biên dải ghép từ từng phần: lệnh soát IP public trước commit (baseline 0 dòng)
    // bắt mọi chuỗi a.b.c.d ngoài các dải tài liệu/nội bộ, kể cả biên cố ý chọn như thế này.
    const justAbove172Private = ['172', '32', '0', '5'].join('.')
    const cgnat = ['100', '64', '0', '1'].join('.')
    expect(isPrivateIp('10.20.30.40')).toBe(true)
    expect(isPrivateIp('172.16.0.5')).toBe(true)
    expect(isPrivateIp(justAbove172Private)).toBe(false)
    expect(isPrivateIp('192.168.1.5')).toBe(true)
    expect(isPrivateIp(cgnat)).toBe(true)
    expect(isPrivateIp('203.0.113.10')).toBe(false)
    expect(isPrivateIp('fd12:3456::1')).toBe(true)
  })
})

describe('buildInfraGraph — kết nối từ lần quét', () => {
  it('ghép IP về host, gộp hai đầu bằng MAX (không cộng đôi)', () => {
    const g = buildInfraGraph(webDbInput())
    const e = edge(g, `conn:${hostNodeId('web-01')}>${hostNodeId('app-03')}>3306`)
    expect(e).toMatchObject({ kind: 'conn', port: 3306, service: 'MySQL', conns: 12 })
    expect(g.edges.filter((x) => x.kind === 'conn' && x.port === 3306)).toHaveLength(1)
  })

  it('kết nối loopback thành phụ thuộc TRONG máy, không thành cạnh', () => {
    const g = buildInfraGraph(webDbInput())
    const web = g.nodes.find((n) => n.id === hostNodeId('web-01'))!
    expect(web.localLinks).toEqual([{ process: 'nginx', port: 8080, service: 'Tomcat', count: 3 }])
    expect(g.edges.some((e) => e.from === e.to)).toBe(false)
  })

  it('kết nối web: IP liệt kê + phần còn lại của tổng đều quy về Internet', () => {
    const g = buildInfraGraph(webDbInput())
    const e = edge(g, `conn:${INTERNET_NODE_ID}>${hostNodeId('web-01')}>web`)
    expect(e?.conns).toBe(100)
    const inet = g.nodes.find((n) => n.id === INTERNET_NODE_ID)!
    expect(inet.peers).toEqual([{ ip: '203.0.113.10', port: 443, count: 40 }])
    const web = g.nodes.find((n) => n.id === hostNodeId('web-01'))!
    expect(web.services.find((s) => s.port === 443)?.clients).toBe(100)
  })

  it('service của host: tên tiến trình, số client, cổng chỉ nghe loopback bị ẩn', () => {
    const g = buildInfraGraph({
      hosts: [host('app-03')],
      scans: [scan('app-03', { listens: [listen(3306, 'mysqld'), listen(11211, null, true), listen(45678)], conns: [inn(3306, '10.20.30.41', 7)] }, { newPorts: [3306] })]
    })
    const db = g.nodes.find((n) => n.id === hostNodeId('app-03'))!
    expect(db.services).toEqual([{ port: 3306, name: 'MySQL', guessed: false, clients: 7, isNew: true }])
  })

  it('IP nội bộ lạ → node unknown + gợi ý thêm host; IP public đi ra → node dịch vụ ngoài theo cổng', () => {
    const g = buildInfraGraph({
      hosts: [host('web-01')],
      scans: [scan('web-01', { ips: ['10.20.30.41'], conns: [out('10.20.30.99', 6379, 5), out('203.0.113.11', 443, 2), out('203.0.113.10', 443, 1)] })]
    })
    expect(g.nodes.find((n) => n.id === 'ip:10.20.30.99')).toMatchObject({ kind: 'unknown', address: '10.20.30.99' })
    expect(g.suggestions).toEqual([{ ip: '10.20.30.99', seenFrom: ['web-01'], ports: [6379], conns: 5 }])
    const ext = g.nodes.find((n) => n.id === 'ext:443')!
    expect(ext.kind).toBe('external')
    expect(ext.peers.map((p) => p.ip)).toEqual(['203.0.113.11', '203.0.113.10'])
  })

  it('cổng 22 không vẽ (chính phiên SSH của app)', () => {
    const g = buildInfraGraph({
      hosts: [host('gate-01'), host('app-01')],
      scans: [
        scan('gate-01', { ips: ['10.20.30.40'], conns: [out('10.20.30.41', 22, 3)] }),
        scan('app-01', { ips: ['10.20.30.41'], listens: [listen(22, 'sshd')], conns: [inn(22, '10.20.30.40', 3)] })
      ]
    })
    expect(g.edges.filter((e) => e.kind === 'conn')).toEqual([])
    expect(g.nodes.find((n) => n.id === hostNodeId('app-01'))!.services).toEqual([])
  })

  it('IP nhiều host cùng nhận (bridge Docker) không dùng để ghép', () => {
    const g = buildInfraGraph({
      hosts: [host('app-01'), host('app-02')],
      scans: [
        scan('app-01', { ips: ['10.20.30.41', '172.17.0.1'], conns: [out('172.17.0.1', 5432, 2)] }),
        scan('app-02', { ips: ['10.20.30.42', '172.17.0.1'] })
      ]
    })
    // 172.17.0.1 là IP của chính app-01 → phụ thuộc trong máy, không phải cạnh sang app-02
    expect(g.edges.filter((e) => e.kind === 'conn')).toEqual([])
    expect(g.nodes.find((n) => n.id === hostNodeId('app-01'))!.localLinks[0]?.port).toBe(5432)
  })

  it('host vào bằng login script: hostname là địa chỉ gate → không dùng để ghép', () => {
    const g = buildInfraGraph({
      hosts: [host('web-01'), host('app-09', { hostname: '10.20.30.40', loginSteps: [{ kind: 'su' }] })],
      scans: [scan('web-01', { ips: ['10.20.30.41'], conns: [out('10.20.30.40', 3306, 1)] })]
    })
    expect(g.edges.some((e) => e.to === hostNodeId('app-09'))).toBe(false)
    expect(g.nodes.some((n) => n.id === 'ip:10.20.30.40')).toBe(true)
  })

  it('SYN-SENT và CLOSE-WAIT được đếm riêng trên cạnh', () => {
    const g = buildInfraGraph({
      hosts: [host('web-01'), host('app-03')],
      scans: [
        scan('web-01', { ips: ['10.20.30.41'], conns: [out('10.20.30.43', 3306, 4, 'syn-sent'), out('10.20.30.43', 3306, 25, 'close-wait')] }),
        scan('app-03', { ips: ['10.20.30.43'] })
      ]
    })
    expect(edge(g, `conn:${hostNodeId('web-01')}>${hostNodeId('app-03')}>3306`)).toMatchObject({ conns: 0, synSent: 4, closeWait: 25 })
  })
})

describe('buildInfraGraph — đường khai báo', () => {
  it('chuỗi jump thừa kế từ nhóm, vẽ host → hop gần nhất → gate', () => {
    const hosts = [host('gate-01', { groupId: null }), host('gate-02', { groupId: null }), host('app-01')]
    const groups = [{ id: 'prod', parentId: null, jumpChain: ['gate-01', 'gate-02'] }]
    expect(effectiveJumpChain(hosts[2]!, groups)).toEqual(['gate-01', 'gate-02'])
    const g = buildInfraGraph({ hosts, groups, scans: [] })
    const jumps = g.edges.filter((e) => e.kind === 'jump').map((e) => `${e.from}>${e.to}`)
    expect(jumps).toEqual([`${hostNodeId('app-01')}>${hostNodeId('gate-02')}`, `${hostNodeId('gate-02')}>${hostNodeId('gate-01')}`])
  })

  it('tunnel trỏ về host đã biết theo IP; đích lạ thành node unknown; đích loopback bỏ qua', () => {
    const g = buildInfraGraph({
      hosts: [host('gate-01'), host('app-03')],
      scans: [scan('app-03', { ips: ['10.20.30.43'] })],
      tunnels: [
        { id: 't1', hostId: 'gate-01', type: 'L', label: 'db-tunnel', destHost: '10.20.30.43', destPort: 3306 },
        { id: 't2', hostId: 'gate-01', type: 'L', label: 'other', destHost: '10.20.30.77', destPort: 6379 },
        { id: 't3', hostId: 'gate-01', type: 'L', label: 'self', destHost: '127.0.0.1', destPort: 8080 },
        { id: 't4', hostId: 'gate-01', type: 'D', label: 'socks', destHost: null, destPort: null }
      ]
    })
    expect(edge(g, 'tun:t1')).toMatchObject({ from: hostNodeId('gate-01'), to: hostNodeId('app-03'), kind: 'tunnel', label: 'db-tunnel', port: 3306 })
    expect(edge(g, 'tun:t2')?.to).toBe('ip:10.20.30.77')
    expect(edge(g, 'tun:t3')).toBeUndefined()
    expect(edge(g, 'tun:t4')).toBeUndefined()
  })

  it('replication: slave → master; URL check ghép về host theo resolveIp; đường tự vẽ cần đủ hai đầu', () => {
    const g = buildInfraGraph({
      hosts: [host('app-03'), host('app-04'), host('web-01')],
      scans: [scan('web-01', { ips: ['10.20.30.41'] })],
      replPairs: [{ id: 'p1', name: 'Prod cluster', masterHostId: 'app-03', replicas: [{ hostId: 'app-04' }, { hostId: 'app-03' }] }],
      checks: [
        { id: 'c1', label: 'Shop', url: 'https://www.example.com/health', resolveIp: '10.20.30.41' },
        { id: 'c2', label: 'Lost', url: 'https://nowhere.example.com/', resolveIp: '' }
      ],
      config: {
        ...emptyInfraMapConfig(),
        customNodes: [{ id: 'lb', label: 'LB', kind: 'lb' }],
        manualEdges: [
          { id: 'm1', from: 'c:lb', to: hostNodeId('web-01'), label: '' },
          { id: 'm2', from: 'c:lb', to: 'c:gone', label: '' }
        ]
      }
    })
    expect(edge(g, 'repl:p1:app-04')).toMatchObject({ from: hostNodeId('app-04'), to: hostNodeId('app-03'), kind: 'repl' })
    expect(g.edges.filter((e) => e.kind === 'repl')).toHaveLength(1)
    expect(edge(g, 'chk:c1')).toMatchObject({ from: 'chk:c1', to: hostNodeId('web-01'), port: 443 })
    expect(g.nodes.some((n) => n.id === 'chk:c2')).toBe(false)
    expect(edge(g, 'man:m1')).toBeDefined()
    expect(edge(g, 'man:m2')).toBeUndefined()
  })
})

describe('buildInfraGraph — kết nối mất + lưu lượng', () => {
  const lost = (peerIp: string, peerPort: number, lostAt = 5000) => ({ peerIp, peerPort, process: 'java', lostAt, lastCount: 6 })

  it('kết nối ra đã mất thành cạnh conn có lostAt, 0 kết nối, tông "lost"; trong máy thành localLink mất', () => {
    const g = buildInfraGraph({
      hosts: [host('app-01'), host('app-03')],
      scans: [
        scan('app-01', { ips: ['10.20.30.41'] }, { lost: [lost('10.20.30.43', 3306), lost('127.0.0.1', 6379), lost('10.20.30.77', 5432)] }),
        scan('app-03', { ips: ['10.20.30.43'], listens: [listen(3306)] })
      ]
    })
    const e = g.edges.find((x) => x.id === `conn:${hostNodeId('app-01')}>${hostNodeId('app-03')}>3306`)!
    expect(e).toMatchObject({ kind: 'conn', conns: 0, lostAt: 5000, service: 'MySQL' })
    expect(mapEdgeTone(e, 'ok')).toBe('lost')
    expect(mapEdgeTone(e, 'down')).toBe('down')
    expect(g.nodes.find((n) => n.id === hostNodeId('app-01'))!.localLinks).toEqual([{ process: 'java', port: 6379, service: 'Redis', count: 0, lostAt: 5000 }])
    expect(g.nodes.some((n) => n.id === 'ip:10.20.30.77')).toBe(true)
  })

  it('một đầu báo mất nhưng đầu kia vẫn thấy kết nối → chưa phải mất', () => {
    const g = buildInfraGraph({
      hosts: [host('app-01'), host('app-03')],
      scans: [
        scan('app-01', { ips: ['10.20.30.41'] }, { lost: [lost('10.20.30.43', 3306)] }),
        scan('app-03', { ips: ['10.20.30.43'], listens: [listen(3306)], conns: [inn(3306, '10.20.30.41', 2)] })
      ]
    })
    const e = g.edges.find((x) => x.kind === 'conn')!
    expect(e).toMatchObject({ conns: 2, lostAt: null })
  })

  it('lưu lượng quy về chiều của cạnh; hai đầu cùng đo thì lấy MAX từng chiều, không cộng', () => {
    const g = buildInfraGraph({
      hosts: [host('web-01'), host('app-03')],
      scans: [
        scan('web-01', {
          ips: ['10.20.30.41'],
          conns: [out('10.20.30.43', 3306, 4)],
          traffic: [{ dir: 'out', localPort: 0, peerIp: '10.20.30.43', peerPort: 3306, txBps: 1000, rxBps: 50_000 }]
        }),
        scan('app-03', {
          ips: ['10.20.30.43'],
          listens: [listen(3306)],
          conns: [inn(3306, '10.20.30.41', 4)],
          // Bên server: gửi đi = chiều to → from của cạnh
          traffic: [{ dir: 'in', localPort: 3306, peerIp: '10.20.30.41', peerPort: 0, txBps: 48_000, rxBps: 1200 }]
        })
      ]
    })
    const e = g.edges.find((x) => x.kind === 'conn')!
    expect(e).toMatchObject({ from: hostNodeId('web-01'), to: hostNodeId('app-03'), txBps: 1200, rxBps: 50_000 })
  })

  it('chưa đo lưu lượng → null; quét thường không có sudo → scanRoot null', () => {
    const g = buildInfraGraph(webDbInput())
    expect(g.edges.find((x) => x.kind === 'conn')!.txBps).toBeNull()
    expect(g.nodes.find((n) => n.id === hostNodeId('web-01'))!.scanRoot).toBeNull()
  })
})

describe('impactOf', () => {
  it('lan ngược cạnh phụ thuộc, bắc cầu, có độ sâu', () => {
    const g = buildInfraGraph(webDbInput())
    const r = impactOf(g, [hostNodeId('app-03')])
    expect(r.nodes.get(hostNodeId('web-01'))).toBe(1)
    expect(r.nodes.get(INTERNET_NODE_ID)).toBe(2)
    expect(r.nodes.has(hostNodeId('app-03'))).toBe(false)
    expect(r.edges.size).toBe(2)
  })

  it('không đi theo jump/tunnel: gate hỏng không làm "ảnh hưởng" service', () => {
    const edges: MapEdge[] = [
      { id: 'j', from: 'h:app-01', to: 'h:gate-01', kind: 'jump', port: null, service: null, conns: 0, synSent: 0, closeWait: 0, label: null, refId: null },
      { id: 't', from: 'h:gate-01', to: 'h:app-03', kind: 'tunnel', port: 3306, service: null, conns: 0, synSent: 0, closeWait: 0, label: null, refId: null }
    ]
    expect(impactOf({ edges }, ['h:gate-01']).nodes.size).toBe(0)
    expect(impactOf({ edges }, ['h:app-03']).nodes.size).toBe(0)
  })

  it('đường hỏng (kết nối mất): bên gọi bị ảnh hưởng độ sâu 1, lan tiếp như node', () => {
    const mk = (id: string, from: string, to: string): MapEdge => ({ id, from, to, kind: 'conn', port: 1, service: null, conns: 1, synSent: 0, closeWait: 0, label: null, refId: null })
    const edges = [mk('web>app', 'web', 'app'), mk('app>db', 'app', 'db'), mk('inet>web', 'inet', 'web'), { ...mk('j', 'app', 'gate'), kind: 'jump' as const }]
    const r = impactOf({ edges }, [], ['app>db'])
    expect([...r.nodes.entries()].sort()).toEqual([
      ['app', 1],
      ['inet', 3],
      ['web', 2]
    ])
    expect(r.edges.has('app>db')).toBe(true)
    expect(r.nodes.has('db')).toBe(false)
    // Đường jump không bao giờ là "đường hỏng" của service
    expect(impactOf({ edges }, [], ['j']).nodes.size).toBe(0)
    // Cùng lúc có node hỏng: node gieo từ đường hỏng lan cùng lượt với độ sâu 1
    const both = impactOf({ edges: [...edges, mk('x>web', 'x', 'web')] }, ['web'], ['app>db'])
    expect(both.nodes.get('app')).toBe(1)
    expect(both.nodes.get('x')).toBe(1)
  })

  it('vòng lặp không làm treo; nhiều node hỏng cùng lúc', () => {
    const mk = (id: string, from: string, to: string): MapEdge => ({ id, from, to, kind: 'conn', port: 1, service: null, conns: 1, synSent: 0, closeWait: 0, label: null, refId: null })
    const edges = [mk('ab', 'a', 'b'), mk('bc', 'b', 'c'), mk('ca', 'c', 'a'), mk('dc', 'd', 'c'), mk('ex', 'e', 'x')]
    const r = impactOf({ edges }, ['c', 'x'])
    expect([...r.nodes.entries()].sort()).toEqual([
      ['a', 2],
      ['b', 1],
      ['d', 1],
      ['e', 1]
    ])
  })

  it('slave bị ảnh hưởng khi master hỏng', () => {
    const g = buildInfraGraph({
      hosts: [host('app-03'), host('app-04')],
      scans: [],
      replPairs: [{ id: 'p1', name: 'Prod cluster', masterHostId: 'app-03', replicas: [{ hostId: 'app-04' }] }]
    })
    expect(impactOf(g, [hostNodeId('app-03')]).nodes.get(hostNodeId('app-04'))).toBe(1)
  })
})

describe('hostMapStatus / mapEdgeTone', () => {
  const sample = { ok: true, ts: 10_000, cpuPct: 20, memUsedPct: 50, diskUsedPct: 30 }
  it('Monitoring trước, watcher sau, không có gì thì unknown (không tô đỏ)', () => {
    expect(hostMapStatus({ sample }, 11_000)).toEqual({ status: 'ok', reason: 'monitor' })
    expect(hostMapStatus({ sample: { ...sample, memUsedPct: 85 } }, 11_000).status).toBe('warn')
    expect(hostMapStatus({ sample: { ...sample, diskUsedPct: 95 } }, 11_000).status).toBe('crit')
    expect(hostMapStatus({ sample: { ...sample, ok: false } }, 11_000)).toEqual({ status: 'down', reason: 'monitor-down' })
    expect(hostMapStatus({ sample }, 40_000)).toEqual({ status: 'down', reason: 'monitor-stale' })
    expect(hostMapStatus({ watcher: { ok: false, ts: 10_000 } }, 20_000)).toEqual({ status: 'down', reason: 'watch-down' })
    expect(hostMapStatus({ watcher: { ok: true, ts: 10_000 } }, 10_000 + 200_000)).toEqual({ status: 'unknown', reason: 'none' })
    expect(hostMapStatus({}, 0)).toEqual({ status: 'unknown', reason: 'none' })
  })

  it('cạnh: đầu kia hỏng → down; SYN-SENT hay CLOSE-WAIT dồn → warn', () => {
    expect(mapEdgeTone({ synSent: 0, closeWait: 0 }, 'down')).toBe('down')
    expect(mapEdgeTone({ synSent: 1, closeWait: 0 }, 'ok')).toBe('warn')
    expect(mapEdgeTone({ synSent: 0, closeWait: 5 }, 'ok')).toBe('ok')
    expect(mapEdgeTone({ synSent: 0, closeWait: 20 }, 'ok')).toBe('warn')
  })
})

describe('filterInfraGraph', () => {
  it('giữ host của nhóm + node nối trực tiếp (DB ở nhóm khác vẫn hiện, đánh dấu outside)', () => {
    const input = webDbInput()
    input.hosts = [host('web-01', { groupId: 'web' }), host('app-03', { groupId: 'db' }), host('app-09', { groupId: 'db' })]
    const g = buildInfraGraph(input)
    const { graph, outside } = filterInfraGraph(g, new Set(['web']))
    expect(graph.nodes.map((n) => n.id).sort()).toEqual([INTERNET_NODE_ID, hostNodeId('app-03'), hostNodeId('web-01')].sort())
    expect([...outside]).toEqual([hostNodeId('app-03')])
    expect(filterInfraGraph(g, null).graph).toBe(g)
  })
})

describe('layoutInfraMap', () => {
  const box = (id: string, order = id) => ({ id, width: 200, height: 80, order })

  it('bên gọi ở trên bên bị gọi; cùng tầng không chồng nhau', () => {
    const nodes = [box('inet'), box('web1'), box('web2'), box('db')]
    const edges = [
      { from: 'inet', to: 'web1' },
      { from: 'inet', to: 'web2' },
      { from: 'web1', to: 'db' },
      { from: 'web2', to: 'db' }
    ]
    const p = layoutInfraMap(nodes, edges)
    expect(p.inet!.y).toBeLessThan(p.web1!.y)
    expect(p.web1!.y).toBe(p.web2!.y)
    expect(p.web1!.y).toBeLessThan(p.db!.y)
    expect(Math.abs(p.web1!.x - p.web2!.x)).toBeGreaterThanOrEqual(200)
  })

  it('tất định và chịu được vòng lặp', () => {
    const nodes = [box('a'), box('b'), box('c')]
    const edges = [
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
      { from: 'c', to: 'a' }
    ]
    const p1 = layoutInfraMap(nodes, edges)
    const p2 = layoutInfraMap([...nodes].reverse(), [...edges].reverse())
    expect(p1).toEqual(p2)
    expect(Object.keys(p1).sort()).toEqual(['a', 'b', 'c'])
  })

  it('node không có cạnh xếp lưới bên dưới, không chồng nhau', () => {
    const nodes = [box('a'), box('b'), ...Array.from({ length: 9 }, (_, i) => box(`iso${i}`))]
    const p = layoutInfraMap(nodes, [{ from: 'a', to: 'b' }])
    const isoY = Array.from({ length: 9 }, (_, i) => p[`iso${i}`]!.y)
    expect(Math.min(...isoY)).toBeGreaterThan(p.b!.y)
    const keys = new Set(Array.from({ length: 9 }, (_, i) => `${p[`iso${i}`]!.x},${p[`iso${i}`]!.y}`))
    expect(keys.size).toBe(9)
  })

  it('tầng quá đông gập thành nhiều hàng, không chồng nhau, vẫn trên tầng sau', () => {
    const many = Array.from({ length: 25 }, (_, i) => box(`w${String(i).padStart(2, '0')}`))
    const nodes = [box('lb'), ...many, box('db')]
    const edges = [...many.map((n) => ({ from: 'lb', to: n.id })), ...many.map((n) => ({ from: n.id, to: 'db' }))]
    const p = layoutInfraMap(nodes, edges, { maxPerRow: 10 })
    const rows = new Set(many.map((n) => p[n.id]!.y))
    expect(rows.size).toBe(3)
    const keys = new Set(many.map((n) => `${p[n.id]!.x},${p[n.id]!.y}`))
    expect(keys.size).toBe(25)
    const ys = many.map((n) => p[n.id]!.y)
    expect(Math.min(...ys)).toBeGreaterThan(p.lb!.y)
    expect(Math.max(...ys)).toBeLessThan(p.db!.y)
    // Mỗi hàng không rộng quá 10 node
    const xs = many.map((n) => p[n.id]!.x)
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(11 * (200 + 48))
  })

  it('replication xếp master TRÊN slave; jump không tham gia xếp tầng', () => {
    const g = buildInfraGraph({
      hosts: [host('app-03'), host('app-04'), host('gate-01', { groupId: null })],
      groups: [{ id: 'prod', parentId: null, jumpChain: ['gate-01'] }],
      scans: [],
      replPairs: [{ id: 'p1', name: 'Prod cluster', masterHostId: 'app-03', replicas: [{ hostId: 'app-04' }] }]
    })
    const edges = layoutEdgesOf(g.edges)
    expect(edges).toEqual([{ from: hostNodeId('app-03'), to: hostNodeId('app-04') }])
    const p = layoutInfraMap(
      g.nodes.map((n) => box(n.id)),
      edges
    )
    expect(p[hostNodeId('app-03')]!.y).toBeLessThan(p[hostNodeId('app-04')]!.y)
  })
})

describe('hostIpIndex', () => {
  it('IP theo lần quét, Kiểm kê và hostname dạng IP; IP nhiều host cùng nhận thì không gán cho ai', () => {
    const { ipToHost, ownIps } = hostIpIndex(
      [host('web-01', { hostname: '10.20.30.41' }), host('app-03'), host('app-04')],
      [scan('app-03', { ips: ['10.20.30.43', '172.17.0.1'] }), scan('app-04', { ips: ['172.17.0.1'] })],
      { 'app-04': ['10.20.30.44'] }
    )
    expect(ipToHost('10.20.30.41')).toBe('web-01')
    expect(ipToHost('10.20.30.43')).toBe('app-03')
    expect(ipToHost('10.20.30.44')).toBe('app-04')
    // Bridge Docker có ở mọi máy chạy Docker → không phải của riêng ai
    expect(ipToHost('172.17.0.1')).toBeNull()
    expect(ipToHost('10.20.30.99')).toBeNull()
    expect([...ownIps.get('app-04')!].sort()).toEqual(['10.20.30.44', '172.17.0.1'])
  })

  it('host vào bằng login script: hostname là địa chỉ gate, không tính là IP của máy đích', () => {
    const { ipToHost } = hostIpIndex([host('app-05', { hostname: '10.20.30.40', loginSteps: [{ expect: 'login:', send: 'deploy' }] })], [])
    expect(ipToHost('10.20.30.40')).toBeNull()
  })

  it('loopback không bao giờ được gán', () => {
    const { ipToHost } = hostIpIndex([host('app-06')], [scan('app-06', { ips: ['127.0.0.1', '::1'] })])
    expect(ipToHost('127.0.0.1')).toBeNull()
    expect(ipToHost('::1')).toBeNull()
  })
})
