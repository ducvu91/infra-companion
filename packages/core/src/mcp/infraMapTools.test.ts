import { describe, expect, it } from 'vitest'
import type { HostScanDto, InfraGraphHost, McpActivityDto, McpHostAccess, ScanConn } from '@infra/shared'
import { buildInfraGraph } from '@infra/shared'
import type { McpInfraMapData } from './infraMapView'
import { MCP_MAP_TOOL_NAMES, MCP_TOOLS, createMcpToolRunner, mcpToolList, type McpBackend } from './tools'

/**
 * get_infra_map / impact_of: AI chỉ thấy host được chia sẻ, không bao giờ thấy địa chỉ, nhưng vùng
 * ảnh hưởng vẫn tính trên đồ thị đầy đủ. Tên + IP mẫu theo CLAUDE.md §3.
 */

const HOSTS = [
  { id: 'h-web', label: 'web-01', group: 'Production', protocol: 'ssh', hostname: 'web-01.example.com' },
  { id: 'h-mid', label: 'app-09', group: null, protocol: 'ssh', hostname: 'app-09.example.com' },
  { id: 'h-db', label: 'app-03', group: null, protocol: 'ssh', hostname: '203.0.113.10' }
]
const ACCESS: Record<string, McpHostAccess> = { 'h-web': 'auto', 'h-db': 'data' } // h-mid KHÔNG chia sẻ

const gHost = (id: string, label: string): InfraGraphHost => ({ id, label, groupId: null, hostname: `${label}.example.net`, protocol: 'ssh', jumpChain: null, loginSteps: null })
const out = (peerIp: string, peerPort: number, count: number): ScanConn => ({ dir: 'out', localPort: 0, peerIp, peerPort, state: 'estab', count, process: null })
const scan = (hostId: string, ips: string[], conns: ScanConn[], extra: Partial<HostScanDto> = {}): HostScanDto => ({
  hostId,
  attemptAt: 1,
  ok: true,
  error: null,
  scanAt: 1,
  scan: { ips, listens: [], conns, webTotal: null, truncated: false },
  newPorts: [],
  ...extra
})

/** web-01 → app-09:8080 → app-03:3306; web-01 cũng gọi một máy lạ và một API ngoài; app-09 → app-03 vừa mất. */
function data(): McpInfraMapData {
  const graph = buildInfraGraph({
    hosts: [gHost('h-web', 'web-01'), gHost('h-mid', 'app-09'), gHost('h-db', 'app-03')],
    scans: [
      scan('h-web', ['10.20.30.41'], [out('10.20.30.49', 8080, 5), out('10.20.30.77', 6379, 2), out('203.0.113.11', 443, 1)]),
      scan('h-mid', ['10.20.30.49'], [out('10.20.30.43', 3306, 8)]),
      scan('h-db', ['10.20.30.43'], [], { lost: [{ peerIp: '10.20.30.44', peerPort: 5432, process: null, lostAt: 1_800_000_000_000, lastCount: 3 }] })
    ]
  })
  return { graph, statuses: { 'h-web': 'ok', 'h-db': 'down' } }
}

function backend(overrides: Partial<McpBackend> = {}): McpBackend & { logs: McpActivityDto[] } {
  const logs: McpActivityDto[] = []
  return {
    logs,
    vaultUnlocked: () => true,
    hosts: () => HOSTS,
    access: () => ACCESS,
    latestSample: () => undefined,
    events: () => [],
    inventory: () => [],
    approve: async () => true,
    exec: async () => ({ ok: true, stdout: '', stderr: '', code: 0 }),
    log: (entry) => logs.push(entry),
    now: () => 1_800_000_000_000,
    infraMap: data,
    ...overrides
  }
}

const ctx = { client: 'test' }

describe('get_infra_map', () => {
  it('chỉ host được chia sẻ; máy lạ thành unknown-N; không có địa chỉ nào', async () => {
    const res = await createMcpToolRunner(backend())('get_infra_map', {}, ctx)
    expect(res.isError).toBeFalsy()
    const body = JSON.parse(res.text) as { nodes: Array<{ id: string; type: string; label: string; status?: string }>; edges: Array<Record<string, unknown>>; hosts_down: string[] }
    const ids = body.nodes.map((n) => n.id).sort()
    expect(ids).toEqual(['external-443', 'h-db', 'h-web', 'unknown-1', 'unknown-2'])
    expect(ids).not.toContain('h-mid')
    expect(res.text).not.toMatch(/\d+\.\d+\.\d+\.\d+/)
    expect(res.text).not.toContain('example')
    expect(res.text).not.toContain('app-09')
    expect(body.hosts_down).toEqual(['h-db'])
    // Đường tới host bị ẩn không hiện (không lộ cả việc "có một host ẩn")
    expect(body.edges.every((e) => e.from !== 'h-mid' && e.to !== 'h-mid')).toBe(true)
    const lost = body.edges.find((e) => e.problem === 'lost')!
    expect(lost).toMatchObject({ from: 'h-db', kind: 'connection', service: 'PostgreSQL', port: 5432, connections: 0 })
    expect(lost.lost_since).toBe(new Date(1_800_000_000_000).toISOString())
  })

  it('host_id: chỉ host đó và các node nó nối tới; host ẩn = host không tồn tại', async () => {
    const run = createMcpToolRunner(backend())
    const body = JSON.parse((await run('get_infra_map', { host_id: 'h-web' }, ctx)).text) as { nodes: Array<{ id: string }> }
    expect(body.nodes.map((n) => n.id).sort()).toEqual(['external-443', 'h-web', 'unknown-2'])
    const hidden = await run('get_infra_map', { host_id: 'h-mid' }, ctx)
    const missing = await run('get_infra_map', { host_id: 'nope' }, ctx)
    expect(hidden.isError).toBe(true)
    expect(hidden.text).toBe(missing.text)
  })

  it('sơ đồ bật nhưng chưa quét gì → lỗi nói rõ phải làm gì', async () => {
    const res = await createMcpToolRunner(backend({ infraMap: () => null }))('get_infra_map', {}, ctx)
    expect(res.isError).toBe(true)
    expect(res.text).toContain('Infrastructure map')
  })
})

describe('khi tính năng sơ đồ đang ẩn (backend không có infraMap)', () => {
  it('hai công cụ không có trong danh sách gửi client', () => {
    const names = mcpToolList({ infraMap: false }).map((t) => t.name)
    for (const n of MCP_MAP_TOOL_NAMES) expect(names).not.toContain(n)
    expect(names.length).toBe(MCP_TOOLS.length - MCP_MAP_TOOL_NAMES.size)
    expect(mcpToolList({ infraMap: true })).toBe(MCP_TOOLS)
  })

  it('gọi thẳng thì trả đúng câu của công cụ lạ — không lộ là tính năng có tồn tại', async () => {
    const run = createMcpToolRunner(backend({ infraMap: undefined }))
    for (const name of ['get_infra_map', 'impact_of']) {
      const res = await run(name, { node_id: 'h-db' }, ctx)
      expect(res.isError).toBe(true)
      expect(res.text).toBe(`Unknown tool: ${name}`)
      expect(res.text).not.toContain('Infrastructure map')
    }
  })
})

describe('impact_of', () => {
  it('tính trên đồ thị ĐẦY ĐỦ (đi qua host ẩn) nhưng chỉ trả node được thấy', async () => {
    const run = createMcpToolRunner(backend())
    const body = JSON.parse((await run('impact_of', { node_id: 'h-db' }, ctx)).text) as { node: string; affected: Array<{ id: string; depth: number }> }
    // web-01 → app-09 (ẩn) → app-03: web-01 bị ảnh hưởng ở độ sâu 2, app-09 không hiện
    expect(body.node).toBe('h-db')
    expect(body.affected).toEqual([{ id: 'h-web', label: 'web-01', type: 'host', depth: 2 }])
  })

  it('node ẩn / không có → cùng một thông báo; node máy lạ dùng được id unknown-N (đánh số theo thứ tự cố định)', async () => {
    const run = createMcpToolRunner(backend())
    const hidden = await run('impact_of', { node_id: 'h-mid' }, ctx)
    const missing = await run('impact_of', { node_id: 'nope' }, ctx)
    expect(hidden.isError).toBe(true)
    expect(hidden.text).toBe(missing.text)
    // unknown-1 = máy lạ app-03 từng nối tới (đã mất); unknown-2 = máy lạ web-01 đang nối
    const u1 = JSON.parse((await run('impact_of', { node_id: 'unknown-1' }, ctx)).text) as { affected: Array<{ id: string }> }
    expect(u1.affected.map((a) => a.id)).toEqual(['h-db', 'h-web'])
    const u2 = JSON.parse((await run('impact_of', { node_id: 'unknown-2' }, ctx)).text) as { affected: Array<{ id: string }> }
    expect(u2.affected.map((a) => a.id)).toEqual(['h-web'])
  })
})
