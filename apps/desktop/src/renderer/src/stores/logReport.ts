import { create } from 'zustand'
import {
  analyzeLogReport,
  applyProgressEvent,
  defaultLogSelection,
  logReportBrief,
  logReportChatSeed,
  newRunProgress,
  LOG_RANGES,
  type LogDetectResult,
  type LogHistoryItem,
  type LogFinding,
  type LogKind,
  type LogProgressEvent,
  type LogRange,
  type LogReportDto,
  type LogRunProgress
} from '@infra/shared'
import { useAiChatStore } from './aiChat'
import { useDataStore } from './data'
import { useUiStore } from './ui'

/**
 * Trang Phân tích log. Báo cáo giữ trong bộ nhớ theo từng host (đổi qua máy khác rồi quay lại
 * vẫn còn); đường dẫn log và khoảng thời gian thì nhớ qua lần mở app (localStorage — không có
 * bí mật nào ở đây).
 */

const LS_PATHS = 'infra.la.paths'
const LS_HOST = 'infra.la.host'
const LS_RANGE = 'infra.la.range'

/**
 * File đã tích cho một host. `extra` = đường dẫn user tự gõ thêm: vẫn hiện trong danh sách khi bỏ
 * tích (không thì bỏ tích là mất luôn, phải gõ lại).
 */
export interface LogPaths {
  access: string[]
  error: string[]
  extra: { access: string[]; error: string[] }
}

export const EMPTY_LOG_PATHS: LogPaths = { access: [], error: [], extra: { access: [], error: [] } }

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : typeof v === 'string' && v.trim() ? [v] : [])

/** Đọc bản lưu, kể cả bản cũ (mỗi loại MỘT chuỗi) của lần đầu ra tính năng. */
function normalizePaths(raw: unknown): Record<string, LogPaths> {
  const out: Record<string, LogPaths> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [host, v] of Object.entries(raw as Record<string, unknown>)) {
    const o = (v ?? {}) as { access?: unknown; error?: unknown; extra?: { access?: unknown; error?: unknown } }
    out[host] = { access: strs(o.access), error: strs(o.error), extra: { access: strs(o.extra?.access), error: strs(o.extra?.error) } }
  }
  return out
}

export interface LogRunState {
  runId: string
  hostId: string
  startedAt: number
  progress: LogRunProgress
}

export interface LogAiState {
  loading: boolean
  text: string | null
  error: string | null
  /**
   * AI trả về câu RỖNG (không phải lỗi mạng): 'cut' = hết trần token, model suy luận nghĩ hết phần;
   * 'blank' = rỗng không rõ lý do. Phải nói ra — không thì nút trông như bấm không ăn.
   */
  empty?: 'cut' | 'blank'
  /** Lý do dừng nguyên văn của nhà cung cấp khi câu trả lời rỗng. */
  finish?: string
  /**
   * Chỉ ở `pnpm dev`: main process chưa nạp code mới (renderer thì HMR ngay, main thì phải khởi động
   * lại) — nhận ra vì main mới LUÔN gửi `truncated`.
   */
  staleMain?: boolean
  /** Có chữ nhưng bị cắt giữa chừng. */
  truncated?: boolean
}

interface LogReportState {
  hostId: string | null
  range: LogRange
  paths: Record<string, LogPaths>
  detected: Record<string, LogDetectResult>
  detecting: string | null
  run: LogRunState | null
  reports: Record<string, { dto: LogReportDto; findings: LogFinding[] }>
  ai: Record<string, LogAiState>
  /** Các lần chạy đã lưu theo máy (undefined = chưa tải). */
  history: Record<string, LogHistoryItem[]>
  /**
   * Cuộc trò chuyện "hỏi tiếp" đã mở cho từng lần chạy (theo `runId`), kèm câu trả lời AI lúc mở.
   * Chỉ trong bộ nhớ: mất thì lần hỏi sau mở cuộc mới, cuộc cũ vẫn nằm trong lịch sử của khung AI.
   */
  follow: Record<string, { answer: string; chatId: string }>
  setHost: (hostId: string) => void
  setRange: (range: LogRange) => void
  setPaths: (hostId: string, paths: LogPaths) => void
  detect: (hostId: string) => Promise<void>
  start: () => Promise<void>
  cancel: () => void
  onProgress: (runId: string, kind: LogKind, ev: LogProgressEvent) => void
  askAi: (lang: string) => Promise<void>
  /**
   * Hỏi tiếp câu trả lời AI của báo cáo đang xem, trong khung Trợ lý AI (gọi được công cụ trên host).
   * Lần đầu mở cuộc trò chuyện mới có sẵn báo cáo + câu trả lời; các lần sau hỏi tiếp cuộc đó nếu
   * nó vẫn là cuộc đang mở và câu trả lời chưa đổi. `'busy'` = trợ lý đang trả lời câu khác.
   */
  followUp: (question: string, labels: LogFollowLabels) => 'sent' | 'busy' | 'none'
  /** Tải danh sách đã lưu; `openLatest` = chưa có báo cáo nào đang hiện thì mở lần gần nhất. */
  loadHistory: (hostId: string, openLatest: boolean) => Promise<void>
  openReport: (hostId: string, id: string) => Promise<boolean>
  deleteReport: (hostId: string, id: string) => Promise<void>
}

/** Chữ theo ngôn ngữ giao diện cho tin mở đầu cuộc trò chuyện hỏi tiếp — store không gọi `t()`. */
export interface LogFollowLabels {
  askText: (host: string) => string
  fixHeading: string
  range: string
  time: string
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value))
  } catch {
    /* hết chỗ / chế độ riêng tư: chỉ mất phần "nhớ", trang vẫn chạy */
  }
}

const storedRange = readJson<string>(LS_RANGE, '24h')

export const useLogReportStore = create<LogReportState>((set, get) => ({
  hostId: (() => {
    try {
      return localStorage.getItem(LS_HOST)
    } catch {
      return null
    }
  })(),
  range: (LOG_RANGES as readonly string[]).includes(storedRange) ? (storedRange as LogRange) : '24h',
  paths: normalizePaths(readJson<unknown>(LS_PATHS, {})),
  detected: {},
  detecting: null,
  run: null,
  reports: {},
  ai: {},
  history: {},
  follow: {},

  setHost: (hostId) => {
    set({ hostId })
    write(LS_HOST, hostId)
    const s = get()
    if (!s.paths[hostId] && !s.detected[hostId]) void s.detect(hostId)
  },

  setRange: (range) => {
    set({ range })
    write(LS_RANGE, JSON.stringify(range))
  },

  setPaths: (hostId, paths) => {
    const next = { ...get().paths, [hostId]: paths }
    set({ paths: next })
    write(LS_PATHS, next)
  },

  detect: async (hostId) => {
    set({ detecting: hostId })
    try {
      const res = await window.infra.logReport.detect(hostId)
      set((s) => ({ detected: { ...s.detected, [hostId]: res } }))
      // Chưa từng chọn cho máy này → tích sẵn (access của Tomcat chỉ khi không có web server)
      if (res.ok && !get().paths[hostId] && (res.access[0] || res.error[0])) {
        get().setPaths(hostId, { ...EMPTY_LOG_PATHS, ...defaultLogSelection(res) })
      }
    } catch (err) {
      set((s) => ({ detected: { ...s.detected, [hostId]: { ok: false, access: [], error: [], detail: err instanceof Error ? err.message : String(err) } } }))
    } finally {
      set((s) => (s.detecting === hostId ? { detecting: null } : {}))
    }
  },

  start: async () => {
    const { hostId, range, paths, run } = get()
    if (!hostId || run) return
    const p = paths[hostId] ?? EMPTY_LOG_PATHS
    const runId = crypto.randomUUID()
    const parts: LogKind[] = [...(p.access.length > 0 ? (['access'] as const) : []), ...(p.error.length > 0 ? (['error'] as const) : [])]
    set((s) => ({ run: { runId, hostId, startedAt: Date.now(), progress: newRunProgress(parts) }, ai: { ...s.ai, [hostId]: { loading: false, text: null, error: null } } }))
    try {
      const dto = await window.infra.logReport.run({ runId, hostId, range, accessPaths: p.access, errorPaths: p.error })
      // Bấm Dừng thì giữ báo cáo cũ (nếu có) thay vì thay bằng một báo cáo dở dang
      if (!dto.cancelled) {
        set((s) => ({ reports: { ...s.reports, [hostId]: { dto, findings: analyzeLogReport(dto) } } }))
        void get().loadHistory(hostId, false)
      }
    } finally {
      set((s) => (s.run?.runId === runId ? { run: null } : {}))
    }
  },

  cancel: () => {
    const run = get().run
    if (run) void window.infra.logReport.cancel(run.runId)
  },

  onProgress: (runId, kind, ev) => {
    set((s) => (s.run?.runId === runId ? { run: { ...s.run, progress: applyProgressEvent(s.run.progress, kind, ev, Date.now()) } } : {}))
  },

  followUp: (question, labels) => {
    const hostId = get().hostId
    const rep = hostId ? get().reports[hostId] : undefined
    const answer = hostId ? get().ai[hostId]?.text : null
    const q = question.trim()
    if (!hostId || !rep || !answer || !q) return 'none'
    const chat = useAiChatStore.getState()
    // send() bỏ qua im lặng khi đang chạy — báo ra để user biết vì sao không có gì xảy ra
    if (chat.running) return 'busy'
    const runId = rep.dto.runId
    const link = get().follow[runId]
    if (!link || link.answer !== answer || link.chatId !== chat.chatId) {
      const host = useDataStore.getState().hosts.find((h) => h.id === hostId)
      const hostLabel = host?.label ?? hostId
      const seed = logReportChatSeed({
        hostLabel,
        title: `${hostLabel} · ${labels.range} · ${labels.time}`,
        brief: logReportBrief(rep.dto, rep.findings),
        answer,
        askText: labels.askText(hostLabel),
        fixHeading: labels.fixHeading,
        ts: Date.now()
      })
      // Ghim host của báo cáo: AI chạy được lệnh chỉ-đọc trên đó để kiểm tra điều nó vừa đoán
      const chatId = chat.startChat(seed, host ? [hostId] : [])
      set((s) => ({ follow: { ...s.follow, [runId]: { answer, chatId } } }))
    }
    void useAiChatStore.getState().send(q)
    useUiStore.getState().setModal('ai')
    return 'sent'
  },

  askAi: async (lang) => {
    const hostId = get().hostId
    const rep = hostId ? get().reports[hostId] : undefined
    if (!hostId || !rep) return
    set((s) => ({ ai: { ...s.ai, [hostId]: { loading: true, text: null, error: null } } }))
    try {
      const brief = logReportBrief(rep.dto, rep.findings)
      const res = await window.infra.ai.ask('log-report', brief, `Answer in ${lang}.`)
      const text = (res.text ?? '').trim()
      // Lưu kèm lần chạy — mở lại trang không phải hỏi (và trả tiền) lần nữa
      if (text) void window.infra.logReport.saveAi(rep.dto.runId, text).then(() => get().loadHistory(hostId, false)).catch(() => undefined)
      set((s) => ({
        ai: {
          ...s.ai,
          [hostId]: text
            ? { loading: false, text, error: null, truncated: !!res.truncated }
            : {
                loading: false,
                text: null,
                error: null,
                empty: res.truncated ? 'cut' : 'blank',
                finish: res.finish,
                staleMain: import.meta.env.DEV && !('truncated' in res)
              }
        }
      }))
    } catch (err) {
      set((s) => ({ ai: { ...s.ai, [hostId]: { loading: false, text: null, error: err instanceof Error ? err.message : String(err) } } }))
    }
  },

  loadHistory: async (hostId, openLatest) => {
    let list: LogHistoryItem[] = []
    try {
      list = await window.infra.logReport.history(hostId)
    } catch {
      list = []
    }
    set((s) => ({ history: { ...s.history, [hostId]: Array.isArray(list) ? list : [] } }))
    const s = get()
    if (openLatest && list[0] && !s.reports[hostId] && !(s.run && s.run.hostId === hostId)) await s.openReport(hostId, list[0].id)
  },

  openReport: async (hostId, id) => {
    let stored = null
    try {
      stored = await window.infra.logReport.load(id)
    } catch {
      stored = null
    }
    // Không đọc được (schema cũ, bản ghi hỏng, vault khoá) → bỏ khỏi danh sách đang hiện, không làm sập trang
    if (!stored || stored.dto.hostId !== hostId) {
      set((s) => ({ history: { ...s.history, [hostId]: (s.history[hostId] ?? []).filter((h) => h.id !== id) } }))
      return false
    }
    const { dto, ai } = stored
    set((s) => ({
      reports: { ...s.reports, [hostId]: { dto, findings: analyzeLogReport(dto) } },
      ai: { ...s.ai, [hostId]: ai ? { loading: false, text: ai, error: null } : { loading: false, text: null, error: null } }
    }))
    return true
  },

  deleteReport: async (hostId, id) => {
    await window.infra.logReport.delete(id)
    const showing = get().reports[hostId]?.dto.runId === id
    if (showing) {
      set((s) => {
        const reports = { ...s.reports }
        delete reports[hostId]
        return { reports }
      })
    }
    await get().loadHistory(hostId, showing)
  }
}))
