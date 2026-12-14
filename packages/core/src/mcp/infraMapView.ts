import type { InfraGraph, MapEdge, MapEdgeTone, MapNode, MapStatus } from '@infra/shared'
import { impactOf, mapEdgeTone } from '@infra/shared'

/**
 * Sơ đồ hạ tầng nhìn từ phía AI (tool `get_infra_map` / `impact_of`). Hàm thuần: main đưa đồ thị
 * đầy đủ vào, ở đây quyết định AI được thấy gì.
 *
 * Bất biến (cùng bộ với các tool MCP khác):
 *  · chỉ host ĐƯỢC CHIA SẺ mới hiện; host khác biến mất hẳn (không có cả "một host bị ẩn"), nhưng
 *    vùng ảnh hưởng vẫn tính trên đồ thị đầy đủ — DB ẩn hỏng thì web được chia sẻ vẫn hiện là bị ảnh hưởng;
 *  · không có địa chỉ: máy lạ là `unknown-1`, dịch vụ ngoài chỉ có tên service, Internet không có IP client;
 *  · không có đường SSH / tunnel: đó là đường của người quản trị, không phải phụ thuộc của service.
 */

export interface McpInfraMapData {
  graph: InfraGraph
  /** Trạng thái theo hostId (Monitoring). Không có = unknown. */
  statuses: Record<string, MapStatus>
}

export interface McpMapNode {
  id: string
  type: 'host' | 'internet' | 'external' | 'unknown' | 'check' | 'custom'
  label: string
  status?: MapStatus
  services?: Array<{ name: string; port: number; clients: number }>
}

export interface McpMapEdge {
  from: string
  to: string
  kind: 'connection' | 'drawn' | 'replication' | 'url-check'
  service: string | null
  port: number | null
  connections?: number
  /** lost = kết nối ổn định đã mất; no-answer = SYN-SENT; close-wait = socket không được đóng; target-down = đầu kia đang mất Monitoring. */
  problem?: 'lost' | 'no-answer' | 'close-wait' | 'target-down'
  lost_since?: string
  bytes_per_second?: { from_to: number; to_from: number }
  label?: string
}

const KIND: Partial<Record<MapEdge['kind'], McpMapEdge['kind']>> = { conn: 'connection', manual: 'drawn', repl: 'replication', check: 'url-check' }

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g

export interface McpMapProjection {
  nodes: McpMapNode[]
  edges: McpMapEdge[]
  /** id nội bộ → id cho AI (chỉ node được thấy). */
  toPublic: Map<string, string>
  /** id cho AI → id nội bộ. */
  toInternal: Map<string, string>
}

/** Chiếu đồ thị đầy đủ thành phần AI được thấy. `shared` = hostId → nhãn của host được chia sẻ. */
export function projectInfraMap(data: McpInfraMapData, shared: ReadonlyMap<string, string>, hostnames: readonly string[]): McpMapProjection {
  const { graph, statuses } = data
  const scrub = (text: string): string => {
    let out = text
    for (const h of [...hostnames].sort((a, b) => b.length - a.length)) if (h.length >= 4) out = out.replaceAll(h, '[address]')
    return out.replaceAll(IPV4, '[address]')
  }
  const statusOf = (nodeId: string): MapStatus => {
    const n = graph.nodes.find((x) => x.id === nodeId)
    return n?.hostId ? (statuses[n.hostId] ?? 'unknown') : 'unknown'
  }

  const visibleHost = (n: MapNode): boolean => n.kind === 'host' && n.hostId !== null && shared.has(n.hostId)
  const depEdges = graph.edges.filter((e) => KIND[e.kind] !== undefined)
  const hostVisible = new Set(graph.nodes.filter(visibleHost).map((n) => n.id))
  // Node không phải host: hiện khi nối trực tiếp với một host được thấy
  const touching = new Set<string>()
  for (const e of depEdges) {
    if (hostVisible.has(e.from)) touching.add(e.to)
    if (hostVisible.has(e.to)) touching.add(e.from)
  }

  const toPublic = new Map<string, string>()
  const nodes: McpMapNode[] = []
  let unknownN = 0
  for (const n of [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id))) {
    if (n.kind === 'host') {
      if (!visibleHost(n)) continue
      const id = n.hostId!
      toPublic.set(n.id, id)
      nodes.push({
        id,
        type: 'host',
        label: shared.get(id) ?? n.label,
        status: statuses[id] ?? 'unknown',
        services: n.services.map((s) => ({ name: s.name, port: s.port, clients: s.clients }))
      })
      continue
    }
    if (!touching.has(n.id)) continue
    let id: string
    let label: string
    if (n.kind === 'internet') {
      id = 'internet'
      label = 'Internet clients'
    } else if (n.kind === 'external') {
      id = `external-${n.id.slice(4)}`
      label = `${n.label} (services outside your network)`
    } else if (n.kind === 'unknown') {
      unknownN += 1
      id = `unknown-${unknownN}`
      label = 'a machine that is not in the host list'
    } else if (n.kind === 'check') {
      id = `check-${n.id.slice(4)}`
      label = n.address && n.label === n.address ? 'URL check' : scrub(n.label)
    } else {
      id = `custom-${n.id.slice(2)}`
      label = scrub(n.label)
    }
    toPublic.set(n.id, id)
    nodes.push({ id, type: n.kind, label })
  }

  const edges: McpMapEdge[] = []
  for (const e of depEdges) {
    const from = toPublic.get(e.from)
    const to = toPublic.get(e.to)
    if (!from || !to) continue
    const tone: MapEdgeTone = mapEdgeTone({ synSent: e.synSent, closeWait: e.closeWait, lostAt: e.lostAt ?? null }, statusOf(e.to))
    const out: McpMapEdge = { from, to, kind: KIND[e.kind]!, service: e.service, port: e.port }
    if (e.kind === 'conn') out.connections = e.conns
    if (tone === 'down') out.problem = 'target-down'
    else if (tone === 'lost') {
      out.problem = 'lost'
      out.lost_since = new Date(e.lostAt!).toISOString()
    } else if (tone === 'warn') out.problem = e.synSent > 0 ? 'no-answer' : 'close-wait'
    if (typeof e.txBps === 'number' && typeof e.rxBps === 'number') out.bytes_per_second = { from_to: e.txBps, to_from: e.rxBps }
    if (e.label) out.label = scrub(e.label)
    edges.push(out)
  }
  const toInternal = new Map([...toPublic.entries()].map(([k, v]) => [v, k]))
  return { nodes, edges, toPublic, toInternal }
}

export interface McpImpact {
  node: string
  label: string
  /** Node được thấy bị ảnh hưởng, gần nhất trước (depth 1 = gọi thẳng vào node hỏng). */
  affected: Array<{ id: string; label: string; type: McpMapNode['type']; depth: number }>
}

/** Vùng ảnh hưởng khi `publicId` hỏng, tính trên đồ thị ĐẦY ĐỦ rồi chỉ trả node được thấy. null = không có node đó. */
export function mcpImpactOf(data: McpInfraMapData, projection: McpMapProjection, publicId: string): McpImpact | null {
  const internal = projection.toInternal.get(publicId)
  if (!internal) return null
  const byPublic = new Map(projection.nodes.map((n) => [n.id, n]))
  const r = impactOf(data.graph, [internal])
  const affected = [...r.nodes.entries()]
    .map(([id, depth]) => ({ pub: projection.toPublic.get(id), depth }))
    .filter((x): x is { pub: string; depth: number } => x.pub !== undefined)
    .map(({ pub, depth }) => ({ id: pub, label: byPublic.get(pub)!.label, type: byPublic.get(pub)!.type, depth }))
    .sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))
  return { node: publicId, label: byPublic.get(publicId)!.label, affected }
}
