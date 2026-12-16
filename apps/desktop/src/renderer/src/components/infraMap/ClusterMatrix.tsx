import { Fragment, useMemo, useState } from 'react'
import { clusterMatrix, type ClusterView, type MapCluster, type MapClusterLink, type MapLane } from '@infra/shared'
import { useT } from '../../i18n'
import { CellTooltip } from './ClusterTooltip'
import { LANE_KEYS, TONE_MARK, cellBackground, clusterHealth, clusterIcon, clusterName, linkShort } from './clusterView'
import type { HostStatusEntry } from './mapView'

/**
 * Ma trận cụm: hàng = cụm GỌI, cột = cụm ĐƯỢC GỌI, ô = số kết nối giữa hai cụm. Đây là khung mở ra
 * đầu tiên: 30 máy nối chéo nhau vẽ thành đường là một búi dây, còn ma trận thì mỗi cặp cụm đúng một
 * ô, không bao giờ chồng lên nhau, đọc theo hàng là "cụm này phụ thuộc ai", theo cột là "ai phụ
 * thuộc cụm này".
 *
 * Màu: độ đậm một màu (màu nhấn) = nhiều / ít kết nối; vấn đề luôn đi kèm DẤU (▲ ✕ ⇄), không để màu
 * nói một mình. Đường chéo = kết nối nội bộ của cụm (replication, ES nói chuyện với nhau).
 */

export type MapSelection = { kind: 'cluster'; id: string } | { kind: 'link'; id: string } | null

interface Props {
  view: ClusterView
  visible: ReadonlySet<string>
  statuses: Record<string, HostStatusEntry>
  selection: MapSelection
  /** Môi trường đang lọc: cụm của nó không cần nhãn môi trường. */
  hideEnv: MapCluster['env'] | null
  onSelect: (sel: MapSelection) => void
}

function laneRuns(list: readonly MapCluster[]): Array<{ lane: MapLane; count: number }> {
  const out: Array<{ lane: MapLane; count: number }> = []
  for (const c of list) {
    const last = out[out.length - 1]
    if (last && last.lane === c.lane) last.count += 1
    else out.push({ lane: c.lane, count: 1 })
  }
  return out
}

function EnvChip({ env }: { env: MapCluster['env'] }) {
  const t = useT()
  if (env === 'none') return null
  return <span className={`imx-env imx-env-${env}`}>{t(`imap.env.short.${env}`)}</span>
}

function HealthDots({ c, statuses }: { c: MapCluster; statuses: Record<string, HostStatusEntry> }) {
  const t = useT()
  if (c.hostIds.length === 0) {
    // Cụm IP chưa khai báo: nói rõ đây là địa chỉ, không phải máy đã quản lý
    if (c.kind !== 'unknown' || c.roles.length === 0) return null
    return <span className="text-subtle">{t('imap.cl.undeclared', { n: c.nodeIds.length })}</span>
  }
  const h = clusterHealth(c, statuses)
  return (
    <span className="inline-flex items-center gap-1.5" title={t('imap.cl.healthTip', { ok: h.ok, warn: h.warn, down: h.down, unknown: h.unknown })}>
      {h.down > 0 && (
        <span className="text-danger inline-flex items-center gap-0.5">
          <span className="bg-danger inline-block h-1.5 w-1.5 rounded-full" />
          {h.down}
        </span>
      )}
      {h.warn > 0 && (
        <span className="text-warning inline-flex items-center gap-0.5">
          <span className="bg-warning inline-block h-1.5 w-1.5 rounded-full" />
          {h.warn}
        </span>
      )}
      <span className="text-muted">{t('imap.cl.hosts', { n: c.hostIds.length })}</span>
    </span>
  )
}

export function ClusterMatrix({ view, visible, statuses, selection, hideEnv, onSelect }: Props) {
  const t = useT()
  const m = useMemo(() => clusterMatrix(view, visible), [view, visible])
  const [hover, setHover] = useState<{ link: MapClusterLink | null; internal: string | null; x: number; y: number } | null>(null)
  const byId = useMemo(() => new Map(view.clusters.map((c) => [c.id, c])), [view])
  const selCluster = selection?.kind === 'cluster' ? selection.id : null
  const selLink = selection?.kind === 'link' ? selection.id : null
  const maxInternal = useMemo(() => Math.max(m.maxConns, ...Object.values(view.internal).map((i) => i.conns)), [m.maxConns, view.internal])

  if (m.rows.length === 0) {
    return (
      <div className="text-muted flex flex-1 items-center justify-center p-8 text-center text-[13px]">
        <div className="max-w-md">
          <div className="text-content mb-1 font-medium">{t('imap.mx.emptyTitle')}</div>
          {t('imap.mx.emptyBody')}
        </div>
      </div>
    )
  }

  const header = (c: MapCluster, axis: 'row' | 'col') => (
    <button
      type="button"
      className={`imx-head imx-head-${axis}`}
      aria-pressed={selCluster === c.id}
      onClick={() => onSelect(selCluster === c.id ? null : { kind: 'cluster', id: c.id })}
      title={clusterName(c, t) + (c.groupName && c.groupName !== c.label ? ` · ${c.groupName}` : '')}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden className="shrink-0 text-[13px] leading-none">
          {clusterIcon(c)}
        </span>
        <span className="imx-name">{clusterName(c, t)}</span>
        {axis === 'row' && c.env !== hideEnv && <EnvChip env={c.env} />}
      </span>
      <span className="imx-sub">
        {/* Cột hẹp: nhãn môi trường xuống dòng phụ để tên cụm còn đủ chỗ */}
        {axis === 'col' && c.env !== hideEnv && <EnvChip env={c.env} />}
        <HealthDots c={c} statuses={statuses} />
        {/* Ô tiêu đề cột hẹp: dòng replication chỉ hiện ở tiêu đề hàng, xuống dòng trong cột thì vỡ */}
        {c.repl && axis === 'row' && <span className="text-muted">· {t('imap.cl.replShort', { m: c.repl.masters.length, r: c.repl.replicas.length })}</span>}
      </span>
    </button>
  )

  const colRuns = laneRuns(m.cols)

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="imx-scroll min-h-0 flex-1 overflow-auto p-3" onMouseLeave={() => setHover(null)}>
        <table className="imx">
          <thead>
            <tr>
              <th className="imx-corner" rowSpan={2}>
                <div className="text-muted text-[10px] leading-tight">
                  <div>{t('imap.mx.cornerCols')} →</div>
                  <div>{t('imap.mx.cornerRows')} ↓</div>
                </div>
              </th>
              {colRuns.map((r, i) => (
                <th key={i} colSpan={r.count} className="imx-lane-col">
                  {t(`imap.lane.${r.lane}`)}
                </th>
              ))}
            </tr>
            <tr>
              {m.cols.map((c) => (
                <th key={c.id} className={`imx-colh ${selCluster === c.id ? 'is-sel' : ''}`}>
                  {header(c, 'col')}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {LANE_KEYS.map((lane) => {
              const rows = m.rows.filter((r) => r.lane === lane)
              if (rows.length === 0) return null
              return (
                <Fragment key={lane}>
                  <tr>
                    <th className="imx-lane-row" colSpan={m.cols.length + 1}>
                      <span>{t(`imap.lane.${lane}`)}</span>
                    </th>
                  </tr>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <th className={`imx-rowh ${selCluster === r.id ? 'is-sel' : ''}`}>{header(r, 'row')}</th>
                      {m.cols.map((c) => {
                        const id = `${r.id}>${c.id}`
                        const link = m.cells.get(id)
                        const inSel = selCluster !== null && (selCluster === r.id || selCluster === c.id)
                        if (r.id === c.id) {
                          const inn = view.internal[r.id]
                          return (
                            <td key={c.id} className={`imx-cell imx-diag ${inSel ? 'in-sel' : ''}`}>
                              {inn && inn.edges > 0 && (
                                <span
                                  className="imx-int"
                                  onMouseMove={(e) => setHover({ link: null, internal: r.id, x: e.clientX, y: e.clientY })}
                                  onMouseLeave={() => setHover(null)}
                                >
                                  ↻ {inn.conns > 0 ? linkShort({ conns: inn.conns, kinds: [] }, t) : inn.edges}
                                  {inn.tone !== 'ok' && <span className={inn.tone === 'warn' ? 'text-warning' : 'text-danger'}> {TONE_MARK[inn.tone]}</span>}
                                </span>
                              )}
                            </td>
                          )
                        }
                        if (!link) return <td key={c.id} className={`imx-cell imx-empty ${inSel ? 'in-sel' : ''}`} />
                        return (
                          <td key={c.id} className={`imx-cell ${inSel ? 'in-sel' : ''}`}>
                            <button
                              type="button"
                              className={`imx-btn tone-${link.tone} ${link.crossEnv ? 'is-cross' : ''}`}
                              style={{ background: cellBackground(link.conns, maxInternal) }}
                              aria-pressed={selLink === id}
                              aria-label={t('imap.mx.cellAria', {
                                from: clusterName(r, t),
                                to: clusterName(c, t),
                                n: link.conns
                              })}
                              onClick={() => onSelect(selLink === id ? null : { kind: 'link', id })}
                              onMouseMove={(e) => setHover({ link, internal: null, x: e.clientX, y: e.clientY })}
                              onMouseLeave={() => setHover(null)}
                            >
                              <span className="imx-num">{linkShort(link, t)}</span>
                              <span className="imx-svc">{link.services[0] ?? ''}{link.services.length > 1 ? ` +${link.services.length - 1}` : ''}</span>
                              {(link.tone !== 'ok' || link.crossEnv) && (
                                <span className="imx-marks">
                                  {link.crossEnv && <span className="text-warning">⇄</span>}
                                  {link.tone !== 'ok' && <span className={link.tone === 'warn' ? 'text-warning' : 'text-danger'}>{TONE_MARK[link.tone]}</span>}
                                </span>
                              )}
                            </button>
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* Chú giải */}
      <div className="border-edge text-muted flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t px-3 py-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1.5">
          {t('imap.mx.legendFew')}
          <span className="imx-ramp" aria-hidden />
          {t('imap.mx.legendMany')}
        </span>
        <span>
          <span className="text-warning">▲</span> {t('imap.mx.legendWarn')}
        </span>
        <span>
          <span className="text-danger">✕</span> {t('imap.mx.legendLost')}
        </span>
        <span>
          <span className="text-warning">⇄</span> {t('imap.mx.legendCross')}
        </span>
        <span>↻ {t('imap.mx.legendInternal')}</span>
      </div>

      {hover && (hover.link || hover.internal) && (
        <CellTooltip
          x={hover.x}
          y={hover.y}
          link={hover.link}
          internal={hover.internal ? { cluster: byId.get(hover.internal)!, stats: view.internal[hover.internal]! } : null}
          from={hover.link ? byId.get(hover.link.from)! : null}
          to={hover.link ? byId.get(hover.link.to)! : null}
        />
      )}
    </div>
  )
}
