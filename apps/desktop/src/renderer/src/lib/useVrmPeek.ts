import { useCallback, useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react'
import {
  VRM_PEEK,
  introRiseKeyframes,
  peekDelayMs,
  peekHomeSinkKeyframes,
  peekSideFrames,
  peekSpotRiseKeyframes,
  peekSpotSinkKeyframes,
  pickPeekSpot,
  vrmBodyRect,
  type IntroKeyframe,
  type PeekCanvas,
  type PeekRect,
  type PeekSpot
} from '@infra/shared'
import type { VrmMotionApi } from './useVrmMotion'
import type { VrmStage } from './vrmStage'
import { GREET_EXPRESSIONS, VRM_RING_RADIUS_FRAC } from './useVrmIntro'

/**
 * Khung nào trong app được tính là "cửa sổ" cho nhân vật ló lên: thẻ (`ui-card` — Dashboard, trang
 * Hosts…) và những khung tự đánh dấu `data-vrm-peek` (vùng tab chính, cột host, panel đáy, pane
 * terminal, thẻ monitoring). Kích thước và chỗ trống do `pickPeekSpot` xét, ở đây chỉ gom ứng viên.
 *
 * Bản đầu chỉ có thẻ + pane terminal và chỉ ló ở MÉP DƯỚI: ở màn hình terminal chỉ có đúng một khung
 * nên lần nào cũng trồi lên một chỗ — user thấy ngay. Nay có thêm vùng lớn và kiểu trồi giữa khung.
 */
const PEEK_TARGETS = '.ui-card, [data-vrm-peek]'
/**
 * Bề ngang phần lộ ra (đầu, vai, cánh tay đang vẫy) so với hộp thân người `vrmBodyRect` — hộp đó tính
 * cả hai tay buông xuôi và lề. Đo trên model thật lúc vẫy: chừng 0,52; lấy 0,6 cho chừa tay.
 */
const PEEK_SHOW_W = 0.6
/** Thanh trạng thái dưới đáy cửa sổ — trùng `STATUSBAR_H` của VrmPanel. Ló từ mép của nó thì chân chìm vào chữ. */
const STATUSBAR_H = 24

/**
 * Bước của lượt ló, cho hiệu ứng canh theo: vòng mở (`open`, người còn dưới đất) → trồi lên (`rise`)
 * → vẫy (`hold`) → chìm (`leave`) → vòng khép (`close`).
 */
export type PeekPhase = 'open' | 'rise' | 'hold' | 'leave' | 'close'

/** Chỗ ló cho lớp hiệu ứng (`VrmPeekPortal` / `VrmPeekFx`). Mọi số là px toạ độ cửa sổ. */
export interface PeekPortal {
  /** Kiểu ló (xem `PeekSpot.kind`): `side` không có vòng sáng, thay bằng đường sáng dọc mép. */
  kind: PeekSpot['kind']
  /** `side`: đầu thò ra phía nào (`1` = phải). */
  dir: 1 | -1
  /** `side`: đoạn mép dọc phát sáng (đã kẹp trong khung đích). */
  seamTop: number
  seamBottom: number
  /** Tâm vòng sáng = giữa đường cắt. Kiểu `side`: x = mép dọc, y = tâm đầu. */
  x: number
  y: number
  rx: number
  ry: number
  /** Chiều cao phần lộ ra (đỉnh đầu → ngực) — cột sáng, vòng quỹ đạo, cánh hoa canh theo. */
  showH: number
  /** Tâm đầu khi đã trồi hết, và khoảng ngực → tâm đầu — dấu "!", bong bóng, lấp lánh đặt theo. */
  headX: number
  headY: number
  headD: number
  phase: PeekPhase
}

interface Plan {
  canvas: PeekCanvas
  spot: PeekSpot
  /** Kiểu nghiêng từ mép dọc: khung hình đã tính sẵn. `null` = kiểu trồi lên. */
  side: ReturnType<typeof peekSideFrames> | null
  /** Mặt sàn và mép trước vòng sáng ở chỗ cũ, theo toạ độ canvas. */
  groundY: number
  frontY: number
  portal: Omit<PeekPortal, 'phase'>
}

/**
 * Nhân vật thỉnh thoảng (2–3 phút một lần, chỉ khi user đang rảnh) chìm xuống vòng sáng, trồi lên ở
 * mép dưới một khung khác hoặc từ một vòng sáng giữa khung — chỉ lộ đầu và ngực — vẫy tay, rồi chìm
 * xuống và trồi lại chỗ cũ. Mỗi lần một chỗ, cách xa chỗ lần trước.
 *
 * **Chỉ dịch/cắt CANVAS** (`transform` + `clip-path` qua Web Animations), không đụng thẻ nhân vật:
 * thẻ là của đi dạo (`translate`/`scale`) và kéo tay (`left`/`top`). Ba thứ cùng ghi một thuộc tính
 * là đè mất của nhau — đúng họ lỗi "đi dạo xong menu văng ra ngoài màn hình". Đo vị trí từ
 * `getBoundingClientRect()` của canvas nên nhân vật đang đứng lệch chỗ hay đang phóng to vẫn đúng.
 *
 * Mọi animation dùng `fill: 'forwards'` để giữ chỗ giữa các bước và bị **huỷ hết** khi xong — huỷ là
 * canvas về đúng chỗ, không có gì bám lại. Bị tắt giữa chừng (mở cài đặt, đổi model, đóng nhân vật)
 * cũng huỷ hết ngay. User thao tác giữa chừng thì không giật về: mọi bước còn lại chạy nhanh gấp
 * `VRM_PEEK.hurry` lần, đang trồi thì đảo chiều chìm lại.
 *
 * Chi phí: không thêm model, context hay lượt vẽ WebGL nào; chọn chỗ là một lần `querySelectorAll` +
 * đo hộp mỗi 2–3 phút.
 */
export function useVrmPeek(opts: {
  stage: VrmStage | null
  /** Setting bật + đang đứng tự do (không khung, không cài đặt, không dock) + máy không bật giảm chuyển động. */
  enabled: boolean
  /** Thẻ nhân vật — để bỏ chính nó khỏi danh sách khung đích. */
  panelRef: RefObject<HTMLDivElement | null>
  /** Có gì đang mở / đang diễn (menu, chat, bong bóng, công cụ…) — KHÔNG gồm chính lượt ló. Đọc mỗi lần. */
  blockedRef: MutableRefObject<boolean>
  /** Cờ bận dùng chung với đi dạo / clip idle / gợi ý — đặt `true` ngay lúc bắt đầu, trước cả lượt render. */
  busyRef: MutableRefObject<boolean>
  strollingRef: MutableRefObject<boolean>
  motion: VrmMotionApi
  /** Góc xoay user chọn — lúc ló nhân vật quay thẳng ra, về chỗ cũ thì trả lại góc này. */
  restRotationRef: MutableRefObject<number>
}): { active: boolean; portal: PeekPortal | null; trigger: (kind?: PeekSpot['kind']) => void } {
  const { stage, enabled, panelRef, blockedRef, busyRef, strollingRef, restRotationRef } = opts
  const [active, setActive] = useState(false)
  const [portal, setPortal] = useState<PeekPortal | null>(null)
  const motionRef = useRef(opts.motion)
  motionRef.current = opts.motion
  /** Chỗ vừa ló lần trước — lần sau chọn chỗ cách xa nếu có. */
  const lastSpot = useRef<{ x: number; y: number } | null>(null)
  const triggerRef = useRef<(kind?: PeekSpot['kind']) => void>(() => {})

  useEffect(() => {
    if (!enabled || !stage) return
    const canvas = stage.canvas
    let alive = true
    let timer = 0
    let lastInput = performance.now()
    let run: { hurry: () => void } | null = null
    /** Animation CỦA LƯỢT LÓ đang giữ canvas — huỷ đúng những cái này, đừng đụng lượt xuất hiện. */
    const mine: Animation[] = []

    const schedule = (ms: number): void => {
      clearTimeout(timer)
      timer = window.setTimeout(() => tryStart(false), ms)
    }

    /** Đo mọi thứ cần cho một lượt. `null` = lần này không ló được (không có chỗ, đang đo dở). */
    /** `prefer`: chỉ nhận kiểu ló này (console/harness muốn xem đúng một kiểu); không có chỗ cho kiểu đó thì thôi. */
    const plan = (prefer?: PeekSpot['kind']): Plan | null => {
      const cr = canvas.getBoundingClientRect()
      const h = canvas.clientHeight
      const w = canvas.clientWidth
      if (cr.width === 0 || h === 0 || w === 0) return null
      const scale = cr.height / h
      const chest = stage.projectBones(['upperChest', 'chest']) ?? stage.projectBones(['spine'])
      const hips = stage.projectBones(['hips'])
      const head = stage.projectBones(['head'])
      // Ló tới NGỰC: đủ thấy đầu, vai và cánh tay vẫy; "lú ra xíu phần thân với đầu" như user tả
      const cutY = chest ? ((1 - chest.ny) / 2) * h : 0.36 * h
      const cx = hips ? ((hips.nx + 1) / 2) * w : w / 2
      const hipY = hips ? ((1 - hips.ny) / 2) * h : 0.55 * h
      const e = stage.groundEllipse(VRM_RING_RADIUS_FRAC)
      if (![cutY, cx, e.cy, e.ry, e.rx].every(Number.isFinite)) return null
      const body = vrmBodyRect({ left: cr.left, top: cr.top, width: cr.width, height: cr.height })
      const panel = panelRef.current
      const els = [...document.querySelectorAll<HTMLElement>(PEEK_TARGETS)].filter(
        (el) => !el.closest('[data-vrm-overlay]') && !(panel && panel.contains(el)) && el.getClientRects().length > 0
      )
      const rects: PeekRect[] = els.map((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }
      })
      const view = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight - STATUSBAR_H }
      const home = { left: body.left, top: cr.top, right: body.left + body.width, bottom: cr.bottom }
      const showH = cutY * scale
      const showW = body.width * PEEK_SHOW_W
      // Vòng ở chỗ ló nhỏ hơn vòng ở chỗ cũ, cùng độ dẹt phối cảnh
      const baseRx = (e.rx * scale) / 1.6
      const flat = e.ry / Math.max(1, e.rx)
      const ringRy = baseRx * flat
      // Đầu trên canvas, và khoảng ngực → tâm đầu theo px màn hình (kiểu nghiêng và lớp hiệu ứng canh theo)
      const hx = head ? ((head.nx + 1) / 2) * w : cx
      const hy = head ? ((1 - head.ny) / 2) * h : cutY * 0.4
      const headD = Math.max(20, (cutY - hy) * scale)
      const geo: PeekCanvas = { left: cr.left, top: cr.top, w, h, scale, cx, cutY, hipY, headX: hx, headY: hy }
      // Vài lần thử: chỗ được chọn có thể đang bị thứ khác đè (toast, bảng nổi) hoặc bị vùng cuộn cắt
      // mất một phần — `getBoundingClientRect` không biết cả hai, nên hỏi thẳng trình duyệt: đường cắt,
      // hai vai, giữa ngực, đỉnh đầu (và nửa trước vòng sáng nếu trồi giữa khung). Điểm nào không rơi
      // vào khung đích là bỏ chỗ đó, bốc chỗ khác — có thể vẫn khung đó, ở độ cao khác.
      for (let tries = 0; tries < (prefer ? 60 : 8); tries++) {
        const spot = pickPeekSpot({ candidates: rects, view, home, showW, showH, ringRy, headD, last: lastSpot.current }, Math.random)
        if (!spot) return null
        if (prefer && spot.kind !== prefer) continue
        const el = els[spot.index]!
        const y0 = spot.lineY - 3
        const half = showW / 2
        const probes: [number, number][] = []
        if (spot.kind === 'side') {
          // Đầu, đỉnh đầu, tay vẫy, vai — tất cả ở phía lộ ra, sát mép
          const dx = (k: number): number => spot.x + (spot.dir ?? 1) * k * headD
          probes.push(
            [dx(0.15), spot.lineY],
            [dx(0.75), spot.lineY],
            [dx(0.6), spot.lineY - headD],
            [dx(1.6), spot.lineY - 0.4 * headD],
            [dx(0.3), spot.lineY + 1.2 * headD]
          )
        } else {
          probes.push(
            [spot.x, y0],
            [spot.x - half, y0],
            [spot.x + half, y0],
            [spot.x, spot.lineY - showH / 2],
            [spot.x, spot.lineY - showH + 3]
          )
        }
        if (spot.kind === 'floor') probes.push([spot.x, spot.lineY + ringRy * 0.7])
        if (probes.every(([x, y]) => {
          const hit = document.elementFromPoint(x, y)
          return hit !== null && el.contains(hit)
        })) {
          // Khung hẹp (cột host): co vòng lại cho khỏi tràn ra ngoài, nhưng không hẹp hơn phần lộ ra
          const rx = Math.max(half, Math.min(baseRx, spot.x - spot.clip.left, spot.clip.right - spot.x))
          const side = spot.kind === 'side' ? peekSideFrames(geo, spot) : null
          return {
            canvas: geo,
            spot,
            side,
            groundY: e.cy,
            frontY: e.cy + e.ry,
            portal: {
              kind: spot.kind,
              dir: spot.dir ?? 1,
              seamTop: Math.max(spot.clip.top, spot.lineY - 1.7 * headD),
              seamBottom: Math.min(spot.clip.bottom, spot.lineY + 2 * headD),
              x: spot.x,
              y: spot.lineY,
              rx,
              ry: rx * flat,
              showH,
              // Kiểu trồi lên: ngực nằm đúng đường cắt, đầu cách ngực đúng như trên canvas
              headX: side ? side.head.x : spot.x + (hx - cx) * scale,
              headY: side ? side.head.y : spot.lineY - headD,
              headD
            }
          }
        }
      }
      return null
    }

    const go = async (p: Plan): Promise<void> => {
      let speed = 1
      let hurried = false
      /** Animation đang chạy và bước hiện tại — để `hurry` biết nên tua nhanh hay đảo chiều. */
      let current: Animation | null = null
      let phase: 'homeSink' | 'under' | 'rise' | 'hold' | 'away' | 'homeRise' = 'homeSink'
      let wake: (() => void) | null = null
      const play = (frames: IntroKeyframe[], ms: number): Animation => {
        const a = canvas.animate(
          frames.map((k): Keyframe => ({ ...k })),
          { duration: ms, fill: 'forwards' }
        )
        if (speed !== 1) a.updatePlaybackRate(speed)
        // Bước mới đã giữ canvas — bỏ bước trước cho khỏi chồng chất
        for (const old of mine.splice(0)) old.cancel()
        mine.push(a)
        current = a
        return a
      }
      const done = (a: Animation): Promise<void> => a.finished.then(
        () => {},
        () => {}
      )
      const wait = (ms: number): Promise<void> =>
        new Promise((resolve) => {
          const t = window.setTimeout(() => {
            wake = null
            resolve()
          }, ms / speed)
          wake = () => {
            clearTimeout(t)
            wake = null
            resolve()
          }
        })

      run = {
        hurry: () => {
          if (hurried) return
          hurried = true
          speed = VRM_PEEK.hurry
          if (phase === 'homeSink' || phase === 'rise') {
            // Đang chìm / đang trồi → đảo chiều cho về chỗ vừa rời, đừng đi tiếp
            current?.updatePlaybackRate(-speed)
          } else {
            current?.updatePlaybackRate(speed)
          }
          wake?.()
        }
      }
      busyRef.current = true
      setActive(true)
      try {
        // 1. Chìm xuống vòng sáng ở chỗ cũ
        await done(play(peekHomeSinkKeyframes(p.canvas.h, p.groundY, p.frontY), VRM_PEEK.sinkMs))
        if (!alive || hurried) return // bị gọi về lúc đang chìm: đã đảo chiều trồi lại rồi
        // 2. Dưới đất: quay thẳng ra (lúc này không ai thấy), mở vòng sáng ở chỗ đích
        phase = 'under'
        stage.setRotationY(0)
        // Canvas lật gương (ló sang phải từ mép dọc): nhìn theo chuột phải đảo trục ngang — xem VrmPanel
        if (p.side?.mirror) canvas.dataset['peekMirror'] = '1'
        setPortal({ ...p.portal, phase: 'open' })
        await wait(VRM_PEEK.underMs)
        if (!alive) return
        if (!hurried) {
          // 3. Trồi lên tới ngực ở chỗ đích
          phase = 'rise'
          setPortal({ ...p.portal, phase: 'rise' })
          await done(play(p.side ? p.side.rise : peekSpotRiseKeyframes(p.canvas, p.spot), VRM_PEEK.riseMs))
          if (!alive) return
          if (!hurried) {
            // 4. Vẫy tay chào
            phase = 'hold'
            setPortal({ ...p.portal, phase: 'hold' })
            stage.greet()
            stage.playExpression(GREET_EXPRESSIONS)
            await wait(VRM_PEEK.holdMs)
            if (!alive) return
            // 5. Chìm xuống ở khung đích (bị gọi về lúc đang trồi thì animation đã đảo chiều, khỏi chìm)
            phase = 'away'
            setPortal({ ...p.portal, phase: 'leave' })
            await done(play(p.side ? p.side.sink : peekSpotSinkKeyframes(p.canvas, p.spot), VRM_PEEK.sinkAwayMs))
            if (!alive) return
          }
        }
        setPortal({ ...p.portal, phase: 'close' })
        await wait(VRM_PEEK.underMs)
        if (!alive) return
        setPortal(null)
        delete canvas.dataset['peekMirror']
        // 6. Trồi lại chỗ cũ — đúng lượt xuất hiện, quay lại góc user đã chọn
        phase = 'homeRise'
        stage.setRotationY(restRotationRef.current)
        await done(play(introRiseKeyframes(p.canvas.h, p.groundY, p.frontY), VRM_PEEK.homeRiseMs))
      } finally {
        for (const a of mine.splice(0)) a.cancel()
        delete canvas.dataset['peekMirror']
        run = null
        if (alive) {
          stage.setRotationY(restRotationRef.current)
          setPortal(null)
          setActive(false)
          schedule(peekDelayMs(Math.random))
        }
      }
    }

    function tryStart(force: boolean, prefer?: PeekSpot['kind']): void {
      if (!alive || run) return
      if (!force) {
        const quiet = performance.now() - lastInput
        if (quiet < VRM_PEEK.quietMs) {
          schedule(VRM_PEEK.quietMs - quiet + 50)
          return
        }
      }
      // Cửa sổ ẩn (khay, thu nhỏ): không ai xem, và animation không chạy đều
      if (document.hidden || blockedRef.current || strollingRef.current || motionRef.current.playing !== null) {
        if (!force) schedule(VRM_PEEK.retryMs)
        return
      }
      const p = plan(prefer)
      if (!p) {
        // Không có chỗ (cửa sổ nhỏ, đang mở trang không có khung nào đủ to) → đợi lượt sau
        if (!force) schedule(peekDelayMs(Math.random))
        return
      }
      lastSpot.current = { x: p.spot.x, y: p.spot.lineY }
      void go(p)
    }
    triggerRef.current = (kind) => tryStart(true, kind)

    /** User thao tác: tính lại thời gian rảnh; đang ló thì cho nhân vật về ngay (nhanh, không giật). */
    const onInput = (): void => {
      lastInput = performance.now()
      run?.hurry()
    }
    const onHidden = (): void => {
      if (document.hidden) run?.hurry()
    }
    // Đang ló mà có thứ khác chen vào (cảnh báo hiện bong bóng, user mở chat từ dock…) → về chỗ cũ
    const watch = window.setInterval(() => {
      if (run && blockedRef.current) run.hurry()
    }, 250)
    // KHÔNG nghe `pointermove`: user rê chuột lại xem nhân vật thì đừng đuổi nó về
    const events = ['keydown', 'pointerdown', 'wheel'] as const
    for (const ev of events) window.addEventListener(ev, onInput, { capture: true, passive: true })
    window.addEventListener('resize', onInput)
    document.addEventListener('visibilitychange', onHidden)
    schedule(peekDelayMs(Math.random))

    return () => {
      alive = false
      clearTimeout(timer)
      clearInterval(watch)
      for (const ev of events) window.removeEventListener(ev, onInput, { capture: true })
      window.removeEventListener('resize', onInput)
      document.removeEventListener('visibilitychange', onHidden)
      triggerRef.current = () => {}
      // Tắt giữa chừng: huỷ animation của lượt ló NGAY — canvas về đúng chỗ, không chờ diễn nốt
      for (const a of mine.splice(0)) a.cancel()
      delete canvas.dataset['peekMirror']
      if (run) stage.setRotationY(restRotationRef.current)
      run = null
      setPortal(null)
      setActive(false)
    }
  }, [enabled, stage, panelRef, blockedRef, busyRef, strollingRef, restRotationRef])

  /**
   * Ló ngay (bỏ qua hẹn giờ và thời gian rảnh, vẫn tôn trọng cờ bận) — cho console và harness.
   * `kind` = chỉ ló đúng kiểu này: 'edge' (mép dưới), 'floor' (giữa khung), 'side' (nghiêng từ mép dọc).
   */
  const trigger = useCallback((kind?: PeekSpot['kind']) => triggerRef.current(kind), [])
  return { active, portal, trigger }
}
