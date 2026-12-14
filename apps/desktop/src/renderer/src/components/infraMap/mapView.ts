import type { CSSProperties } from 'react'
import type { MapEdge, MapEdgeTone, MapNode, MapStatus, MapStatusReason } from '@infra/shared'

/**
 * Phần trình bày của sơ đồ hạ tầng: kích thước node, màu, kiểu đường. Kích thước CỐ ĐỊNH để hàm
 * bố cục (`layoutInfraMap`) và React Flow cùng biết node to bao nhiêu mà không phải đo DOM.
 */

export const NODE_W = 232
export const HOST_H = 92
export const OTHER_H = 58

export const nodeSize = (node: Pick<MapNode, 'kind'>): { width: number; height: number } =>
  node.kind === 'host' ? { width: NODE_W, height: HOST_H } : { width: NODE_W, height: OTHER_H }

/** Dưới mức zoom này chữ trên đường không đọc được nữa → ẩn đi cho đỡ rối. */
export const FAR_ZOOM = 0.55

/** Đường chảy bao lâu sau khi có thay đổi cần chú ý, rồi đứng yên (chảy liên tục tốn CPU/GPU, xem docs). */
export const FLOW_MS = 4000

/** Quá số này thì tắt hết hiệu ứng chảy (animation `stroke-dashoffset` không lên GPU, vẽ lại mỗi khung hình). */
export const MAX_ANIMATED_EDGES = 30

/** Sơ đồ lớn hơn mức này thì gợi ý chọn một nhóm. */
export const LARGE_MAP_NODES = 150

export const AUTO_RESCAN_MS = 120_000

export type ImpactMark = 'failed' | 'direct' | 'indirect' | null

export interface HostStatusEntry {
  status: MapStatus
  reason: MapStatusReason
}

export const STATUS_DOT: Record<MapStatus, string> = {
  ok: 'bg-success',
  warn: 'bg-warning',
  crit: 'bg-danger',
  down: 'bg-danger',
  unknown: 'bg-edge-strong'
}

/** Màu chấm trạng thái dạng biến CSS — cho ảnh SVG xuất ra (phân giải lúc xuất). */
export const STATUS_COLOR: Record<MapStatus, string> = {
  ok: 'var(--color-success)',
  warn: 'var(--color-warning)',
  crit: 'var(--color-danger)',
  down: 'var(--color-danger)',
  unknown: 'var(--color-edge-strong)'
}

export const NODE_ICON: Record<MapNode['kind'], string> = {
  host: '🖥️',
  unknown: '❔',
  internet: '🌍',
  external: '☁️',
  custom: '🧩',
  check: '🌐'
}

export const CUSTOM_ICON: Record<string, string> = {
  lb: '⚖️',
  cdn: '🛰️',
  firewall: '🛡️',
  external: '☁️',
  other: '🧩'
}

const TONE_COLOR: Record<MapEdgeTone, string> = {
  ok: 'var(--color-accent)',
  warn: 'var(--color-warning)',
  down: 'var(--color-danger)',
  lost: 'var(--color-danger)'
}

/** Độ dày đường kết nối theo số kết nối: log để một pool 500 kết nối không thành cái cột. */
export function connWidth(conns: number): number {
  return 1.2 + Math.min(4, Math.log2(1 + Math.max(0, conns))) * 0.7
}

export function edgeStyle(edge: MapEdge, tone: MapEdgeTone, inImpact: boolean, dim: boolean): CSSProperties {
  const base: CSSProperties = { opacity: dim ? 0.25 : 1 }
  // Kết nối đã mất thắng màu vùng ảnh hưởng: chính nó là chỗ hỏng, phải nhận ra ngay là nét đứt đỏ
  if (edge.kind === 'conn' && tone === 'lost') return { ...base, stroke: TONE_COLOR.lost, strokeWidth: inImpact ? 2.6 : 2, strokeDasharray: '6 5' }
  if (inImpact) return { ...base, stroke: 'var(--color-warning)', strokeWidth: 2.6 }
  switch (edge.kind) {
    case 'conn':
      return { ...base, stroke: TONE_COLOR[tone], strokeWidth: connWidth(edge.conns), strokeOpacity: tone === 'ok' ? 0.7 : 1 }
    case 'manual':
      return { ...base, stroke: tone === 'ok' ? 'var(--color-muted)' : TONE_COLOR[tone], strokeWidth: 1.6, strokeDasharray: '2 5' }
    case 'repl':
      return { ...base, stroke: tone === 'ok' ? 'var(--color-success)' : TONE_COLOR[tone], strokeWidth: 1.8, strokeDasharray: '7 4' }
    case 'check':
      return { ...base, stroke: tone === 'ok' ? 'var(--color-accent)' : TONE_COLOR[tone], strokeWidth: 1.4, strokeDasharray: '7 4', strokeOpacity: 0.7 }
    default:
      // jump / tunnel: đường của người quản trị — mờ để không lấn kết nối thật
      return { ...base, stroke: 'var(--color-edge-strong)', strokeWidth: 1, strokeDasharray: '3 6', opacity: dim ? 0.15 : 0.6 }
  }
}

/** Chữ trên đường: service + số kết nối; jump không có chữ (đã đủ rõ bằng kiểu nét). */
export function edgeText(edge: MapEdge): string | null {
  if (edge.kind === 'jump') return null
  if (edge.kind === 'conn') {
    const svc = edge.service ?? (edge.port !== null ? `:${edge.port}` : '')
    if (edge.lostAt && edge.conns === 0) return `✕ ${svc}`
    const parts = [`${svc}${edge.conns > 0 ? ` ×${edge.conns}` : ''}`]
    if (edge.synSent > 0) parts.push(`⏳${edge.synSent}`)
    const bps = edgeBps(edge)
    if (bps !== null && bps >= TRAFFIC_LABEL_MIN_BPS) parts.push(`· ${fmtBytesRate(bps)}`)
    return parts.join(' ')
  }
  if (edge.kind === 'tunnel') return edge.label ? `⇄ ${edge.label}` : '⇄'
  return edge.label ?? edge.service ?? null
}

/** Dưới mức này không ghi lưu lượng lên đường (kết nối nhàn rỗi, keepalive) — đỡ rối chữ. */
export const TRAFFIC_LABEL_MIN_BPS = 1024

/** Tổng byte/giây hai chiều của một đường, null khi chưa đo được. */
export function edgeBps(edge: Pick<MapEdge, 'txBps' | 'rxBps'>): number | null {
  const tx = edge.txBps ?? null
  const rx = edge.rxBps ?? null
  if (tx === null && rx === null) return null
  return (tx ?? 0) + (rx ?? 0)
}

/** Byte/giây gọn: 850 B/s, 12 kB/s, 3.4 MB/s (thập phân, khớp cách ghi của ss/iftop). */
export function fmtBytesRate(bps: number): string {
  if (bps < 1000) return `${Math.round(bps)} B/s`
  if (bps < 1_000_000) return `${(bps / 1000).toFixed(bps < 10_000 ? 1 : 0)} kB/s`
  return `${(bps / 1_000_000).toFixed(bps < 10_000_000 ? 1 : 0)} MB/s`
}

/** Mbps/kbps gọn cho dòng số liệu trên node. */
export function fmtKbps(kbps: number | null): string {
  if (kbps === null) return '–'
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(kbps >= 10_000 ? 0 : 1)}M`
  return `${Math.round(kbps)}k`
}

export type Side = 'top' | 'bottom' | 'left' | 'right'

/**
 * Chọn cạnh node để nối. React Flow đưa toạ độ handle cố định (dưới nguồn → trên đích); đích nằm
 * TRÊN nguồn (replication master ở trên, tunnel từ gate nằm dưới) thì đường bezier từ đáy vòng lên
 * đỉnh cắt ngang qua cả hai node. Hàm này đổi sang đỉnh nguồn → đáy đích, hoặc nối hai bên khi hai
 * node cùng hàng. `sx,sy` = handle dưới của nguồn, `tx,ty` = handle trên của đích.
 */
export function routeEdge(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  sh: number,
  th: number,
  w = NODE_W
): { sx: number; sy: number; tx: number; ty: number; sSide: Side; tSide: Side } {
  const srcTop = sy - sh
  const tgtBottom = ty + th
  if (ty >= sy + 4) return { sx, sy, tx, ty, sSide: 'bottom', tSide: 'top' }
  if (tgtBottom <= srcTop - 4) return { sx, sy: srcTop, tx, ty: tgtBottom, sSide: 'top', tSide: 'bottom' }
  const right = tx >= sx
  return {
    sx: sx + (right ? w / 2 : -w / 2),
    sy: srcTop + sh / 2,
    tx: tx + (right ? -w / 2 : w / 2),
    ty: ty + th / 2,
    sSide: right ? 'right' : 'left',
    tSide: right ? 'left' : 'right'
  }
}
