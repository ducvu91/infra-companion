/**
 * Nhân vật thỉnh thoảng "ló đầu chào": chìm xuống vòng sáng dưới chân, trồi lên ở mép dưới một khung
 * khác trong app (terminal, thẻ monitoring, thẻ Dashboard, cột host…) — chỉ lộ đầu với nửa thân trên —
 * vẫy tay, rồi chìm xuống và trồi lại ở chỗ cũ. Chỗ trồi là mép dưới của khung (`edge`), một điểm
 * bất kỳ giữa khung lớn (`floor`, nơi mở ra một vòng sáng nhỏ làm "cửa"), hoặc NGHIÊNG NGƯỜI ló ra
 * từ sau mép dọc của khung (`side`) như người nấp sau góc tường.
 *
 * Ở đây chỉ có phần tính toán: chọn chỗ ló, và khung hình của từng lượt chìm/trồi. Phần chạy nằm ở
 * `useVrmPeek` (renderer).
 *
 * Cùng kỹ thuật với lượt xuất hiện (`vrmIntro.ts`): dịch và cắt CANVAS ở lớp DOM bằng `transform` +
 * `clip-path`, không đụng cảnh 3D. Không thêm lượt vẽ WebGL nào, trình duyệt tự ghép lớp trên GPU.
 * Đường cắt là mép dưới của khung đích (phần thân dưới đó coi như còn "ở dưới bậu cửa sổ"), hoặc tâm
 * vòng sáng khi trồi giữa khung — đúng như lượt xuất hiện ở chỗ cũ.
 */

import type { IntroKeyframe } from './vrmIntro'

/** Mốc thời gian (ms). Cả lượt chừng 7 giây. */
export const VRM_PEEK = {
  /** Khoảng cách giữa hai lần ló: 2–3 phút một lần (user yêu cầu). */
  minGapMs: 120_000,
  maxGapMs: 180_000,
  /** User không gõ / bấm / cuộn trong chừng này thì mới ló — đang làm việc thì không chen ngang. */
  quietMs: 8_000,
  /** Chưa ló được (đang bận, không có chỗ) → thử lại sau chừng này. */
  retryMs: 15_000,
  /** Chìm xuống vòng sáng ở chỗ cũ. */
  sinkMs: 700,
  /** Nằm "dưới đất" trước khi trồi ở chỗ mới. Cũng là lúc đổi chỗ, người xem không thấy đoạn đi. */
  underMs: 350,
  /** Trồi lên ở mép khung đích (tới ngực). */
  riseMs: 950,
  /** Đứng đó vẫy tay. Cái vẫy dài 1,9 giây (`VRM_WAVE`), chừa thêm một nhịp để người xem kịp thấy. */
  holdMs: 2_600,
  /** Chìm xuống ở khung đích. */
  sinkAwayMs: 650,
  /** Trồi lại ở chỗ cũ — bằng đúng lượt xuất hiện (`introRiseKeyframes`). */
  homeRiseMs: 1_100,
  /** User thao tác giữa chừng → mọi bước còn lại chạy nhanh gấp chừng này để trả nhân vật về. */
  hurry: 3,
  /** Lề trong khung đích, hai bên thân người. */
  padPx: 10,
  /** Khoảng hở tối thiểu giữa chỗ ló và chỗ nhân vật đang đứng. */
  homeGapPx: 24,
  /** Khả năng chọn trồi GIỮA khung (thay vì ở mép dưới) khi khung đủ cao cho cả hai kiểu. */
  floorChance: 0.6,
  /** Dải chọn độ cao khi trồi giữa khung phải dài ít nhất chừng này — ngắn hơn thì chỉ ló ở mép. */
  floorMinBandPx: 24,
  /** Lần sau cách lần trước ít nhất chừng này lần bề ngang phần lộ ra (nếu có chỗ như vậy). */
  moveAwayW: 1.5,
  /** Bốc thử bao nhiêu chỗ để tìm một chỗ đủ xa lần trước. */
  draws: 12,
  /** Khả năng chọn kiểu nghiêng người ló ra từ mép dọc, khi khung đủ chỗ cho kiểu đó. */
  sideChance: 0.35,
  /** Góc nghiêng người khi ló từ mép dọc (độ). */
  sideLeanDeg: 30,
  /**
   * Kích thước kiểu ló từ mép dọc, tính theo `headD` (khoảng ngực → tâm đầu, px màn hình):
   * tâm đầu thò qua mép `sideOut`; phần lộ ra rộng `sideW` tính từ mép (đầu + vai + tay vẫy), cao
   * `sideUp` trên tâm đầu và `sideDown` dưới tâm đầu; lượt trượt ra dài `sideSlide`.
   */
  sideOut: 0.6,
  sideW: 2.4,
  sideUp: 1.3,
  sideDown: 1.8,
  sideSlide: 2.8
} as const

/** Lần ló kế tiếp sau bao lâu (ms), rải đều trong [min, max]. */
export function peekDelayMs(rand: () => number): number {
  const r = Math.min(1, Math.max(0, rand()))
  return Math.round(VRM_PEEK.minGapMs + r * (VRM_PEEK.maxGapMs - VRM_PEEK.minGapMs))
}

/** Hình chữ nhật trên màn hình (px CSS). */
export interface PeekRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** Chỗ ló đã chọn. */
export interface PeekSpot {
  /** Khung đích nào (chỉ số trong danh sách đã đưa vào). */
  index: number
  /**
   * `edge` = trồi ở mép dưới khung; `floor` = trồi từ vòng sáng giữa khung; `side` = nghiêng người
   * ló ra từ sau mép trái/phải của khung.
   */
  kind: 'edge' | 'floor' | 'side'
  /** `edge`/`floor`: tâm thân người theo chiều ngang. `side`: mép dọc nhân vật nấp sau. */
  x: number
  /**
   * `edge`/`floor`: đường cắt — người trồi lên từ đây (mép dưới khung / tâm vòng sáng).
   * `side`: độ cao tâm đầu lúc đã ló hết.
   */
  lineY: number
  /** `side`: đầu thò ra phía nào — `1` = sang phải (nấp sau mép TRÁI khung), `-1` = sang trái. */
  dir?: 1 | -1
  /** Phần nhìn thấy của khung đích: người bị cắt theo khung này, không tràn ra ngoài. */
  clip: PeekRect
}

const overlap = (a0: number, a1: number, b0: number, b1: number): boolean => a0 < b1 && b0 < a1

const rand01 = (rand: () => number): number => Math.min(0.999999, Math.max(0, rand()))

/**
 * Chọn chỗ ló. `null` = không có chỗ nào hợp (cửa sổ quá nhỏ, mọi khung quá thấp) — lần này bỏ qua.
 *
 * - `showW` / `showH`: bề ngang và chiều cao phần lộ ra (đầu → ngực, gồm cánh tay vẫy), px màn hình.
 * - `ringRy`: nửa chiều cao vòng sáng — trồi giữa khung thì nửa trước của vòng phải còn nằm trong khung.
 * - `view`: vùng làm việc của cửa sổ (đã trừ thanh trạng thái) — khung thò ra ngoài thì chỉ tính phần
 *   nằm trong.
 * - `home`: chỗ nhân vật đang đứng (hộp thân người) — không ló đè lên chính nó.
 * - `last`: chỗ ló lần trước — có chỗ nào cách xa (`VRM_PEEK.moveAwayW` lần `showW`) thì chọn chỗ đó,
 *   cho khỏi ló mãi một nơi. Không có thì lấy chỗ xa nhất trong các lần bốc.
 * - `headD`: khoảng ngực → tâm đầu (px màn hình). Không đưa vào thì không có kiểu ló từ mép dọc.
 *
 * Mỗi lần bốc: chọn đều một khung, chọn kiểu (từ mép dọc với xác suất `sideChance` nếu khung đủ chỗ;
 * không thì giữa khung với xác suất `floorChance` nếu khung đủ cao, còn lại là mép dưới), chọn độ
 * cao, rồi chọn x (hoặc mép trái/phải) sao cho phần lộ ra không đụng chỗ cũ.
 */
export function pickPeekSpot(
  input: {
    candidates: readonly PeekRect[]
    view: PeekRect
    home: PeekRect
    showW: number
    showH: number
    ringRy?: number
    last?: { x: number; y: number } | null
    headD?: number
  },
  rand: () => number
): PeekSpot | null {
  const { view, home, showW, showH } = input
  if (!(showW > 0) || !(showH > 0)) return null
  const ringRy = Math.max(0, input.ringRy ?? 0)
  const headD = input.headD !== undefined && input.headD > 0 ? input.headD : 0
  const pad = VRM_PEEK.padPx
  const gap = VRM_PEEK.homeGapPx
  const usable: { index: number; clip: PeekRect }[] = []
  input.candidates.forEach((c, index) => {
    const clip = {
      left: Math.max(c.left, view.left),
      top: Math.max(c.top, view.top),
      right: Math.min(c.right, view.right),
      bottom: Math.min(c.bottom, view.bottom)
    }
    if (clip.right - clip.left < showW + 2 * pad) return
    // Đủ cao cho cả phần lộ ra, cộng một chút trần để đỉnh đầu không chạm mép trên khung
    if (clip.bottom - clip.top < showH + pad) return
    usable.push({ index, clip })
  })
  if (usable.length === 0) return null

  /** Các dải x hợp lệ ở độ cao `y`: trong khung, và không đụng chỗ cũ nếu cùng tầm cao. */
  const xRanges = (clip: PeekRect, y: number): [number, number][] => {
    let ranges: [number, number][] = [[clip.left + pad + showW / 2, clip.right - pad - showW / 2]]
    // Phần lộ ra + vòng sáng nằm trong [y − showH, y + ringRy]: đụng hộp chỗ cũ theo chiều dọc thì
    // bỏ dải ngang tương ứng
    if (overlap(y - showH, y + ringRy, home.top - gap, home.bottom + gap)) {
      const cut0 = home.left - gap - showW / 2
      const cut1 = home.right + gap + showW / 2
      ranges = ranges.flatMap(([a, b]): [number, number][] => {
        const out: [number, number][] = []
        if (a < cut0) out.push([a, Math.min(b, cut0)])
        if (b > cut1) out.push([Math.max(a, cut1), b])
        return out
      })
    }
    return ranges.filter(([a, b]) => b >= a)
  }

  /** Kiểu nghiêng người từ mép dọc: chọn độ cao, rồi mép trái hoặc phải — mép nào không đụng chỗ cũ. */
  const drawSide = (index: number, clip: PeekRect): PeekSpot | null => {
    const lo = clip.top + pad + VRM_PEEK.sideUp * headD
    const hi = clip.bottom - VRM_PEEK.sideDown * headD
    const y = lo + rand01(rand) * Math.max(0, hi - lo)
    const first: 1 | -1 = rand01(rand) < 0.5 ? 1 : -1
    for (const dir of [first, -first as 1 | -1]) {
      const edge = dir === 1 ? clip.left : clip.right
      const reach = VRM_PEEK.sideW * headD
      const [x0, x1] = dir === 1 ? [edge, edge + reach] : [edge - reach, edge]
      const hitsHome =
        overlap(x0, x1, home.left - gap, home.right + gap) &&
        overlap(y - VRM_PEEK.sideUp * headD, y + VRM_PEEK.sideDown * headD, home.top - gap, home.bottom + gap)
      if (!hitsHome) return { index, kind: 'side', x: Math.round(edge), lineY: Math.round(y), dir, clip }
    }
    return null
  }

  /** Một lần bốc; `null` = lần này không ra chỗ nào (khung đó kín chỗ ở độ cao đã chọn). */
  const draw = (): PeekSpot | null => {
    const u = usable[Math.floor(rand01(rand) * usable.length)]!
    const { clip } = u
    const canSide =
      headD > 0 &&
      clip.right - clip.left >= VRM_PEEK.sideW * headD + pad &&
      clip.bottom - clip.top >= (VRM_PEEK.sideUp + VRM_PEEK.sideDown) * headD + pad
    // Chỉ bốc số khi có kiểu này: không có `headD` thì dãy số ngẫu nhiên y như bản trước
    if (canSide && rand01(rand) < VRM_PEEK.sideChance) return drawSide(u.index, clip)
    const floorLo = clip.top + showH + pad
    const floorHi = clip.bottom - ringRy - pad
    const canFloor = floorHi - floorLo >= VRM_PEEK.floorMinBandPx
    const kind: PeekSpot['kind'] = canFloor && rand01(rand) < VRM_PEEK.floorChance ? 'floor' : 'edge'
    const y = kind === 'edge' ? clip.bottom : floorLo + rand01(rand) * (floorHi - floorLo)
    const ranges = xRanges(clip, y)
    if (ranges.length === 0) return null
    // Chọn x đều theo tổng chiều dài các dải còn lại
    const total = ranges.reduce((s, [a, b]) => s + (b - a), 0)
    let t = rand01(rand) * total
    let x = ranges[0]![0]
    for (const [a, b] of ranges) {
      if (t <= b - a) {
        x = a + t
        break
      }
      t -= b - a
    }
    return { index: u.index, kind, x: Math.round(x), lineY: Math.round(y), clip }
  }

  const last = input.last
  const far = VRM_PEEK.moveAwayW * showW
  let best: PeekSpot | null = null
  let bestD = -1
  for (let i = 0; i < VRM_PEEK.draws; i++) {
    const s = draw()
    if (!s) continue
    if (!last) return s
    const d = Math.hypot(s.x - last.x, s.lineY - last.y)
    if (d >= far) return s
    if (d > bestD) {
      best = s
      bestD = d
    }
  }
  return best
}

/**
 * Hình học canvas lúc đứng ở chỗ cũ (trước khi dịch), để quy toạ độ màn hình về toạ độ của canvas.
 *
 * - `left`/`top`: góc trên trái canvas trên màn hình; `w`/`h`: cỡ CSS của canvas (chưa nhân độ phóng).
 * - `scale`: px màn hình trên 1 px CSS của canvas — khác 1 khi khung nhân vật đang được phóng (đi dạo).
 * - `cx`: tâm thân người theo chiều ngang, trong toạ độ canvas.
 * - `cutY`: độ cao (từ mép trên canvas) của chỗ thân người chạm đường cắt khi đã ló hết — ngực.
 * - `hipY`, `headX`/`headY`: hông và tâm đầu, toạ độ canvas — kiểu ló từ mép dọc nghiêng người quanh
 *   hông và đặt đầu ló qua mép. Thiếu thì ước theo tỉ lệ thân người.
 */
export interface PeekCanvas {
  left: number
  top: number
  w: number
  h: number
  scale: number
  cx: number
  cutY: number
  hipY?: number
  headX?: number
  headY?: number
}

const px = (n: number): string => `${Math.round(n * 10) / 10}px`
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/** Nhịp trồi lên: như lượt xuất hiện — chậm lúc "chui" qua mép, chậm lại khi tới nơi. */
const RISE_EASING = 'cubic-bezier(0.45, 0.05, 0.35, 1)'
/** Nhịp chìm xuống: bắt đầu từ tốn, nhanh dần như bị hút xuống. */
const SINK_EASING = 'cubic-bezier(0.55, 0, 0.8, 0.35)'

/**
 * Một khung hình ở khung đích, với canvas dịch xuống `dy` (toạ độ canvas, sau khi đã dịch ngang tới
 * chỗ ló). Đường cắt đứng YÊN trên màn hình ở `lineY` dù canvas trượt: cạnh dưới vùng còn hiện,
 * tính trong khung của chính canvas, là `lineLocal − dy` — cùng lập luận với `introRiseKeyframes`.
 */
function spotFrame(c: PeekCanvas, spot: PeekSpot, dx: number, dy: number): { transform: string; clipPath: string } {
  const s = c.scale > 0 ? c.scale : 1
  const lineLocal = (spot.lineY - c.top) / s - dy
  const top = clamp((spot.clip.top - c.top) / s - dy, 0, c.h)
  const bottom = clamp(c.h - lineLocal, 0, c.h)
  const left = clamp((spot.clip.left - c.left) / s - dx, 0, c.w)
  const right = clamp(c.w - ((spot.clip.right - c.left) / s - dx), 0, c.w)
  return { transform: `translate(${px(dx)}, ${px(dy)})`, clipPath: `inset(${px(top)} ${px(right)} ${px(bottom)} ${px(left)})` }
}

/**
 * Khung hình trồi lên ở chỗ ló (Web Animations API, px CSS của canvas): từ lúc cả canvas còn dưới
 * đường cắt tới lúc ngực chạm đường cắt. Đảo thứ tự là lượt chìm xuống (`peekSpotSinkKeyframes`).
 */
export function peekSpotRiseKeyframes(c: PeekCanvas, spot: PeekSpot): IntroKeyframe[] {
  const s = c.scale > 0 ? c.scale : 1
  const dx = (spot.x - c.left) / s - c.cx
  const lineFromTop = (spot.lineY - c.top) / s
  // Khung đầu: mép trên canvas nằm đúng đường cắt → không lọt gì. Khung cuối: ngực nằm đúng đường cắt
  const from = spotFrame(c, spot, dx, lineFromTop)
  const to = spotFrame(c, spot, dx, lineFromTop - clamp(c.cutY, 0, c.h))
  return [
    { offset: 0, ...from, easing: RISE_EASING },
    { offset: 1, ...to }
  ]
}

/** Chìm xuống ở chỗ ló: ngược lượt trồi, nhịp nhanh dần. */
export function peekSpotSinkKeyframes(c: PeekCanvas, spot: PeekSpot): IntroKeyframe[] {
  const [a, b] = peekSpotRiseKeyframes(c, spot)
  return [
    { offset: 0, transform: b!.transform, clipPath: b!.clipPath, easing: SINK_EASING },
    { offset: 1, transform: a!.transform, clipPath: a!.clipPath }
  ]
}

/** Nhịp trượt ra khi ló từ mép dọc: ra nhanh, vượt quá một chút rồi lùi về — như thò đầu ra nhìn. */
const SIDE_OUT_EASING = 'cubic-bezier(0.3, 1.35, 0.5, 1)'

/**
 * Kiểu NGHIÊNG NGƯỜI ló ra từ sau mép dọc (`spot.kind === 'side'`): khung hình trượt ra / trượt vào,
 * cộng chỗ đầu nằm trên màn hình lúc đã ló hết (dấu "!" và bong bóng đặt theo).
 *
 * Canvas được nghiêng `sideLeanDeg` quanh HÔNG về phía ló, rồi trượt NGANG từ sau mép ra. Nhân vật
 * vẫy tay phải (bên trái màn hình), nên ló sang PHẢI thì lật gương canvas (`scaleX(-1)`) cho tay vẫy
 * nằm ở phía lộ ra, không bị mép che.
 *
 * Cắt: chỉ hiện phần nằm trong khung đích (`spot.clip`) — mép dọc là một cạnh của khung, nên "nấp sau
 * mép" chính là "không vẽ ngoài khung". Canvas đã xoay nên hình chữ nhật đó trong toạ độ canvas là
 * một hình bình hành → dùng `polygon()` thay `inset()`. Góc xoay giữ nguyên suốt lượt, chỉ độ dời đổi,
 * nên toạ độ các đỉnh đổi TUYẾN TÍNH theo độ dời: trình duyệt nội suy hai khung hình là đúng ở mọi
 * thời điểm, mép cắt đứng yên trên màn hình.
 */
export function peekSideFrames(
  c: PeekCanvas,
  spot: PeekSpot
): { rise: IntroKeyframe[]; sink: IntroKeyframe[]; head: { x: number; y: number }; mirror: boolean } {
  const s = c.scale > 0 ? c.scale : 1
  const dir = spot.dir ?? 1
  const mirror = dir === 1
  const m = mirror ? -1 : 1
  const deg = dir * VRM_PEEK.sideLeanDeg
  const rad = (deg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  // L = xoay · lật, và nghịch đảo của nó (toạ độ y hướng xuống, như CSS)
  const L = (x: number, y: number): [number, number] => [cos * m * x - sin * y, sin * m * x + cos * y]
  const Linv = (x: number, y: number): [number, number] => [m * (cos * x + sin * y), -sin * x + cos * y]
  const P = { x: c.cx, y: c.hipY ?? c.h * 0.55 }
  const head = { x: c.headX ?? c.cx, y: c.headY ?? c.h * 0.14 }
  // Khoảng ngực → tâm đầu theo px màn hình — mọi kích thước của kiểu này tính theo nó
  const D = Math.max(1, (c.cutY - head.y) * s)
  const target = { x: spot.x + dir * VRM_PEEK.sideOut * D, y: spot.lineY }
  const [hx, hy] = L(head.x - P.x, head.y - P.y)
  const dEnd = { x: (target.x - c.left) / s - P.x - hx, y: (target.y - c.top) / s - P.y - hy }
  const dStart = { x: dEnd.x - (dir * VRM_PEEK.sideSlide * D) / s, y: dEnd.y }
  const a = { x: P.x - c.w / 2, y: P.y - c.h / 2 }
  const corners: [number, number][] = [
    [spot.clip.left, spot.clip.top],
    [spot.clip.right, spot.clip.top],
    [spot.clip.right, spot.clip.bottom],
    [spot.clip.left, spot.clip.bottom]
  ]
  const frame = (d: { x: number; y: number }): { transform: string; clipPath: string } => {
    const pts = corners.map(([X, Y]) => {
      const [qx, qy] = Linv((X - c.left) / s - P.x - d.x, (Y - c.top) / s - P.y - d.y)
      return `${px(P.x + qx)} ${px(P.y + qy)}`
    })
    return {
      transform: `translate(${px(d.x)}, ${px(d.y)}) translate(${px(a.x)}, ${px(a.y)}) rotate(${deg}deg) scaleX(${m}) translate(${px(-a.x)}, ${px(-a.y)})`,
      clipPath: `polygon(${pts.join(', ')})`
    }
  }
  const from = frame(dStart)
  const to = frame(dEnd)
  return {
    rise: [
      { offset: 0, ...from, easing: SIDE_OUT_EASING },
      { offset: 1, ...to }
    ],
    sink: [
      { offset: 0, ...to, easing: SINK_EASING },
      { offset: 1, ...from }
    ],
    head: target,
    mirror
  }
}

/**
 * Chìm xuống vòng sáng ở chỗ cũ — ngược lượt xuất hiện: đường cắt kéo lên mặt sàn (mũi chân lùi vào
 * vòng), rồi canvas trượt xuống sau đường cắt đứng yên ở tâm vòng.
 *
 * `groundY` = tâm vòng (mặt sàn), `frontY` = mép trước của vòng, tính từ mép trên canvas.
 */
export function peekHomeSinkKeyframes(canvasH: number, groundY: number, frontY: number): IntroKeyframe[] {
  const h = Math.max(1, canvasH)
  const g = clamp(groundY, 0, h)
  const f = clamp(frontY, g, h)
  return [
    { offset: 0, transform: 'translateY(0px)', clipPath: `inset(0px 0px ${px(h - f)} 0px)`, easing: 'ease-in' },
    { offset: 0.1, transform: 'translateY(0px)', clipPath: `inset(0px 0px ${px(h - g)} 0px)`, easing: SINK_EASING },
    { offset: 1, transform: `translateY(${px(g)})`, clipPath: `inset(0px 0px ${px(h)} 0px)` }
  ]
}
