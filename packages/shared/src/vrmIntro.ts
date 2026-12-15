/**
 * F70 — nhân vật XUẤT HIỆN: trồi lên từ vòng sáng dưới chân, có cột sáng hắt lên, rồi vẫy tay chào.
 *
 * Ở đây chỉ có phần tính toán (mốc thời gian, khung hình của lượt trồi lên, tư thế tay lúc vẫy) —
 * thứ dễ sai và test được. Phần chạy animation nằm ở renderer (`VrmStageShell` + `vrmStage.ts`).
 *
 * Vì sao trồi lên bằng `transform` + `clip-path` của CANVAS chứ không trong cảnh 3D: khung nhân
 * vật căn theo bề ngang đo từ pixel đã vẽ (`measureDrawn`). Hạ model xuống dưới sàn hay dùng mặt
 * phẳng cắt thì phép đo chỉ thấy nửa người và khung căn sai. Dịch/cắt ở lớp DOM thì bản vẽ WebGL
 * không đổi gì, và trình duyệt ghép lớp trên GPU — không thêm lượt vẽ nào.
 */

/** Mốc thời gian (ms tính từ lúc bắt đầu). Tổng 1,8 giây theo yêu cầu. */
export const VRM_INTRO = {
  totalMs: 1800,
  /** Vòng sáng nở ra từ một điểm, xoay nhanh và sáng hơn thường. */
  ringInMs: 400,
  /** Nhân vật trồi lên. Bắt đầu khi vòng đã gần mở hết, để thấy người chui RA KHỎI vòng. */
  riseStartMs: 300,
  riseEndMs: 1400,
  /** Cột sáng hắt lên từ vòng, tắt dần ở cuối. */
  beamStartMs: 150,
  beamEndMs: 1650,
  /**
   * Bắt đầu vẫy tay khi người đã lên gần hết. Cái vẫy kéo dài hơn mốc 1,8 giây (`VRM_WAVE`): gói
   * vào 0,4 giây cuối thì chỉ kịp giơ tay lên rồi hạ, không thành cái vẫy.
   */
  waveStartMs: 1150
} as const

export interface IntroKeyframe {
  offset: number
  transform: string
  clipPath: string
  easing?: string
}

const px = (n: number): string => `${Math.round(n * 10) / 10}px`

/**
 * Nhịp trồi lên: khởi đầu chậm (đang "chui" qua cửa), đi đều, chậm lại khi tới nơi. Đường ease-out
 * mạnh (bản đầu) đẩy 89% quãng đường vào 0,3 giây đầu — đo trên ảnh chụp, nhìn như bật lên chứ
 * không phải chui lần lần lên như user tả.
 */
const RISE_EASING = 'cubic-bezier(0.45, 0.05, 0.35, 1)'

/**
 * Khung hình của lượt trồi lên (Web Animations API), theo pixel CSS của canvas.
 *
 * - `groundY`: tâm vòng sáng (mặt sàn) tính từ mép trên canvas.
 * - `frontY`: mép TRƯỚC của vòng — mũi chân thò về phía camera nên nằm thấp hơn tâm vòng.
 *
 * Canvas trượt từ dưới lên trong khi đường cắt ĐỨNG YÊN trên màn hình ở mặt sàn: phần thân còn
 * dưới đường đó coi như chưa ra khỏi cửa. Muốn đường cắt đứng yên thì cạnh dưới của vùng còn hiện
 * (tính trong khung của chính canvas, trước khi dịch) phải là `groundY − dịch`, tức `inset` đáy =
 * `canvasH − groundY + dịch`. Hai đại lượng cùng tuyến tính theo độ dịch và cùng một easing, nên
 * giữa hai khung hình trình duyệt nội suy vẫn giữ đúng quan hệ đó.
 *
 * Khung cuối hạ đường cắt xuống mép trước của vòng để mũi chân không bị xén. Hết animation thì
 * trình duyệt tự bỏ cả `transform` lẫn `clip-path` (không `fill: forwards`).
 */
export function introRiseKeyframes(canvasH: number, groundY: number, frontY: number): IntroKeyframe[] {
  const h = Math.max(1, canvasH)
  const g = Math.min(h, Math.max(0, groundY))
  const f = Math.min(h, Math.max(g, frontY))
  // Dịch xuống đúng bằng khoảng từ đỉnh canvas tới mặt sàn: ở khung đầu không còn gì lọt qua đường cắt
  const drop = g
  return [
    { offset: 0, transform: `translateY(${px(drop)})`, clipPath: `inset(0px 0px ${px(h)} 0px)`, easing: RISE_EASING },
    { offset: 0.88, transform: 'translateY(0px)', clipPath: `inset(0px 0px ${px(h - g)} 0px)`, easing: 'ease-out' },
    { offset: 1, transform: 'translateY(0px)', clipPath: `inset(0px 0px ${px(h - f)} 0px)` }
  ]
}

/** Vẫy tay chào. Đơn vị độ dài tính theo chiều dài cả cánh tay (vai → cổ tay) nên đúng mọi model. */
export const VRM_WAVE = {
  durationSec: 1.9,
  rampInSec: 0.38,
  rampOutSec: 0.45,
  /** Số lần lắc mỗi giây. */
  hz: 2,
  /** Biên độ lắc ngang của bàn tay, theo chiều dài tay. */
  swingFrac: 0.16,
  /** Bàn tay giơ lên so với vai: ra ngoài, lên trên, ra trước. */
  outFrac: 0.42,
  upFrac: 0.33,
  forwardFrac: 0.08
} as const

const smooth = (x: number): number => {
  const t = Math.min(1, Math.max(0, x))
  return t * t * (3 - 2 * t)
}

/** Trọng số trộn tư thế vẫy (0 = tay để nghỉ, 1 = vẫy hẳn). Lên và xuống mượt, ngoài lượt = 0. */
export function waveWeight(sec: number): number {
  const w = VRM_WAVE
  if (!(sec > 0) || sec >= w.durationSec) return 0
  return Math.min(smooth(sec / w.rampInSec), smooth((w.durationSec - sec) / w.rampOutSec))
}

export interface V3Like {
  x: number
  y: number
  z: number
}

/**
 * Tư thế tay đang vẫy, trong khung model (+Y lên, +Z ra trước, `sideX` = dấu phía ngoài của tay đó):
 *
 * - `target`: đích cổ tay cho IK — cạnh đầu, ra ngoài vai, lắc ngang quanh khuỷu.
 * - `pole`: hướng khuỷu — ra ngoài và xuống, như người giơ tay chào (không chĩa ra sau).
 * - `palm`: hướng lòng bàn tay — ra trước, hơi ngửa lên, để người đối diện thấy bàn tay.
 *
 * Biên độ lắc nhân thêm trọng số lên: lúc tay còn đang giơ lên thì chưa lắc.
 */
export function wavePose(sideX: number, shoulder: V3Like, armLen: number, sec: number): { target: V3Like; pole: V3Like; palm: V3Like } {
  const w = VRM_WAVE
  const L = Math.max(0.01, armLen)
  const swing = Math.sin(2 * Math.PI * w.hz * Math.max(0, sec - w.rampInSec * 0.5)) * w.swingFrac * L * smooth(sec / w.rampInSec)
  const target = {
    x: shoulder.x + sideX * w.outFrac * L + swing,
    // Lắc sang hai bên thì bàn tay đi trên cung tròn quanh khuỷu: hạ xuống một chút
    y: shoulder.y + w.upFrac * L - Math.abs(swing) * 0.35,
    z: shoulder.z + w.forwardFrac * L
  }
  const pn = Math.hypot(0.45, 1, 0.15)
  const an = Math.hypot(0.15, 1)
  return {
    target,
    pole: { x: (sideX * 0.45) / pn, y: -1 / pn, z: 0.15 / pn },
    palm: { x: 0, y: 0.15 / an, z: 1 / an }
  }
}
