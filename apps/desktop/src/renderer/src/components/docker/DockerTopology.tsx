import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { dockerTone, type ComposeProject, type ComposeState, type DockerTone } from '@infra/shared'
import { DIcon, DockerHub } from './DockerArt'
import type { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'

type T = ReturnType<typeof useT>

export interface TopoItem {
  key: string
  name: string
  /** Màu của project — cùng màu với cung của nó ở vòng "theo project". */
  color: string
  standalone: boolean
  p: ComposeProject
}

export const TONE_COLOR: Record<DockerTone, string> = {
  problem: 'var(--c-danger)',
  running: 'var(--c-success)',
  paused: 'var(--c-warning)',
  stopped: 'var(--c-muted)'
}
export const STATE_COLOR: Record<ComposeState, string> = {
  problem: 'var(--c-danger)',
  running: 'var(--c-success)',
  partial: 'var(--c-warning)',
  paused: 'var(--c-warning)',
  stopped: 'var(--c-muted)'
}
export const STATE_KEY: Record<ComposeState, I18nKey> = {
  problem: 'docker.pst.problem',
  running: 'docker.pst.running',
  partial: 'docker.pst.partial',
  paused: 'docker.pst.paused',
  stopped: 'docker.pst.stopped'
}
export const TONE_SHORT: Record<DockerTone, I18nKey> = {
  problem: 'docker.toneProblem',
  running: 'docker.toneRunning',
  paused: 'docker.tonePaused',
  stopped: 'docker.toneStopped'
}
/** Đường nối: đang chạy thì cyan (đường "dẫn điện"), các trạng thái khác theo màu cảnh báo. */
const LINE_COLOR: Record<ComposeState, string> = { ...STATE_COLOR, running: 'var(--tone-cyan)' }

/** Dưới bề rộng này sơ đồ xếp một cột (không còn chỗ cho hai cánh + bệ ở giữa). */
const WIDE_MIN = 820
const TILES = 4

interface Line {
  key: string
  d: string
  color: string
}

/**
 * Sơ đồ compose: bệ Docker ở giữa, các project xếp hai cánh (chẵn trái, lẻ phải), mỗi project một
 * thẻ với các service bên trong. Đường nối đo từ vị trí THẬT của thẻ (ResizeObserver) nên đúng ở
 * mọi bề rộng và khi thẻ cao thấp khác nhau. Khung hẹp: một cột, không vẽ đường.
 */
export function DockerTopology({
  items,
  selected,
  onSelect,
  hubTitle,
  hubSub,
  t
}: {
  items: TopoItem[]
  selected: string | null
  onSelect: (key: string) => void
  hubTitle: string
  hubSub: string
  t: T
}) {
  const wrap = useRef<HTMLDivElement>(null)
  const hub = useRef<HTMLDivElement>(null)
  const cards = useRef(new Map<string, HTMLElement>())
  const [width, setWidth] = useState(0)
  const [lines, setLines] = useState<Line[]>([])
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [hover, setHover] = useState<string | null>(null)
  const arrow = `dk-arrow-${useId().replace(/:/g, '')}`
  const wide = width >= WIDE_MIN
  const layoutKey = items.map((i) => `${i.key}:${i.p.containers.length}:${i.p.state}`).join('|')

  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const measure = (): void => {
      const box = el.getBoundingClientRect()
      setWidth(Math.round(box.width))
      const h = hub.current
      if (!h || box.width < WIDE_MIN) {
        setLines([])
        return
      }
      const hb = h.getBoundingClientRect()
      const hubL = hb.left - box.left
      const hubR = hb.right - box.left
      const hubCy = hb.top - box.top + hb.height * 0.62
      const sides: [TopoItem[], TopoItem[]] = [items.filter((_, i) => i % 2 === 0), items.filter((_, i) => i % 2 === 1)]
      const out: Line[] = []
      sides.forEach((side, s) => {
        side.forEach((item, k) => {
          const card = cards.current.get(item.key)
          if (!card) return
          const cb = card.getBoundingClientRect()
          const cy = cb.top - box.top + Math.min(cb.height / 2, 46)
          const cardX = s === 0 ? cb.right - box.left : cb.left - box.left
          const hubX = s === 0 ? hubL + 18 : hubR - 18
          // Các đường vào bệ tách nhau vài px để không chồng lên nhau thành một vệt
          const ty = hubCy + (k - (side.length - 1) / 2) * 9
          const bus = s === 0 ? cardX + (hubX - cardX) * 0.5 : hubX + (cardX - hubX) * 0.5
          out.push({ key: item.key, d: `M${hubX.toFixed(1)},${ty.toFixed(1)}H${bus.toFixed(1)}V${cy.toFixed(1)}H${(s === 0 ? cardX + 4 : cardX - 4).toFixed(1)}`, color: LINE_COLOR[item.p.state] })
        })
      })
      setLines(out)
      setSize({ w: box.width, h: box.height })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey, wide])

  const card = (item: TopoItem) => {
    const { p } = item
    const shown = p.containers.slice(0, p.containers.length > TILES ? TILES - 1 : TILES)
    const more = p.containers.length - shown.length
    return (
      <article
        key={item.key}
        ref={(el) => {
          if (el) cards.current.set(item.key, el)
          else cards.current.delete(item.key)
        }}
        className="dk-topo-card ui-card cursor-pointer p-3"
        style={{ '--proj': item.color } as CSSProperties}
        data-sel={selected === item.key || undefined}
        data-hover={hover === item.key || undefined}
        onMouseEnter={() => setHover(item.key)}
        onMouseLeave={() => setHover(null)}
        onClick={() => onSelect(item.key)}
      >
        <div className="mb-2.5 flex min-w-0 items-center gap-2">
          <span style={{ color: item.color }}>
            <DIcon name="stack" size={18} />
          </span>
          <h4 className="text-content min-w-0 truncate text-sm font-semibold" title={item.name}>
            {item.name}
          </h4>
          <span className="dk-badge inline-flex shrink-0 items-center gap-1.5 px-2 py-px text-[10px]">
            {item.standalone ? t('docker.standaloneShort') : 'Compose'} ({p.containers.length})
            <span className="size-1.5 rounded-full" style={{ background: STATE_COLOR[p.state] }} title={t(STATE_KEY[p.state])} />
          </span>
        </div>
        <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(76px, 1fr))' }}>
          {shown.map((c) => {
            const tone = dockerTone(c)
            return (
              <div key={c.id} className="dk-tile flex min-w-0 flex-col items-center gap-0.5 rounded-md px-1 py-1.5 text-center" title={`${c.name} · ${c.status}`}>
                <span style={{ color: tone === 'running' ? item.color : TONE_COLOR[tone] }}>
                  <DIcon name="cube" size={22} />
                </span>
                <span className="text-content w-full truncate text-[11px] font-medium">{c.service ?? c.name}</span>
                <span className="w-full truncate text-[10px]" style={{ color: TONE_COLOR[tone] }}>
                  {t(TONE_SHORT[tone])}
                </span>
              </div>
            )
          })}
          {more > 0 && (
            <div className="dk-tile text-muted flex flex-col items-center justify-center rounded-md px-1 py-1.5 text-center text-[11px]">
              <span className="text-content text-base leading-none font-semibold">+{more}</span>
              {t('docker.moreContainers')}
            </div>
          )}
        </div>
      </article>
    )
  }

  const hubBlock = (compact: boolean) => (
    <div ref={compact ? undefined : hub} className={`flex flex-col items-center text-center ${compact ? 'flex-row gap-3 text-left' : ''}`}>
      <DockerHub size={compact ? 96 : 200} lit={items.some((i) => i.p.summary.running > 0)} />
      <div className={compact ? '' : '-mt-1'}>
        <div className="text-content text-sm font-semibold">{hubTitle}</div>
        <div className="text-subtle text-[11px]">{hubSub}</div>
      </div>
    </div>
  )

  return (
    <div ref={wrap} className="dk-topo relative">
      {wide ? (
        <>
          <svg className="pointer-events-none absolute inset-0" width={size.w} height={size.h} aria-hidden>
            <defs>
              {/* Mỗi màu một đầu mũi tên: `context-stroke` chưa chắc có ở mọi bản Chromium */}
              {[...new Set([...lines.map((l) => l.color), 'var(--c-accent)'])].map((c, i) => (
                <marker key={c} id={`${arrow}-${i}`} viewBox="0 0 10 10" refX={8} refY={5} markerWidth={7} markerHeight={7} orient="auto">
                  <path d="M0,1 L9,5 L0,9 Z" fill={c} />
                </marker>
              ))}
            </defs>
            {lines.map((l) => {
              const on = selected === l.key || hover === l.key
              const colors = [...new Set([...lines.map((x) => x.color), 'var(--c-accent)'])]
              return (
                <path
                  key={l.key}
                  className="dk-line"
                  d={l.d}
                  fill="none"
                  stroke={on ? 'var(--c-accent)' : l.color}
                  strokeWidth={on ? 2.4 : 1.6}
                  strokeOpacity={on ? 1 : 0.7}
                  markerEnd={`url(#${arrow}-${colors.indexOf(on ? 'var(--c-accent)' : l.color)})`}
                  data-on={on || undefined}
                />
              )
            })}
          </svg>
          <div className="relative grid items-center gap-x-16" style={{ gridTemplateColumns: 'minmax(0,1fr) 210px minmax(0,1fr)' }}>
            <div className="flex min-w-0 flex-col gap-5">{items.filter((_, i) => i % 2 === 0).map(card)}</div>
            {hubBlock(false)}
            <div className="flex min-w-0 flex-col gap-5">{items.filter((_, i) => i % 2 === 1).map(card)}</div>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-3">
          {hubBlock(true)}
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
            {items.map(card)}
          </div>
        </div>
      )}
    </div>
  )
}
