import { Position, getBezierPath } from '@xyflow/react'
import { routeEdge, type Side } from './mapView'

/**
 * Xuất sơ đồ ra một file SVG đứng riêng: dựng lại từ vị trí node + kiểu đường đang hiện (cùng
 * `routeEdge` + bezier như trên màn hình) thay vì chụp DOM, nên có đủ CẢ sơ đồ chứ không chỉ phần
 * đang thấy, và mở được ở bất cứ đâu (trình duyệt, tài liệu). Màu lấy theo giao diện đang dùng.
 */

export interface SvgNode {
  x: number
  y: number
  w: number
  h: number
  title: string
  sub: string
  /** Emoji đứng đầu (node không phải host). */
  icon: string | null
  /** Chấm trạng thái (host) — màu đã phân giải. */
  dot: string | null
  dashed: boolean
  /** Viền vùng ảnh hưởng — màu đã phân giải. */
  ring: string | null
}

export interface SvgEdge {
  from: string
  to: string
  stroke: string
  width: number
  dash: string | null
  opacity: number
  text: string | null
  arrow: boolean
}

export interface SvgColors {
  bg: string
  card: string
  border: string
  text: string
  muted: string
}

const SIDE_POS: Record<Side, Position> = { top: Position.Top, bottom: Position.Bottom, left: Position.Left, right: Position.Right }
const PAD = 40
const FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif"

export function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!)
}

/** SVG không có dấu "…" tự động: cắt theo số ký tự (ước lượng bề rộng chữ). */
export function clip(s: string, max: number): string {
  const chars = [...s]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : s
}

/** `var(--color-x)` → giá trị thật lúc xuất (file SVG ra ngoài không có biến CSS của app). */
export function resolveCssColor(value: string | undefined, fallback: string): string {
  if (!value) return fallback
  const m = /^var\((--[\w-]+)\)$/.exec(value.trim())
  if (!m) return value
  const v = getComputedStyle(document.documentElement).getPropertyValue(m[1]!).trim()
  return v || fallback
}

export function buildMapSvg(nodes: ReadonlyMap<string, SvgNode>, edges: readonly SvgEdge[], colors: SvgColors, caption: string): string {
  if (nodes.size === 0) return ''
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const n of nodes.values()) {
    minX = Math.min(minX, n.x)
    minY = Math.min(minY, n.y)
    maxX = Math.max(maxX, n.x + n.w)
    maxY = Math.max(maxY, n.y + n.h)
  }
  const ox = PAD - minX
  const oy = PAD + 24 - minY
  const width = Math.round(maxX - minX + PAD * 2)
  const height = Math.round(maxY - minY + PAD * 2 + 24)

  const markers = new Map<string, string>()
  const markerId = (color: string): string => {
    let id = markers.get(color)
    if (!id) {
      id = `a${markers.size}`
      markers.set(color, id)
    }
    return id
  }

  const edgeParts: string[] = []
  const labelParts: string[] = []
  for (const e of edges) {
    const s = nodes.get(e.from)
    const t = nodes.get(e.to)
    if (!s || !t) continue
    const r = routeEdge(s.x + ox + s.w / 2, s.y + oy + s.h, t.x + ox + t.w / 2, t.y + oy, s.h, t.h, s.w)
    const [path, lx, ly] = getBezierPath({
      sourceX: r.sx,
      sourceY: r.sy,
      sourcePosition: SIDE_POS[r.sSide],
      targetX: r.tx,
      targetY: r.ty,
      targetPosition: SIDE_POS[r.tSide]
    })
    const attrs = [
      `d="${path}"`,
      'fill="none"',
      `stroke="${escapeXml(e.stroke)}"`,
      `stroke-width="${e.width.toFixed(1)}"`,
      e.dash ? `stroke-dasharray="${escapeXml(e.dash)}"` : '',
      e.opacity < 1 ? `opacity="${e.opacity.toFixed(2)}"` : '',
      e.arrow ? `marker-end="url(#${markerId(e.stroke)})"` : ''
    ].filter(Boolean)
    edgeParts.push(`<path ${attrs.join(' ')}/>`)
    if (e.text) {
      const text = clip(e.text, 34)
      const w = [...text].length * 5.6 + 8
      labelParts.push(
        `<g transform="translate(${lx.toFixed(1)},${ly.toFixed(1)})"><rect x="${(-w / 2).toFixed(1)}" y="-8" width="${w.toFixed(1)}" height="15" rx="3" fill="${escapeXml(colors.card)}" fill-opacity="0.92"/><text y="3" text-anchor="middle" font-size="10" fill="${escapeXml(colors.text)}">${escapeXml(text)}</text></g>`
      )
    }
  }

  const nodeParts: string[] = []
  for (const n of nodes.values()) {
    const x = n.x + ox
    const y = n.y + oy
    const ring = n.ring
      ? `<rect x="${(x - 3).toFixed(1)}" y="${(y - 3).toFixed(1)}" width="${n.w + 6}" height="${n.h + 6}" rx="10" fill="none" stroke="${escapeXml(n.ring)}" stroke-width="2"/>`
      : ''
    const box = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${n.w}" height="${n.h}" rx="8" fill="${escapeXml(colors.card)}" stroke="${escapeXml(colors.border)}"${n.dashed ? ' stroke-dasharray="5 4"' : ''}/>`
    const lead = n.dot
      ? `<circle cx="${(x + 15).toFixed(1)}" cy="${(y + 18).toFixed(1)}" r="5" fill="${escapeXml(n.dot)}"/>`
      : n.icon
        ? `<text x="${(x + 10).toFixed(1)}" y="${(y + 23).toFixed(1)}" font-size="16">${escapeXml(n.icon)}</text>`
        : ''
    const tx = x + (n.dot ? 26 : n.icon ? 34 : 12)
    const title = `<text x="${tx.toFixed(1)}" y="${(y + 22).toFixed(1)}" font-size="13" font-weight="600" fill="${escapeXml(colors.text)}">${escapeXml(clip(n.title, n.icon ? 26 : 28))}</text>`
    const sub = n.sub
      ? `<text x="${tx.toFixed(1)}" y="${(y + 40).toFixed(1)}" font-size="10.5" fill="${escapeXml(colors.muted)}">${escapeXml(clip(n.sub, 36))}</text>`
      : ''
    nodeParts.push(ring + box + lead + title + sub)
  }

  const defs = [...markers.entries()]
    .map(
      ([color, id]) =>
        `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="11" markerHeight="11" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${escapeXml(color)}"/></marker>`
    )
    .join('')

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${escapeXml(FONT)}">`,
    `<defs>${defs}</defs>`,
    `<rect width="100%" height="100%" fill="${escapeXml(colors.bg)}"/>`,
    `<text x="${PAD}" y="${PAD - 6}" font-size="13" fill="${escapeXml(colors.muted)}">${escapeXml(caption)}</text>`,
    // Cùng thứ tự với màn hình: đường, chữ trên đường, rồi node đè lên trên
    `<g>${edgeParts.join('')}</g>`,
    `<g>${labelParts.join('')}</g>`,
    `<g>${nodeParts.join('')}</g>`,
    '</svg>'
  ].join('\n')
}
