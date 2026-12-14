import { createContext, memo, useContext, useEffect, useRef, useState } from 'react'
import { BaseEdge, Handle, Position, getBezierPath, type Edge, type EdgeProps, type Node, type NodeProps } from '@xyflow/react'
import type { MapEdge, MapEdgeTone, MapNode } from '@infra/shared'
import { useMonitorStore } from '../../stores/monitor'
import { useT } from '../../i18n'
import { CUSTOM_ICON, NODE_ICON, STATUS_DOT, fmtKbps, routeEdge, type HostStatusEntry, type ImpactMark, type Side } from './mapView'

/**
 * Node + đường của sơ đồ hạ tầng. Node host TỰ đọc số đo của host mình từ store Monitoring (có
 * điều tiết 5 giây) thay vì nhận qua `data`: nếu số đo đi qua `data` thì mỗi mẫu 3 giây của MỘT
 * host làm dựng lại TOÀN BỘ danh sách node (docs/infra-map.md mục 5, cam kết 3).
 */

/** Tab sơ đồ đang hiện? Ẩn thì node không nghe store nữa → không vẽ lại gì. */
export const MapActiveContext = createContext(true)

export interface MapNodeData extends Record<string, unknown> {
  node: MapNode
  status: HostStatusEntry | null
  impact: ImpactMark
  simulated: boolean
  outside: boolean
  dim: boolean
  groupColor: string | null
}
export type MapFlowNode = Node<MapNodeData, 'host' | 'other'>

export interface MapEdgeData extends Record<string, unknown> {
  edge: MapEdge
  tone: MapEdgeTone
  inImpact: boolean
  text: string | null
  /** Cao của node nguồn / đích, để đổi cạnh nối khi đích nằm trên nguồn. */
  sh: number
  th: number
}
export type MapFlowEdge = Edge<MapEdgeData, 'map'>

/** Giữ giá trị mới nhất nhưng chỉ phát ra tối đa mỗi `ms` một lần. */
function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value)
  const last = useRef(0)
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const now = Date.now()
    const wait = last.current + ms - now
    if (wait <= 0) {
      last.current = now
      setShown(value)
      return
    }
    if (pending.current) clearTimeout(pending.current)
    pending.current = setTimeout(() => {
      last.current = Date.now()
      pending.current = null
      setShown(value)
    }, wait)
    return () => {
      if (pending.current) clearTimeout(pending.current)
      pending.current = null
    }
  }, [value, ms])
  return shown
}

function ringClass(impact: ImpactMark, simulated: boolean): string {
  if (impact === 'failed') return simulated ? 'outline-2 outline-dashed outline-offset-2 outline-danger' : 'ring-2 ring-danger'
  if (impact === 'direct') return 'ring-2 ring-warning'
  if (impact === 'indirect') return 'ring-1 ring-warning/70'
  return ''
}

const handleClass = '!h-2 !w-2 !border-edge-strong !bg-panel'

const HostNode = memo(function HostNode({ data, selected }: NodeProps<MapFlowNode>) {
  const t = useT()
  const active = useContext(MapActiveContext)
  const { node, status, impact, simulated, outside, dim, groupColor } = data
  const hostId = node.hostId ?? ''
  const raw = useMonitorStore((s) => (active ? (s.data[hostId]?.sample ?? null) : null))
  const sample = useThrottled(raw, 5000)
  const st = status?.status ?? 'unknown'
  const reason = status?.reason ?? 'none'
  const shownServices = node.services.slice(0, 3)
  const more = node.services.length - shownServices.length
  const hasNew = node.services.some((s) => s.isNew)

  let line: string
  if (reason === 'monitor' && sample?.ok) {
    const pct = (v: number | null): string => (v === null ? '–' : `${Math.round(v)}%`)
    line = `CPU ${pct(sample.cpuPct)} · RAM ${pct(sample.memUsedPct)} · ↓${fmtKbps(sample.netRxKbps)} ↑${fmtKbps(sample.netTxKbps)}`
  } else if (reason === 'none' && node.scanError) line = t('imap.st.scanError')
  else line = t(`imap.st.${reason}`)

  return (
    <div
      className={`bg-elevated relative flex h-full w-full flex-col justify-between rounded-lg border px-2.5 py-2 shadow-sm transition-opacity ${
        selected ? 'border-accent shadow-md' : 'border-edge-strong'
      } ${ringClass(impact, simulated)} ${dim ? 'opacity-40' : ''}`}
      style={groupColor ? { borderLeft: `3px solid ${groupColor}` } : undefined}
    >
      <Handle type="target" position={Position.Top} className={handleClass} />
      <div className="flex min-w-0 items-center gap-1.5">
        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${STATUS_DOT[st]}`} />
        <span className="text-content min-w-0 flex-1 truncate text-[13px] font-medium" title={node.label}>
          {node.label}
        </span>
        {hasNew && <span className="bg-accent/15 text-accent shrink-0 rounded px-1 text-[9px] font-semibold">{t('imap.new')}</span>}
        {outside && (
          <span className="text-muted shrink-0 text-[10px]" title={t('imap.outsideTip')}>
            ↗
          </span>
        )}
      </div>
      <div className={`truncate text-[11px] ${st === 'down' ? 'text-danger' : 'text-muted'}`}>{line}</div>
      <div className="flex min-w-0 items-center gap-1 overflow-hidden">
        {shownServices.map((s) => (
          <span
            key={s.port}
            className={`border-edge text-content shrink-0 truncate rounded border px-1 text-[10px] ${s.isNew ? 'border-accent/60' : ''}`}
            title={`${s.name}${s.guessed ? ` (${t('imap.guessed')})` : ''} :${s.port} · ${t('imap.clients', { n: s.clients })}`}
          >
            {s.name}
            {s.guessed ? '?' : ''}
            {s.clients > 0 && <span className="text-muted"> ·{s.clients}</span>}
          </span>
        ))}
        {more > 0 && <span className="text-muted shrink-0 text-[10px]">+{more}</span>}
        {node.services.length === 0 && <span className="text-muted/70 truncate text-[10px]">{node.scanAt ? t('imap.noServices') : t('imap.notScanned')}</span>}
      </div>
      <Handle type="source" position={Position.Bottom} className={handleClass} />
    </div>
  )
})

const OtherNode = memo(function OtherNode({ data, selected }: NodeProps<MapFlowNode>) {
  const t = useT()
  const { node, impact, simulated, dim } = data
  const icon = node.kind === 'custom' ? (CUSTOM_ICON[node.customKind ?? 'other'] ?? '🧩') : NODE_ICON[node.kind]
  let sub: string
  if (node.kind === 'internet' || node.kind === 'external') {
    const conns = node.peers.reduce((s, p) => s + p.count, 0)
    sub = t(node.kind === 'internet' ? 'imap.sub.internet' : 'imap.sub.external', { ips: node.peers.length, n: conns })
  } else if (node.kind === 'unknown') sub = t('imap.sub.unknown')
  else if (node.kind === 'custom') sub = t(`imap.kind.${node.customKind ?? 'other'}`)
  else sub = node.address ?? ''
  return (
    <div
      className={`bg-elevated relative flex h-full w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 ${
        node.kind === 'unknown' ? 'border-dashed' : ''
      } ${selected ? 'border-accent' : 'border-edge-strong'} ${ringClass(impact, simulated)} ${dim ? 'opacity-40' : ''}`}
    >
      <Handle type="target" position={Position.Top} className={handleClass} />
      <span className="shrink-0 text-lg leading-none">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-content truncate text-[12px] font-medium" title={node.label}>
          {node.label}
        </div>
        <div className="text-muted truncate text-[10px]">{sub}</div>
      </div>
      <Handle type="source" position={Position.Bottom} className={handleClass} />
    </div>
  )
})

export const NODE_TYPES = { host: HostNode, other: OtherNode }

const SIDE_POS: Record<Side, Position> = { top: Position.Top, bottom: Position.Bottom, left: Position.Left, right: Position.Right }

const MapEdgeView = memo(function MapEdgeView(props: EdgeProps<MapFlowEdge>) {
  const { id, sourceX, sourceY, targetX, targetY, data, style, markerEnd, selected } = props
  const r = routeEdge(sourceX, sourceY, targetX, targetY, data?.sh ?? 0, data?.th ?? 0)
  const [path, labelX, labelY] = getBezierPath({
    sourceX: r.sx,
    sourceY: r.sy,
    sourcePosition: SIDE_POS[r.sSide],
    targetX: r.tx,
    targetY: r.ty,
    targetPosition: SIDE_POS[r.tSide]
  })
  const text = data?.text ?? null
  return (
    <BaseEdge
      id={id}
      path={path}
      style={selected ? { ...style, strokeWidth: Math.max(Number(style?.strokeWidth ?? 1.5), 2.5) } : style}
      markerEnd={markerEnd}
      label={text ?? undefined}
      labelX={labelX}
      labelY={labelY}
      labelStyle={{ fontSize: 10, fill: 'var(--color-content)' }}
      labelShowBg
      labelBgStyle={{ fill: 'var(--color-panel)', fillOpacity: 0.9 }}
      labelBgPadding={[4, 2]}
      labelBgBorderRadius={3}
      interactionWidth={14}
    />
  )
})

export const EDGE_TYPES = { map: MapEdgeView }
