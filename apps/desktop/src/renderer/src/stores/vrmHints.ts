import { create } from 'zustand'

/**
 * F70 — thao tác với nhân vật mà user ĐÃ tự làm (nhấn giữ, click phải, Shift+kéo…), và công cụ
 * nhân vật ĐÃ giới thiệu.
 *
 * Nhân vật chỉ gợi những thao tác chưa làm; làm hết thì im. Nhớ qua `localStorage` vì đây là
 * tiện ích theo người xem: mở app lần sau mà bị nhắc lại "nhấn giữ để chat" khi đã chat cả tuần
 * là loại nhắc việc khiến người ta tắt luôn nhân vật. Không đưa vào settings — không phải cấu
 * hình, không cần sync, mất cũng vô hại (chỉ được nhắc lại vài câu).
 *
 * Giới thiệu công cụ nhớ cả **mốc giờ** từng lần (`introAt`): giới hạn "mấy lần một ngày" và
 * "cách nhau bao lâu" (`pickToolIntro`) phải sống qua các lần mở app, không thì mở lại app là được
 * nhắc lại ngay.
 */
const KEY = 'infra.vrm.hintsDone'
const INTRO_KEY = 'infra.vrm.toolIntros'

function readDone(): string[] {
  try {
    const raw = localStorage.getItem(KEY)
    const arr: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return [] // private window / JSON hỏng → coi như chưa làm gì, chỉ tốn vài câu nhắc
  }
}

interface ToolIntros {
  introduced: string[]
  introAt: number[]
}

function readIntros(): ToolIntros {
  try {
    const raw = JSON.parse(localStorage.getItem(INTRO_KEY) || '{}') as Partial<Record<keyof ToolIntros, unknown>>
    return {
      introduced: Array.isArray(raw.introduced) ? raw.introduced.filter((x): x is string => typeof x === 'string') : [],
      introAt: Array.isArray(raw.introAt) ? raw.introAt.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : []
    }
  } catch {
    return { introduced: [], introAt: [] }
  }
}

interface VrmHintsState {
  done: string[]
  markDone: (id: string) => void
  /** Id công cụ đã giới thiệu (mỗi công cụ một lần, kể cả khi user không bấm thử). */
  introduced: string[]
  /** Mốc các lần giới thiệu (ms) — chỉ giữ 20 mốc gần nhất, đủ cho mọi giới hạn. */
  introAt: number[]
  markIntroduced: (toolId: string, at: number) => void
}

const intros = readIntros()

export const useVrmHintsStore = create<VrmHintsState>((set, get) => ({
  done: readDone(),
  markDone: (id) => {
    if (get().done.includes(id)) return
    const done = [...get().done, id]
    try {
      localStorage.setItem(KEY, JSON.stringify(done))
    } catch {
      // storage bị chặn → vẫn nhớ trong phiên
    }
    set({ done })
  },
  introduced: intros.introduced,
  introAt: intros.introAt,
  markIntroduced: (toolId, at) => {
    const s = get()
    const next: ToolIntros = {
      introduced: s.introduced.includes(toolId) ? s.introduced : [...s.introduced, toolId],
      introAt: [...s.introAt, at].slice(-20)
    }
    try {
      localStorage.setItem(INTRO_KEY, JSON.stringify(next))
    } catch {
      // storage bị chặn → vẫn nhớ trong phiên
    }
    set(next)
  }
}))
