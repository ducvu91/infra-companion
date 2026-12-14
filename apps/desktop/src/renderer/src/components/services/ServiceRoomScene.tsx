import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { serviceTone, type ServiceInfoDto, type ServiceTone, type ServiceToneCounts } from '@infra/shared'
import { useT } from '../../i18n'
import { READ_ORDER, ZONE_KEY, toneVar } from './ServiceCharts'
import { bootButStopped, shortUnit } from './ServiceRoom'
// `?inline` ép thành data URI: bản đóng gói nạp renderer qua `file://` mà CSP là `img-src 'self' data:`.
// Hai ảnh phòng do user vẽ sẵn (bản tối cho Dark/Neon, bản sáng cho Light), cùng bố cục từng điểm ảnh.
import roomDarkUrl from '../../assets/services/room-dark.webp?inline'
import roomLightUrl from '../../assets/services/room-light.webp?inline'

/**
 * Trang Services, chế độ "Phòng": ảnh phòng server vẽ sẵn làm nền, dữ liệu là một lớp SVG đặt đúng
 * toạ độ của ảnh (1672×941). Mỗi bệ trong ảnh là một trạng thái; service nằm vào các ô đã vẽ sẵn
 * trên bệ, bảng tiêu đề và hai màn hình trên tường mang tên host, sức khoẻ và tài nguyên.
 *
 * Toạ độ các ô được ĐO trên ảnh (dò các nét sáng mảnh bằng script, không ước bằng mắt): mỗi cạnh dọc
 * của ô đo x ở hai độ cao rồi nội suy, vì ảnh có phối cảnh và mỗi ô nghiêng một kiểu.
 *
 * Bệ chỉ có bấy nhiêu ô. Khu nhiều hơn thì ô cuối là "+N", bấm vào chuyển sang Danh sách đã lọc
 * đúng khu đó: phòng là ảnh tổng quan, danh sách mới là chỗ xem hết.
 *
 * Không có chuyển động: hình đứng yên thì trình duyệt không phải vẽ lại.
 */

const W = 1672
const H = 941
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

type Pt = readonly [number, number]
const poly = (p: readonly Pt[]): string => p.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')

/** Một cạnh dọc trong ảnh: x đo ở hai độ cao [ya, xa, yb, xb], các độ cao khác thì nội suy. */
type Edge = readonly [number, number, number, number]
const at = ([ya, xa, yb, xb]: Edge, y: number): number => xa + ((xb - xa) * (y - ya)) / (yb - ya)

/** Một ô: nét trên, nét dưới, cạnh trái, cạnh phải (tâm nét vẽ trong ảnh). */
interface Slot {
  top: number
  bottom: number
  l: Edge
  r: Edge
}

/** Một hàng ô: đỉnh/đáy chung, cạnh của từng ô đo ở hai độ cao ya, yb. */
const row = (top: number, bottom: number, ya: number, yb: number, xs: ReadonlyArray<readonly [number, number, number, number]>): Slot[] =>
  xs.map(([la, lb, ra, rb]) => ({ top, bottom, l: [ya, la, yb, lb], r: [ya, ra, yb, rb] }))

/** Ô vẽ sẵn trên ba bệ có ô (đo trên ảnh). */
const SLOTS: Record<Exclude<ServiceTone, 'failed'>, readonly Slot[]> = {
  running: [
    ...row(371, 422, 378, 414, [
      [678, 670, 765, 761],
      [783, 781, 871, 872],
      [889, 892, 976, 983],
      [994, 1002, 1082, 1094],
      [1100, 1112, 1188, 1205]
    ]),
    ...row(437, 494, 450, 486, [
      [662, 654, 758, 754],
      [778, 776, 874, 876],
      [894, 897, 990, 997],
      [1010, 1017, 1105, 1116],
      [1125, 1137, 1222, 1239]
    ])
  ],
  active: row(572, 633, 588, 624, [
    [236, 221, 330, 318],
    [351, 339, 447, 438],
    [467, 459, 564, 558],
    [585, 579, 681, 680]
  ]),
  stopped: row(572, 633, 588, 624, [
    [982, 986, 1078, 1085],
    [1098, 1106, 1194, 1205],
    [1215, 1226, 1311, 1324],
    [1331, 1345, 1426, 1443]
  ])
}

/**
 * Bệ đỏ (lỗi) không có ô vẽ sẵn: chia vùng bên trong viền thành 3 hàng. Cạnh trong của viền đo
 * trên ảnh, lùi vào 6px.
 */
const FAILED_L: Edge = [400, 389, 484, 359]
const FAILED_R: Edge = [400, 512, 484, 497]
const FAILED_ROWS: readonly Slot[] = [0, 1, 2].map((k) => ({ top: 394 + k * 33, bottom: 422 + k * 33, l: FAILED_L, r: FAILED_R }))

/** Số ô tối đa của mỗi khu. */
export const ROOM_CAPACITY: Record<ServiceTone, number> = {
  failed: FAILED_ROWS.length,
  running: SLOTS.running.length,
  active: SLOTS.active.length,
  stopped: SLOTS.stopped.length
}

/** Tâm nhãn khu: vắt trên mép sau của mỗi bệ. */
const PILLS: Record<ServiceTone, Pt> = {
  failed: [458, 370],
  running: [962, 352],
  active: [466, 552],
  stopped: [1196, 552]
}

/** Lùi vào trong nét vẽ của ô để nét sáng trong ảnh vẫn là viền của khối. */
const INSET = 5

function quad(s: Slot, inset: number): Pt[] {
  const t = s.top + inset
  const b = s.bottom - inset
  return [
    [at(s.l, t) + inset, t],
    [at(s.r, t) - inset, t],
    [at(s.r, b) - inset, b],
    [at(s.l, b) + inset, b]
  ]
}

/** Bề rộng ước tính của một chuỗi (chữ CJK rộng gấp đôi chữ Latin). */
function textW(s: string, font: number): number {
  let w = 0
  for (const ch of s) w += /[　-鿿＀-￯]/.test(ch) ? font : font * 0.56
  return w
}

/** Cắt chuỗi cho vừa `maxW` (thêm "…"). */
function fit(s: string, font: number, maxW: number): string {
  if (textW(s, font) <= maxW) return s
  let out = ''
  for (const ch of s) {
    if (textW(`${out}${ch}…`, font) > maxW) break
    out += ch
  }
  return `${out}…`
}

/** Tách câu thành hai dòng ở khoảng trắng gần giữa nhất (chữ không có khoảng trắng thì giữ một dòng). */
function split2(s: string): string[] {
  const mid = s.length / 2
  let best = -1
  for (let i = 0; i < s.length; i++) if (s[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i
  return best < 0 ? [s] : [s.slice(0, best), s.slice(best + 1)]
}

function onKey(fn: () => void) {
  return (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      fn()
    }
  }
}

function Cube({ x, y, s }: { x: number; y: number; s: number }) {
  return (
    <g transform={`translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${s.toFixed(3)})`} stroke="var(--tone)" strokeWidth={1.6} strokeLinejoin="round">
      <path d="M0 -12 12 -6 0 0 -12 -6Z" fill="var(--tone)" fillOpacity={0.75} />
      <path d="M-12 -6 0 0v14l-12 -6Z" fill="var(--tone)" fillOpacity={0.45} />
      <path d="M12 -6 0 0v14l12 -6Z" fill="var(--tone)" fillOpacity={0.25} />
    </g>
  )
}

function ZoneIcon({ tone }: { tone: ServiceTone }) {
  const c = toneVar(tone)
  return (
    <g>
      <circle r={11} fill={c} fillOpacity={0.22} stroke={c} strokeWidth={1.8} />
      {tone === 'failed' && (
        <>
          <path d="M0 -6 6 5h-12Z" fill="none" stroke={c} strokeWidth={1.8} strokeLinejoin="round" />
          <line x1={0} y1={-1.5} x2={0} y2={1.5} stroke={c} strokeWidth={1.8} />
        </>
      )}
      {tone === 'running' && <path d="M-3.5 -5.5 5.5 0 -3.5 5.5Z" fill={c} />}
      {tone === 'active' && <path d="M0 -5.5v5.5l4 2.5" fill="none" stroke={c} strokeWidth={1.8} strokeLinecap="round" />}
      {tone === 'stopped' && <rect x={-4.5} y={-4.5} width={9} height={9} rx={1} fill={c} />}
    </g>
  )
}

function tipOf(s: ServiceInfoDto, warn: string | null): string {
  return `${s.unit}\n${s.description}\n${s.active}/${s.sub}${s.enabled ? ` · ${s.enabled}` : ''}${warn ? `\n⚠ ${warn}` : ''}`
}

/** Một service trong ô vẽ sẵn: khối nhỏ phía trên, tên phía dưới. Chữ to dần theo độ gần của hàng. */
function SlotTile({ slot, s, selected, onSelect }: { slot: Slot; s: ServiceInfoDto; selected: boolean; onSelect: () => void }) {
  const t = useT()
  const tone = serviceTone(s)
  const warn = bootButStopped(s)
  const h = slot.bottom - slot.top
  const font = h * 0.31
  const yName = slot.top + h * 0.8
  const yCube = slot.top + h * 0.34
  const xl = at(slot.l, yName)
  const xr = at(slot.r, yName)
  const q = quad(slot, INSET)
  return (
    <g
      className="sc-click"
      data-sel={selected ? '1' : undefined}
      role="button"
      tabIndex={0}
      aria-label={s.unit}
      aria-pressed={selected}
      style={{ '--tone': toneVar(tone) } as CSSProperties}
      onClick={onSelect}
      onKeyDown={onKey(onSelect)}
    >
      <title>{tipOf(s, warn ? t('svc.bootStopped') : null)}</title>
      <polygon className="sc-slot" points={poly(q)} />
      <Cube x={(at(slot.l, yCube) + at(slot.r, yCube)) / 2} y={yCube} s={h / 80} />
      <text x={(xl + xr) / 2} y={yName} textAnchor="middle" fontSize={font} fontWeight={600} className="sc-t">
        {fit(shortUnit(s.unit), font, xr - xl - 2 * INSET - 8)}
      </text>
      {warn && <circle cx={q[1]![0] - 7} cy={q[1]![1] + 7} r={4.5} fill="var(--c-warning)" />}
    </g>
  )
}

/** Ô "+N" cuối khu. Hàng của bệ lỗi thấp (không có ô vẽ sẵn) nên dùng cỡ chữ cố định, không lùi vào. */
function MoreSlot({ slot, n, onClick, flat }: { slot: Slot; n: number; onClick: () => void; flat?: boolean }) {
  const t = useT()
  const h = slot.bottom - slot.top
  const yMid = flat ? (slot.top + slot.bottom) / 2 + 6 : slot.top + h * 0.62
  return (
    <g className="sc-click" role="button" tabIndex={0} onClick={onClick} onKeyDown={onKey(onClick)} style={{ '--tone': 'var(--c-muted)' } as CSSProperties}>
      <title>{t('svc.moreTip', { n })}</title>
      <polygon className="sc-slot" points={poly(quad(slot, flat ? 0 : INSET))} />
      <text x={(at(slot.l, yMid) + at(slot.r, yMid)) / 2} y={yMid} textAnchor="middle" fontSize={flat ? 17 : h * 0.4} fontWeight={700} className="sc-t">
        +{n}
      </text>
    </g>
  )
}

/** Hàng service lỗi trên bệ đỏ: chấm cảnh báo + tên, căn trái. Tên dài thì thu chữ (tới 13px) trước khi cắt. */
function FailedRow({ slot, s, selected, onSelect }: { slot: Slot; s: ServiceInfoDto; selected: boolean; onSelect: () => void }) {
  const q = quad(slot, 0)
  const yMid = (slot.top + slot.bottom) / 2
  const xl = at(slot.l, yMid)
  const xr = at(slot.r, yMid)
  const name = shortUnit(s.unit)
  const maxW = xr - xl - 30
  const font = Math.max(13, Math.min(16, maxW / Math.max(1, textW(name, 1))))
  return (
    <g
      className="sc-click"
      data-sel={selected ? '1' : undefined}
      role="button"
      tabIndex={0}
      aria-label={s.unit}
      aria-pressed={selected}
      style={{ '--tone': 'var(--svc-failed)' } as CSSProperties}
      onClick={onSelect}
      onKeyDown={onKey(onSelect)}
    >
      <title>{tipOf(s, null)}</title>
      <polygon className="sc-slot" points={poly(q)} />
      <circle cx={xl + 12} cy={yMid} r={7.5} fill="var(--svc-failed)" />
      <text x={xl + 12} y={yMid + 4.5} textAnchor="middle" fontSize={12} fontWeight={800} fill="#fff" stroke="none">
        !
      </text>
      <text x={xl + 24} y={yMid + font * 0.36} fontSize={font} fontWeight={600} className="sc-t">
        {fit(name, font, maxW)}
      </text>
    </g>
  )
}

function Pill({ tone, n, onClick }: { tone: ServiceTone; n: number; onClick: () => void }) {
  const t = useT()
  const [cx, cy] = PILLS[tone]
  const label = `${t(ZONE_KEY[tone])} · ${n}`
  const w = textW(label, 18) + 58
  return (
    <g
      className="sc-click"
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={onKey(onClick)}
      style={{ '--tone': toneVar(tone) } as CSSProperties}
      transform={`translate(${cx - w / 2} ${cy - 17})`}
    >
      <title>{t('svc.moreTip', { n })}</title>
      <rect className="sc-pill" width={w} height={34} rx={17} />
      <g transform="translate(22 17)">
        <ZoneIcon tone={tone} />
      </g>
      <text x={42} y={23.5} fontSize={18} fontWeight={600} className="sc-t">
        {label}
      </text>
    </g>
  )
}

function Zone({
  tone,
  services,
  selected,
  onSelect,
  onMore
}: {
  tone: Exclude<ServiceTone, 'failed'>
  services: ServiceInfoDto[]
  selected: string | null
  onSelect: (unit: string) => void
  onMore: (tone: ServiceTone) => void
}) {
  const slots = SLOTS[tone]
  const over = services.length > slots.length
  const shown = over ? services.slice(0, slots.length - 1) : services
  return (
    <g>
      {shown.map((s, i) => (
        <SlotTile key={s.unit} slot={slots[i]!} s={s} selected={selected === s.unit} onSelect={() => onSelect(s.unit)} />
      ))}
      {over && <MoreSlot slot={slots[slots.length - 1]!} n={services.length - shown.length} onClick={() => onMore(tone)} />}
    </g>
  )
}

export interface RoomUsage {
  label: string
  pct: number | null
  tip?: string
}

export function ServiceRoomScene({
  hostLabel,
  services,
  counts,
  health,
  usage,
  selected,
  filtered,
  onSelect,
  onMore,
  onTerminal
}: {
  hostLabel: string
  /** Service sau khi lọc (ô tìm kiếm, nhóm). */
  services: ServiceInfoDto[]
  /** Số đếm của cả máy — cho màn hình sức khoẻ trên tường. */
  counts: ServiceToneCounts
  health: number | null
  usage: RoomUsage[]
  selected: string | null
  filtered: boolean
  onSelect: (unit: string) => void
  /** Chuyển sang Danh sách, lọc theo khu. */
  onMore: (tone: ServiceTone) => void
  onTerminal: () => void
}) {
  const t = useT()
  const byTone = (k: ServiceTone): ServiceInfoDto[] => services.filter((s) => serviceTone(s) === k)
  // Khu Dừng: service bật-lúc-khởi-động mà đang dừng lên trước, vì đó mới là cái đáng xem
  const stopped = byTone('stopped').sort((a, b) => Number(bootButStopped(b)) - Number(bootButStopped(a)))
  const failed = byTone('failed')
  const failedOver = failed.length > FAILED_ROWS.length
  const failedShown = failedOver ? failed.slice(0, FAILED_ROWS.length - 1) : failed
  const total = counts.running + counts.active + counts.stopped + counts.failed

  // ── Vòng sức khoẻ trên màn hình trái của tường sau ──
  const r = 36
  const circ = 2 * Math.PI * r
  let off = 0
  const arcs: ReactNode[] = []
  for (const k of ['failed', 'running', 'stopped', 'active'] as const) {
    if (!counts[k] || !total) continue
    const len = (counts[k] / total) * circ
    const draw = Math.max(len - (total > 1 ? 3 : 0), 1)
    arcs.push(
      <circle key={k} r={r} fill="none" stroke={toneVar(k)} strokeWidth={12} strokeDasharray={`${draw} ${circ - draw}`} strokeDashoffset={-off} />
    )
    off += len
  }

  const title = t('svc.roomTitle')
  const noFailed = !filtered && counts.failed === 0 ? split2(`✓ ${t('svc.noFailed')}`) : null
  const yNoFailed = 448 - (noFailed && noFailed.length > 1 ? 11 : 0)
  return (
    <div className="svc-scene border-edge overflow-hidden rounded-xl border">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="mx-auto block h-auto w-full"
        style={{ maxHeight: 'calc(100vh - 140px)' }}
        role="group"
        aria-label={title}
      >
        <image className="sc-bg-dark" href={roomDarkUrl} width={W} height={H} preserveAspectRatio="none" />
        <image className="sc-bg-light" href={roomLightUrl} width={W} height={H} preserveAspectRatio="none" />

        {/* Bảng tiêu đề lục giác trên đỉnh tường sau */}
        <text x={836} y={100} textAnchor="middle" fontSize={26} fontWeight={700} className="sc-t">
          {title}
        </text>
        <text x={836} y={122} textAnchor="middle" fontSize={16} className="sc-m">
          {fit(t('svc.isoSub', { host: hostLabel, n: total }), 16, 300)}
        </text>

        {/* Màn hình trái: sức khoẻ + số service từng trạng thái (bấm = xem danh sách khu đó) */}
        <rect className="sc-panel" x={506} y={166} width={180} height={116} rx={10} />
        <g transform="translate(556 224)">
          <title>{t('svc.healthTip')}</title>
          <circle r={r} fill="none" className="sc-track" strokeWidth={12} />
          <g transform="rotate(-90)">{arcs}</g>
          <text y={5} textAnchor="middle" fontSize={21} fontWeight={700} className="sc-t">
            {health === null ? '–' : `${health}%`}
          </text>
          <text y={21} textAnchor="middle" fontSize={12} className="sc-m">
            {t('svc.healthy')}
          </text>
        </g>
        {READ_ORDER.map((k, i) => (
          <g key={k} className="sc-click" role="button" tabIndex={0} onClick={() => onMore(k)} onKeyDown={onKey(() => onMore(k))}>
            <title>{`${t(ZONE_KEY[k])}: ${t('svc.moreTip', { n: counts[k] })}`}</title>
            <rect x={608} y={172 + i * 26} width={72} height={24} rx={5} className="sc-row" />
            <circle cx={621} cy={184 + i * 26} r={6} fill={toneVar(k)} />
            <text x={672} y={190 + i * 26} textAnchor="end" fontSize={17} fontWeight={700} className="sc-t">
              {counts[k]}
            </text>
          </g>
        ))}

        {/* Màn hình phải: tài nguyên */}
        <rect className="sc-panel" x={990} y={166} width={180} height={116} rx={10} />
        <text x={1002} y={189} fontSize={15} fontWeight={700} className="sc-t">
          {fit(t('svc.res'), 15, 156)}
        </text>
        {usage.map((u, i) => {
          const v = u.pct === null ? null : Math.max(0, u.pct)
          const fill = v === null ? 'transparent' : v >= 90 ? 'var(--c-danger)' : v >= 75 ? 'var(--c-warning)' : 'var(--sc-bar)'
          const y = 213 + i * 26
          return (
            <g key={u.label}>
              {u.tip && <title>{u.tip}</title>}
              <text x={1002} y={y} fontSize={14} className="sc-m">
                {fit(u.label, 14, 100)}
              </text>
              <text x={1158} y={y} fontSize={15} fontWeight={700} textAnchor="end" className="sc-t">
                {v === null ? '–' : `${Math.round(v)}%`}
              </text>
              <rect x={1002} y={y + 5} width={156} height={6} rx={3} className="sc-track" />
              <rect x={1002} y={y + 5} width={(156 * Math.min(v ?? 0, 100)) / 100} height={6} rx={3} fill={fill} />
            </g>
          )
        })}

        {/* Các bệ */}
        <Zone tone="running" services={byTone('running')} selected={selected} onSelect={onSelect} onMore={onMore} />
        <Zone tone="active" services={byTone('active')} selected={selected} onSelect={onSelect} onMore={onMore} />
        <Zone tone="stopped" services={stopped} selected={selected} onSelect={onSelect} onMore={onMore} />
        <g>
          {failedShown.map((s, i) => (
            <FailedRow key={s.unit} slot={FAILED_ROWS[i]!} s={s} selected={selected === s.unit} onSelect={() => onSelect(s.unit)} />
          ))}
          {failedOver && <MoreSlot slot={FAILED_ROWS[FAILED_ROWS.length - 1]!} n={failed.length - failedShown.length} onClick={() => onMore('failed')} flat />}
          {noFailed?.map((line, i) => (
            <text key={i} x={438} y={yNoFailed + i * 22} textAnchor="middle" fontSize={17} fontWeight={600} className="sc-ok">
              {line}
            </text>
          ))}
        </g>
        {(['failed', 'running', 'active', 'stopped'] as const).map((k) => (
          <Pill key={k} tone={k} n={k === 'stopped' ? stopped.length : k === 'failed' ? failed.length : byTone(k).length} onClick={() => onMore(k)} />
        ))}

        {/* Kiosk: bấm = mở SSH tới host */}
        <g className="sc-click sc-kiosk" role="button" tabIndex={0} onClick={onTerminal} onKeyDown={onKey(onTerminal)}>
          <title>{t('svc.kioskTip')}</title>
          <rect x={780} y={603} width={115} height={88} fill="transparent" />
          <rect x={792} y={618} width={91} height={44} rx={4} className="sc-kiosk-screen" />
          <text x={838} y={649} textAnchor="middle" fontSize={24} fontWeight={700} fontFamily={MONO} className="sc-kiosk-t">
            {'>_'}
          </text>
        </g>
      </svg>
    </div>
  )
}
