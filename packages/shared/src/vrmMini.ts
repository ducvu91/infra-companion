/**
 * Dạng BONG BÓNG của nhân vật 3D: khung tròn chỉ thấy đầu và vai, kéo đi được, thu gọn được.
 *
 * Nhẹ hơn dạng toàn thân vì canvas nhỏ hơn hẳn (số điểm ảnh phải vẽ mỗi khung hình giảm theo), và
 * lúc thu gọn thì sân khấu DỪNG vẽ — chấm tròn là khung hình cuối cùng được trình duyệt co lại.
 *
 * Hình học ở đây, phần chạm DOM/WebGL ở `useVrmMini.ts` và `vrmStage.ts` (renderer). Test ở
 * `packages/core/src/vrm/mini.test.ts` vì vitest chỉ quét `packages/core`.
 */

/** Đường kính bong bóng (px) — Ctrl + lăn chuột để đổi. */
export const VRM_MINI_SIZE_DEFAULT = 136
export const VRM_MINI_SIZE_MIN = 96
export const VRM_MINI_SIZE_MAX = 240
const VRM_MINI_SIZE_STEP = 12
/** Đường kính lúc thu gọn. */
export const VRM_MINI_DOT = 48
/** Chừa quanh mép cửa sổ. */
export const VRM_MINI_EDGE = 12
/** Nhích quá chừng này mới là KÉO; dưới đó là một cú bấm tay hơi rung. */
export const VRM_MINI_DRAG_PX = 5

/** Đọc cỡ đã lưu: số rác → mặc định, ngoài dải → kẹp. */
export function cleanMiniSize(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return VRM_MINI_SIZE_DEFAULT
  return Math.round(Math.min(VRM_MINI_SIZE_MAX, Math.max(VRM_MINI_SIZE_MIN, v)))
}

/** Một nấc lăn chuột: lăn lên (deltaY âm) là to ra, cùng chiều với `zoomStep`. */
export function miniSizeStep(current: number, deltaY: number): number {
  if (deltaY === 0) return cleanMiniSize(current)
  return cleanMiniSize(cleanMiniSize(current) + (deltaY < 0 ? VRM_MINI_SIZE_STEP : -VRM_MINI_SIZE_STEP))
}

export interface MiniPoint {
  x: number
  y: number
}

/** Khoảng bong bóng được phép nằm: cả cửa sổ, trừ lề quanh mép và thanh trạng thái ở đáy. */
export interface MiniArea {
  viewportW: number
  viewportH: number
  /** Chiều cao thanh trạng thái — bong bóng không đè lên nó. */
  bottomReserve: number
  /** Bề ngang cột dock AI bên phải đang mở; 0 = đóng. */
  dockW: number
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

function freeSpan(size: number, a: MiniArea): MiniPoint {
  return {
    x: Math.max(0, a.viewportW - size - VRM_MINI_EDGE * 2),
    y: Math.max(0, a.viewportH - a.bottomReserve - size - VRM_MINI_EDGE * 2)
  }
}

/**
 * Vị trí đã lưu → góc trên trái (px).
 *
 * Lưu theo PHẦN của khoảng còn trống (0 = sát mép trái/trên, 1 = sát mép phải/dưới), không theo tỉ lệ
 * cửa sổ: cùng một số dùng được cho mọi cỡ. Bong bóng nằm ở góc thì đổi cỡ, thu gọn hay đổi cửa sổ
 * vẫn nằm đúng góc đó — và không có giá trị nào đẩy nó ra ngoài màn hình.
 *
 * `null` = chưa kéo lần nào → góc dưới bên phải, như dạng toàn thân.
 *
 * Dock AI mở mà đè lên bong bóng thì nép sang trái dock; không đè thì đứng yên.
 */
export function miniBoxAt(frac: MiniPoint | null, size: number, area: MiniArea): MiniPoint {
  const span = freeSpan(size, area)
  const f = frac ?? { x: 1, y: 1 }
  const x = VRM_MINI_EDGE + clamp01(f.x) * span.x
  const y = VRM_MINI_EDGE + clamp01(f.y) * span.y
  const rightmost = area.viewportW - area.dockW - size - VRM_MINI_EDGE
  return {
    x: Math.round(area.dockW > 0 ? Math.max(VRM_MINI_EDGE, Math.min(x, rightmost)) : x),
    y: Math.round(y)
  }
}

/** Ngược lại của `miniBoxAt` — gọi trong lúc kéo và lúc thả tay. Ra ngoài mép thì kẹp về mép. */
export function miniFracOf(box: MiniPoint, size: number, area: MiniArea): MiniPoint {
  const span = freeSpan(size, area)
  return {
    x: span.x > 0 ? clamp01((box.x - VRM_MINI_EDGE) / span.x) : 1,
    y: span.y > 0 ? clamp01((box.y - VRM_MINI_EDGE) / span.y) : 1
  }
}

/** Con trỏ có trong hình TRÒN không. Toạ độ chuẩn hoá [-1, 1] theo khung vuông của bong bóng. */
export function inMiniCircle(nx: number, ny: number): boolean {
  return nx * nx + ny * ny <= 1
}

export interface BustInput {
  /** Đỉnh đầu (gồm tóc, mũ, tai), đơn vị scene, chân = 0. */
  topY: number
  /** Xương cổ / xương đầu ở tư thế nghỉ; `null` = model không khai. */
  neckY: number | null
  headY: number | null
}

/**
 * Khung hình ĐẦU–VAI: tâm ngắm và chiều cao camera phải lấy.
 *
 * Đo theo chiều dài đầu của CHÍNH model (cổ → đỉnh đầu), không theo tỉ lệ thân: model chibi đầu to
 * bằng nửa người, model người lớn đầu bằng một phần bảy — một tỉ lệ cố định thì chibi bị cắt trán
 * còn người lớn lọt tới tận hông.
 */
export function bustFrame({ topY, neckY, headY }: BustInput): { targetY: number; frameH: number } {
  const base = neckY ?? headY ?? topY * 0.84
  const raw = topY - base
  // Số đo vô lý (xương nằm trên đỉnh đầu, NaN) → ước theo thân người, còn hơn camera chui vào mặt
  const head = Number.isFinite(raw) && raw > topY * 0.05 ? raw : topY * 0.16
  const top = topY + head * 0.12
  // Dừng ngay dưới vai, như ảnh thẻ. Đã thử lấy sâu hơn (0,5 và 0,78): model mặc váy hở vai thì
  // khung tròn thành khung ngực, còn mặt — thứ duy nhất cần nhìn ở cỡ này — lại nhỏ đi.
  const bottom = topY - head - head * 0.34
  return { targetY: (top + bottom) / 2, frameH: top - bottom }
}

/**
 * Camera bám theo đầu bao nhiêu, theo từng trục. `offset` = đầu đã rời chỗ nghỉ bao xa.
 *
 * Trong `dead` thì KHÔNG bám: đu đưa, nghiêng đầu, gật gù phải nhìn thấy được, bám sát là đầu đứng
 * im như dán vào kính. Quá đó thì bám phần dư: clip cúi xin lỗi hay nhảy ăn mừng đưa đầu đi cả gang
 * tay, không bám là bong bóng còn mỗi cái lưng hoặc trống trơn.
 */
export function bustFollow(offset: number, dead: number): number {
  if (!Number.isFinite(offset)) return 0
  if (offset > dead) return offset - dead
  if (offset < -dead) return offset + dead
  return 0
}

/**
 * Một bước của camera bám đầu, theo từng trục: chỗ đứng hiện tại → chỗ đứng kế tiếp.
 *
 * `k` (0..1) là giảm chấn: chuyển động chậm thì camera trôi theo mượt. Nhưng chỉ giảm chấn thì clip
 * giật mình đưa đầu đi 20 cm trong hai phần mười giây là camera trễ, mặt tụt nửa khung — nên có trần:
 * mặt không bao giờ lệch khỏi tâm quá `max`, chạm trần thì camera đi cùng tốc độ với mặt.
 */
export function bustChase(shift: number, offset: number, o: { dead: number; max: number; k: number }): number {
  if (!Number.isFinite(offset)) return shift
  const next = shift + (bustFollow(offset, o.dead) - shift) * o.k
  return Math.max(offset - o.max, Math.min(offset + o.max, next))
}

export type MiniAlert = 'critical' | 'warning' | 'success'

/** Bong bóng thoại này có đáng để lại dấu trên chấm thu gọn không; `null` = chuyện thường. */
export function miniAlertOf(b: { severity: 'info' | 'warning' | 'critical'; tone?: 'success' } | null): MiniAlert | null {
  if (!b) return null
  if (b.tone === 'success') return 'success'
  return b.severity === 'info' ? null : b.severity
}

/**
 * Trang trí cập nhật nhiều nhất chừng này lần mỗi giây, thưa hơn canvas.
 *
 * Đo trên bong bóng 136px, canvas 30 FPS: đứng yên 1,7% GPU, trang trí cập nhật MỖI khung 3,7%. Bỏ
 * riêng quầng, viền, đốm hay sao đều không đổi mấy (3,2–4,2%) — tốn là vì CÓ thay đổi DOM ngoài canvas
 * trong khung đó (trình duyệt mất đường vẽ nhanh chỉ-canvas), không phải vì thay đổi to hay nhỏ. Nên
 * giảm số khung có thay đổi; toàn chuyển động chậm, ~10 lần/giây vẫn mượt.
 */
export const MINI_DECO_FPS = 12

/** Nhịp trang trí của bong bóng (giây một vòng). */
export const MINI_DECO = {
  breathe: 4.8,
  /** Lỗi nặng: quầng sáng thở dồn dập. */
  breatheCritical: 1.4,
  ripple: 1.6,
  rim: 16,
  orbit: 14,
  twinkle: 3.6
} as const

/**
 * Sao lấp lánh quanh viền: [góc (độ, 0 = bên phải, chiều kim đồng hồ), khoảng cách / bán kính, cỡ (px),
 * độ trễ (s)]. Chừa góc trên phải: chỗ đó là nút thu gọn. Độ trễ rải đều trong một nhịp để lúc nào
 * cũng có sao đang sáng mà không bao giờ cả năm cùng sáng.
 */
export const MINI_SPARKLES: readonly (readonly [number, number, number, number])[] = [
  [-150, 1.14, 11, 0],
  [-100, 1.1, 6, 2.9],
  [165, 1.12, 7, 1.1],
  [120, 1.13, 8, 2.1],
  [12, 1.13, 9, 0.6]
]

export interface MiniDecoPose {
  halo: { opacity: number; scale: number }
  /** Gợn sóng loang ra ngoài viền — chỉ dùng khi có lỗi nặng. */
  ripple: { opacity: number; scale: number }
  /** Góc xoay của viền chuyển sắc. */
  rimDeg: number
  /** Góc của đốm sáng trên vành quỹ đạo. */
  orbitDeg: number
  sparkles: { opacity: number; scale: number; deg: number }[]
}

/** Phần lẻ trong [0, 1), kể cả số âm. */
const frac = (x: number): number => x - Math.floor(x)
/** 0 → 1 → 0 mềm trong một nhịp. */
const swell = (p: number): number => (1 - Math.cos(2 * Math.PI * p)) / 2

/**
 * Trang trí của bong bóng tại thời điểm `t` (giây). Nơi gọi tự áp vào DOM ngay sau mỗi lần vẽ nhân
 * vật — xem `VrmStage.onFrame` vì sao không dùng hoạt ảnh CSS.
 */
export function miniDecoPose(t: number, critical: boolean): MiniDecoPose {
  const now = Number.isFinite(t) ? t : 0
  const b = swell(frac(now / (critical ? MINI_DECO.breatheCritical : MINI_DECO.breathe)))
  const r = frac(now / MINI_DECO.ripple)
  return {
    halo: { opacity: 0.55 + 0.4 * b, scale: 0.97 + 0.06 * b },
    ripple: { opacity: 0.85 * (1 - r), scale: 1 + 0.4 * (1 - (1 - r) * (1 - r)) },
    rimDeg: frac(now / MINI_DECO.rim) * 360,
    orbitDeg: frac(now / MINI_DECO.orbit) * 360,
    sparkles: MINI_SPARKLES.map(([, , , delay]) => {
      const v = swell(frac((now - delay) / MINI_DECO.twinkle))
      return { opacity: v, scale: 0.2 + 0.8 * v, deg: 45 * v }
    })
  }
}
