import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ClusterView, MapCluster, MapClusterLink, MapEdgeTone } from '@infra/shared'
import { useT } from '../../i18n'
import type { MapSelection } from './ClusterMatrix'
import { CellTooltip } from './ClusterTooltip'
import { LANE_KEYS, TONE_COLOR, TONE_MARK, clusterHealth, clusterIcon, clusterName, connScale, linkShort } from './clusterView'
import { STATUS_DOT, type HostStatusEntry } from './mapView'

/**
 * Sơ đồ cụm theo CỘT CỐ ĐỊNH: đường vào → ứng dụng → dữ liệu → bên ngoài, đọc trái sang phải như
 * một request đi qua hệ thống. Mỗi cụm một thẻ, mỗi cặp cụm một đường (đã gộp mọi kết nối máy-máy).
 * Bấm ▾ trên thẻ để xem từng máy bên trong; xem đường từng máy thì sang "Từng máy".
 *
 * Đường vẽ bằng SVG nằm DƯỚI thẻ: đo vị trí thẻ sau khi bố cục xong (ResizeObserver, kể cả khi mở
 * rộng một thẻ làm nó cao lên). Không dùng thư viện bố cục: cột cố định thì vị trí đã biết theo
 * hàng, chỉ cần đo.
 */

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

interface Props {
  view: ClusterView
  visible: ReadonlySet<string>
  statuses: Record<string, HostStatusEntry>
  selection: MapSelection
  hideEnv: MapCluster['env'] | null
  labelOf: (nodeId: string) => string
  onSelect: (sel: MapSelection) => void
  onOpenHost: (nodeId: string) => void
}

const TONES: MapEdgeTone[] = ['ok', 'warn', 'lost', 'down']
/** Phần trên của thẻ mà các đầu đường dàn đều trong đó (thẻ mở rộng thì vẫn neo quanh tiêu đề). */
const ANCHOR_SPAN = 76
/** Nhãn số kết nối cách mép thẻ đích bao xa (khe giữa hai cột rộng 112px, xem .icl-cols). */
const LABEL_GAP = 40

function sameRects(a: Record<string, Rect>, b: Record<string, Rect>): boolean {
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  return ka.every((k) => {
    const x = a[k]
    const y = b[k]
    return y !== undefined && x !== undefined && x.x === y.x && x.y === y.y && x.w === y.w && x.h === y.h
  })
}

function Tile({
  c,
  view,
  statuses,
  selected,
  dim,
  expanded,
  hideEnv,
  labelOf,
  onSelect,
  onToggle,
  onOpenHost
}: {
  c: MapCluster
  view: ClusterView
  statuses: Record<string, HostStatusEntry>
  selected: boolean
  dim: boolean
  expanded: boolean
  hideEnv: MapCluster['env'] | null
  labelOf: (nodeId: string) => string
  onSelect: () => void
  onToggle: () => void
  onOpenHost: (nodeId: string) => void
}) {
  const t = useT()
  const h = clusterHealth(c, statuses)
  const inn = view.internal[c.id]
  const masters = new Set(c.repl?.masters ?? [])
  const replicas = new Set(c.repl?.replicas ?? [])
  const canExpand = c.nodeIds.length > 1 || c.kind === 'hosts'
  return (
    <div
      data-cl-tile={c.id}
      className={`icl-tile ui-tile ${dim ? 'is-dim' : ''}`}
      aria-selected={selected}
      role="button"
      tabIndex={0}
      onClick={(e) => {
        // Nền bấm vào là bỏ chọn: thẻ không được để sự kiện nổi lên tới đó
        e.stopPropagation()
        onSelect()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden className="shrink-0 text-[14px] leading-none">
          {clusterIcon(c)}
        </span>
        <span className="text-content min-w-0 flex-1 truncate text-[12.5px] font-semibold" title={clusterName(c, t)}>
          {clusterName(c, t)}
        </span>
        {c.env !== 'none' && c.env !== hideEnv && <span className={`imx-env imx-env-${c.env}`}>{t(`imap.env.short.${c.env}`)}</span>}
        {c.nodeIds.length > 1 && <span className="icl-count">×{c.nodeIds.length}</span>}
      </div>
      {(c.services.length > 0 || (c.groupName && c.groupName !== c.label)) && (
        <div className="text-muted mt-0.5 truncate text-[11px]">
          {c.services.slice(0, 4).join(' · ')}
          {c.services.length > 0 && c.groupName && c.groupName !== c.label ? ' — ' : ''}
          {c.groupName && c.groupName !== c.label ? c.groupName : ''}
        </div>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px]">
        {c.hostIds.length > 0 && (
          <span className="inline-flex items-center gap-1" title={t('imap.cl.healthTip', { ok: h.ok, warn: h.warn, down: h.down, unknown: h.unknown })}>
            {h.ok > 0 && <span className="bg-success inline-block h-1.5 w-1.5 rounded-full" />}
            {h.ok > 0 && <span className="text-muted">{h.ok}</span>}
            {h.warn > 0 && <span className="bg-warning inline-block h-1.5 w-1.5 rounded-full" />}
            {h.warn > 0 && <span className="text-warning">{h.warn}</span>}
            {h.down > 0 && <span className="bg-danger inline-block h-1.5 w-1.5 rounded-full" />}
            {h.down > 0 && <span className="text-danger">{h.down}</span>}
            {h.unknown > 0 && <span className="bg-edge-strong inline-block h-1.5 w-1.5 rounded-full" />}
            {h.unknown > 0 && <span className="text-muted">{h.unknown}</span>}
          </span>
        )}
        {c.repl && <span className="text-muted">{t('imap.cl.replShort', { m: c.repl.masters.length, r: c.repl.replicas.length })}</span>}
        {inn && inn.edges > 0 && (
          <span className={inn.tone === 'ok' ? 'text-muted' : inn.tone === 'warn' ? 'text-warning' : 'text-danger'} title={t('imap.mx.tipInternal', { n: inn.conns, e: inn.edges })}>
            ↻ {inn.conns > 0 ? linkShort({ conns: inn.conns, kinds: [] }, t) : inn.edges}
            {inn.tone !== 'ok' ? ` ${TONE_MARK[inn.tone]}` : ''}
          </span>
        )}
        {c.unscanned > 0 && <span className="text-subtle">{t('imap.cl.unscanned', { n: c.unscanned })}</span>}
        {c.kind === 'unknown' && c.roles.length > 0 && <span className="text-subtle">{t('imap.cl.undeclared', { n: c.nodeIds.length })}</span>}
        {c.edited && <span className="text-subtle" title={t('imap.cl.editedTip')}>✎</span>}
        <span className="flex-1" />
        {canExpand && (
          <button
            type="button"
            className="icl-expand"
            aria-expanded={expanded}
            onClick={(e) => {
              e.stopPropagation()
              onToggle()
            }}
          >
            {expanded ? '▴' : '▾'} {t('imap.cl.members', { n: c.nodeIds.length })}
          </button>
        )}
      </div>
      {expanded && (
        <ul className="border-edge mt-1.5 space-y-0.5 border-t pt-1.5">
          {c.nodeIds.map((id) => {
            const hostId = id.startsWith('h:') ? id.slice(2) : null
            const st = hostId ? (statuses[hostId]?.status ?? 'unknown') : null
            return (
              <li key={id}>
                <button
                  type="button"
                  className="hover:bg-hover flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left text-[11.5px]"
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenHost(id)
                  }}
                  title={t('imap.cl.openHostTip')}
                >
                  {st && <span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT[st]}`} />}
                  <span className="text-content min-w-0 flex-1 truncate">{labelOf(id)}</span>
                  {masters.has(id) && <span className="icl-role">{t('imap.cl.master')}</span>}
                  {replicas.has(id) && <span className="icl-role is-replica">{t('imap.cl.replica')}</span>}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function ClusterLanes({ view, visible, statuses, selection, hideEnv, labelOf, onSelect, onOpenHost }: Props) {
  const t = useT()
  const clusters = useMemo(() => view.clusters.filter((c) => visible.has(c.id)), [view, visible])
  const lanes = useMemo(
    () => LANE_KEYS.map((lane) => ({ lane, list: clusters.filter((c) => c.lane === lane) })).filter((l) => l.list.length > 0),
    [clusters]
  )
  const links = useMemo(() => view.links.filter((l) => visible.has(l.from) && visible.has(l.to)), [view, visible])
  const maxConns = useMemo(() => Math.max(1, ...links.map((l) => l.conns)), [links])
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [hover, setHover] = useState<{ link: MapClusterLink; x: number; y: number } | null>(null)

  // ── Đo vị trí thẻ ──
  const boxRef = useRef<HTMLDivElement>(null)
  const [rects, setRects] = useState<Record<string, Rect>>({})
  const measure = useCallback(() => {
    const box = boxRef.current
    if (!box) return
    const br = box.getBoundingClientRect()
    const next: Record<string, Rect> = {}
    box.querySelectorAll<HTMLElement>('[data-cl-tile]').forEach((el) => {
      const r = el.getBoundingClientRect()
      next[el.dataset.clTile!] = { x: Math.round(r.left - br.left), y: Math.round(r.top - br.top), w: Math.round(r.width), h: Math.round(r.height) }
    })
    setRects((prev) => (sameRects(prev, next) ? prev : next))
  }, [])
  useLayoutEffect(() => {
    measure()
    const box = boxRef.current
    if (!box || typeof ResizeObserver === 'undefined') return
    let raf = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(measure)
    })
    ro.observe(box)
    box.querySelectorAll('[data-cl-tile]').forEach((el) => ro.observe(el))
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [measure, lanes, expanded])

  // ── Điểm neo: các đường cùng một cạnh thẻ dàn đều theo phần đầu thẻ, xếp theo vị trí đầu kia ──
  const laneIdx = useMemo(() => {
    const m = new Map<string, number>()
    lanes.forEach((l, i) => l.list.forEach((c) => m.set(c.id, i)))
    return m
  }, [lanes])

  const paths = useMemo(() => {
    type End = { link: string; side: 'L' | 'R'; other: number }
    const ends = new Map<string, End[]>() // key: clusterId|side
    const sideOf = (l: MapClusterLink): { s: 'L' | 'R'; e: 'L' | 'R' } => {
      const a = laneIdx.get(l.from) ?? 0
      const b = laneIdx.get(l.to) ?? 0
      if (a < b) return { s: 'R', e: 'L' }
      if (a > b) return { s: 'L', e: 'R' }
      // Cùng cột: vòng ra MÉP TRÁI — khe bên phải là chỗ các đường sang cột sau đi qua
      return { s: 'L', e: 'L' }
    }
    const center = (id: string): number => {
      const r = rects[id]
      return r ? r.y + Math.min(r.h, ANCHOR_SPAN) / 2 : 0
    }
    for (const l of links) {
      if (!rects[l.from] || !rects[l.to]) continue
      const { s, e } = sideOf(l)
      const k1 = `${l.from}|${s}`
      const k2 = `${l.to}|${e}`
      ;(ends.get(k1) ?? ends.set(k1, []).get(k1)!).push({ link: l.id, side: s, other: center(l.to) })
      ;(ends.get(k2) ?? ends.set(k2, []).get(k2)!).push({ link: l.id, side: e, other: center(l.from) })
    }
    const anchorY = new Map<string, number>() // key: linkId|clusterId
    for (const [key, list] of ends) {
      const id = key.slice(0, key.lastIndexOf('|'))
      const r = rects[id]!
      const span = Math.min(r.h, ANCHOR_SPAN)
      list.sort((a, b) => a.other - b.other)
      list.forEach((en, i) => anchorY.set(`${en.link}|${id}`, r.y + (span * (i + 1)) / (list.length + 1)))
    }
    const out: Array<{ link: MapClusterLink; d: string; mx: number; my: number; width: number }> = []
    for (const l of links) {
      const a = rects[l.from]
      const b = rects[l.to]
      if (!a || !b) continue
      const { s, e } = sideOf(l)
      const sx = s === 'R' ? a.x + a.w : a.x
      const ex = e === 'R' ? b.x + b.w : b.x
      const sy = anchorY.get(`${l.id}|${l.from}`) ?? a.y + a.h / 2
      const ey = anchorY.get(`${l.id}|${l.to}`) ?? b.y + b.h / 2
      let c1x: number
      let c2x: number
      if (s === 'L' && e === 'L') {
        const bulge = 40 + Math.min(Math.abs(ey - sy) * 0.12, 16)
        c1x = sx - bulge
        c2x = ex - bulge
      } else {
        const dx = Math.max(36, Math.abs(ex - sx) / 2)
        c1x = s === 'R' ? sx + dx : sx - dx
        c2x = e === 'L' ? ex - dx : ex + dx
      }
      // Chừa chỗ đầu mũi tên: đường dừng trước mép thẻ 6px
      const tip = e === 'L' ? ex - 6 : ex + 6
      // Nhãn số kết nối: đường vòng cùng cột → đỉnh vòng; còn lại → trong KHE ngay trước cụm đích. Đặt
      // ở giữa đường thì đường nhảy cóc qua một cột (ứng dụng → bên ngoài) có nhãn nằm đè lên thẻ của
      // cột ở giữa; sát đích thì đường đã nằm ngang và các nhãn vào cùng một thẻ đã được dàn đều.
      const bez = (tt: number): [number, number] => {
        const u = 1 - tt
        return [u * u * u * sx + 3 * u * u * tt * c1x + 3 * u * tt * tt * c2x + tt * tt * tt * tip, u * u * u * sy + 3 * u * u * tt * sy + 3 * u * tt * tt * ey + tt * tt * tt * ey]
      }
      let mx: number
      let my: number
      if (s === e) [mx, my] = bez(0.5)
      else {
        const want = e === 'L' ? ex - LABEL_GAP : ex + LABEL_GAP
        let best = 0.5
        let bestD = Infinity
        for (let k = 0; k <= 50; k++) {
          const d = Math.abs(bez(k / 50)[0] - want)
          if (d < bestD) {
            bestD = d
            best = k / 50
          }
        }
        ;[mx, my] = bez(best)
      }
      out.push({ link: l, d: `M${sx},${sy} C${c1x},${sy} ${c2x},${ey} ${tip},${ey}`, mx, my, width: 1.25 + 3.25 * connScale(l.conns, maxConns) })
    }
    return out
  }, [links, rects, laneIdx, maxConns])

  const selCluster = selection?.kind === 'cluster' ? selection.id : null
  const selLink = selection?.kind === 'link' ? selection.id : null
  const touching = useMemo(() => {
    if (!selCluster) return null
    const s = new Set<string>([selCluster])
    for (const l of links) {
      if (l.from === selCluster) s.add(l.to)
      if (l.to === selCluster) s.add(l.from)
    }
    return s
  }, [selCluster, links])

  const opacityOf = (l: MapClusterLink): number => {
    if (selLink) return l.id === selLink ? 1 : 0.18
    if (selCluster) return l.from === selCluster || l.to === selCluster ? 1 : 0.12
    return l.tone === 'ok' && !l.crossEnv ? 0.5 : 0.95
  }

  if (clusters.length === 0) {
    return <div className="text-muted flex flex-1 items-center justify-center text-[13px]">{t('imap.mx.emptyBody')}</div>
  }

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto" onClick={() => onSelect(null)}>
      <div ref={boxRef} className="icl-box">
        {/* 1×1 + overflow visible: SVG không tự góp kích thước vào vùng cuộn (đo theo scrollWidth thì
            thanh cuộn hiện ra → vùng hẹp lại → SVG lại tràn → thanh cuộn kia hiện: vòng lặp) */}
        <svg className="icl-svg" width={1} height={1} aria-hidden>
          <defs>
            {TONES.map((tn) => (
              <marker key={tn} id={`icl-arrow-${tn}`} viewBox="0 0 10 10" refX="2" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                <path d="M0,0 L10,5 L0,10 z" style={{ fill: TONE_COLOR[tn] }} />
              </marker>
            ))}
            <marker id="icl-arrow-cross" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" style={{ fill: 'var(--color-warning)' }} />
            </marker>
          </defs>
          {paths.map((p) => {
            const color = p.link.crossEnv && p.link.tone === 'ok' ? 'var(--color-warning)' : TONE_COLOR[p.link.tone]
            return (
              <path
                key={p.link.id}
                d={p.d}
                fill="none"
                style={{ stroke: color }}
                strokeWidth={p.link.id === selLink ? p.width + 1 : p.width}
                strokeOpacity={opacityOf(p.link)}
                strokeDasharray={p.link.tone === 'lost' || p.link.crossEnv ? '6 4' : p.link.conns === 0 ? '2 4' : undefined}
                strokeLinecap="round"
                markerEnd={`url(#icl-arrow-${p.link.crossEnv && p.link.tone === 'ok' ? 'cross' : p.link.tone})`}
              />
            )
          })}
        </svg>

        <div className="icl-cols">
          {lanes.map(({ lane, list }) => {
            let lastEnv: string | null = null
            return (
              <div key={lane} className="icl-col">
                <div className="icl-col-head">
                  {t(`imap.lane.${lane}`)} <span className="text-subtle">· {list.length}</span>
                </div>
                {list.map((c) => {
                  // Chỉ chia khi cột có lẫn production và staging; Internet / URL (không môi trường) không cần nhãn
                  const divider = c.env !== 'none' && c.env !== lastEnv && list.some((x) => x.env !== c.env && x.env !== 'none')
                  lastEnv = c.env
                  return (
                    <div key={c.id}>
                      {divider && <div className="icl-env-div">{t(`imap.env.${c.env}`)}</div>}
                      <Tile
                        c={c}
                        view={view}
                        statuses={statuses}
                        selected={selCluster === c.id}
                        dim={touching !== null && !touching.has(c.id)}
                        expanded={expanded.has(c.id)}
                        hideEnv={hideEnv}
                        labelOf={labelOf}
                        onSelect={() => onSelect(selCluster === c.id ? null : { kind: 'cluster', id: c.id })}
                        onToggle={() =>
                          setExpanded((prev) => {
                            const next = new Set(prev)
                            if (next.has(c.id)) next.delete(c.id)
                            else next.add(c.id)
                            return next
                          })
                        }
                        onOpenHost={onOpenHost}
                      />
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>

        {/* Nhãn số kết nối trên đường: HTML để chữ sắc và bấm được */}
        {paths.map((p) => (
          <button
            key={p.link.id}
            type="button"
            className={`icl-pill tone-${p.link.tone} ${p.link.crossEnv ? 'is-cross' : ''}`}
            style={{ left: p.mx, top: p.my, opacity: Math.max(0.35, opacityOf(p.link)) }}
            aria-pressed={selLink === p.link.id}
            onClick={(e) => {
              e.stopPropagation()
              onSelect(selLink === p.link.id ? null : { kind: 'link', id: p.link.id })
            }}
            onMouseMove={(e) => setHover({ link: p.link, x: e.clientX, y: e.clientY })}
            onMouseLeave={() => setHover(null)}
          >
            {p.link.crossEnv && <span className="text-warning">⇄ </span>}
            {linkShort(p.link, t)}
            {p.link.tone !== 'ok' && <span className={p.link.tone === 'warn' ? 'text-warning' : 'text-danger'}> {TONE_MARK[p.link.tone]}</span>}
          </button>
        ))}
      </div>

      {hover && (
        <CellTooltip
          x={hover.x}
          y={hover.y}
          link={hover.link}
          from={view.clusters.find((c) => c.id === hover.link.from) ?? null}
          to={view.clusters.find((c) => c.id === hover.link.to) ?? null}
          internal={null}
        />
      )}
    </div>
  )
}
