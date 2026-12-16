import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { MapCluster, MapClusterInternal, MapClusterLink } from '@infra/shared'
import { useT } from '../../i18n'
import { TONE_MARK, clusterName, fmtConns } from './clusterView'

/**
 * Tooltip theo chuột cho ô ma trận / đường giữa hai cụm. Vẽ qua portal lên `body` với `position:
 * fixed` để không bị vùng cuộn của ma trận cắt mất, và tự lật sang trái / lên trên khi sát mép.
 */
export function CellTooltip({
  x,
  y,
  link,
  from,
  to,
  internal
}: {
  x: number
  y: number
  link: MapClusterLink | null
  from: MapCluster | null
  to: MapCluster | null
  internal: { cluster: MapCluster; stats: MapClusterInternal } | null
}) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: x + 14, top: y + 14 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const w = el.offsetWidth
    const h = el.offsetHeight
    const left = x + 14 + w > window.innerWidth - 8 ? Math.max(8, x - 14 - w) : x + 14
    const top = y + 14 + h > window.innerHeight - 8 ? Math.max(8, y - 14 - h) : y + 14
    setPos((p) => (p.left === left && p.top === top ? p : { left, top }))
  }, [x, y, link, internal])

  return createPortal(
    <div ref={ref} className="imx-tip ui-menu border-edge-strong bg-elevated" style={{ left: pos.left, top: pos.top }} role="tooltip">
      {link && from && to && (
        <>
          <div className="text-content font-medium">
            {clusterName(from, t)} → {clusterName(to, t)}
          </div>
          <div className="text-muted mt-0.5">
            {link.conns > 0 ? t('imap.mx.tipConns', { n: fmtConns(link.conns) }) : t('imap.mx.tipNoConns')} ·{' '}
            {t('imap.mx.tipEdges', { n: link.edgeIds.length })}
          </div>
          {link.services.length > 0 && <div className="text-muted">{link.services.join(' · ')}</div>}
          {link.tone !== 'ok' && (
            <div className={link.tone === 'warn' ? 'text-warning' : 'text-danger'}>
              {TONE_MARK[link.tone]} {t(`imap.mx.tipTone.${link.tone}`, { n: link.bad })}
            </div>
          )}
          {link.crossEnv && <div className="text-warning">⇄ {t('imap.mx.tipCross')}</div>}
        </>
      )}
      {internal && (
        <>
          <div className="text-content font-medium">↻ {clusterName(internal.cluster, t)}</div>
          <div className="text-muted mt-0.5">
            {t('imap.mx.tipInternal', { n: fmtConns(internal.stats.conns), e: internal.stats.edges })}
          </div>
          {internal.stats.tone !== 'ok' && (
            <div className={internal.stats.tone === 'warn' ? 'text-warning' : 'text-danger'}>
              {TONE_MARK[internal.stats.tone]} {t(`imap.mx.tipTone.${internal.stats.tone}`, { n: internal.stats.bad })}
            </div>
          )}
        </>
      )}
    </div>,
    document.body
  )
}
