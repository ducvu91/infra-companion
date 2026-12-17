import { writeFile } from 'node:fs/promises'
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { execOnce, execStream, type StreamHandle } from '@infra/core'
import {
  IPC,
  classifyLogFiles,
  cleanLogPaths,
  logDetectCommand,
  logFindingCommand,
  logReportCommand,
  parseAccessOutput,
  parseErrorOutput,
  parseProgressEvent,
  setupReportFolderName,
  shouldStoreLogReport,
  LOG_REPORT_FILE_MAX,
  type LogHistoryItem,
  type StoredLogReport,
  LOG_RANGES,
  type LogDetectResult,
  type LogKind,
  type LogPartResult,
  type LogReportDto,
  type LogReportRunInput,
  type LogReportSaveResult,
  type LogRunCommandResult
} from '@infra/shared'
import { makeHostKeyVerifier, prepareConnection } from './connection'
import { startLogStream } from './logTail'
import { getVault, touchActivity } from './vault'

/**
 * Trang Phân tích log — main chỉ dựng đường vào host rồi chạy chương trình tổng hợp (awk, chỉ
 * đọc) của `@infra/shared`. Mọi thứ đọc/tính đều là hàm thuần có test; ở đây chỉ có SSH, tiến
 * độ và dọn dẹp.
 *
 * Kỷ luật dọn dẹp giống `logTail.ts`: một lượt quét 7 ngày có thể chạy vài phút trên server, nên
 * lệnh phải dừng ở CẢ BA đường — user bấm Dừng, hết giờ, và cửa sổ đóng.
 */

/** Trần cho MỘT phần (access hoặc error): 7 ngày log của site rất lớn vẫn nằm dưới mức này. */
const PART_TIMEOUT_MS = 15 * 60_000
/** Output hợp lệ chỉ vài chục KB; quá mức này là có gì đó sai (in nhầm cả log) → dừng. */
const MAX_STDOUT_BYTES = 8 * 1024 * 1024
const PROGRESS_MIN_MS = 400

interface Run {
  handle: StreamHandle | null
  cancelled: boolean
}

const runs = new Map<string, Run>()

/**
 * Báo cáo vừa chạy, giữ trong bộ nhớ main để nút "Chạy" dựng lại được lệnh kể cả khi vault khoá
 * (không lưu được lịch sử). Báo cáo cũ hơn thì đọc từ lịch sử trong vault.
 */
const recent = new Map<string, LogReportDto>()
const RECENT_MAX = 20
/** Lệnh của Đề xuất xử lý đều có `| tail`/`| head` — quá 2 phút là có gì đó treo. */
const RUN_TIMEOUT_MS = 120_000

function remember(dto: LogReportDto): void {
  recent.delete(dto.runId)
  recent.set(dto.runId, dto)
  while (recent.size > RECENT_MAX) recent.delete(recent.keys().next().value!)
}

function reportOf(runId: string): LogReportDto | null {
  const hit = recent.get(runId)
  if (hit) return hit
  try {
    return getVault().getLogReport(runId)?.dto ?? null
  } catch {
    return null
  }
}

/**
 * Nút "Chạy" ở Đề xuất xử lý: renderer gửi MÃ (báo cáo, phát hiện, thứ tự lệnh), main dựng lại
 * lệnh bằng chính hàm đã sinh ra nó rồi chạy trên máy của báo cáo. Không có đường nào để chuỗi
 * lệnh từ renderer đi xuống server. Các lệnh này đều chỉ-đọc (grep/tail/ss/df/SHOW…).
 */
async function runFinding(event: IpcMainInvokeEvent, runId: unknown, findingId: unknown, index: unknown): Promise<LogRunCommandResult> {
  if (typeof runId !== 'string' || typeof findingId !== 'string' || typeof index !== 'number') return { ok: false, error: 'not-found' }
  const dto = reportOf(runId)
  const cmd = dto ? logFindingCommand(dto, findingId, index) : null
  if (!dto || !cmd) return { ok: false, error: 'not-found' }
  const res = await startLogStream(event, dto.hostId, cmd.command, { timeoutMs: RUN_TIMEOUT_MS })
  return res.ok ? { ok: true, id: res.id, hostId: dto.hostId, command: cmd.command, label: cmd.label } : res
}

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64')

function runPart(
  sender: WebContents,
  prepared: Awaited<ReturnType<typeof prepareConnection>>,
  runId: string,
  kind: LogKind,
  paths: string[],
  input: LogReportRunInput,
  otherPaths: string[]
): Promise<{ stdout: string; stderr: string; error?: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const run = runs.get(runId)
    if (!run || run.cancelled) {
      resolve({ stdout: '', stderr: '', timedOut: false })
      return
    }
    const out: string[] = []
    const err: string[] = []
    let bytes = 0
    let lastProgress = 0
    let timedOut = false
    let done = false
    const command = logReportCommand(kind, paths, input.range, base64, otherPaths)
    const handle = execStream(prepared.chain, command, makeHostKeyVerifier(sender), {
      loginSteps: prepared.loginSteps,
      closeStdin: true,
      onLines: (lines, source) => {
        if (source === 'stderr') {
          for (const l of lines) {
            const ev = parseProgressEvent(l)
            if (ev === null) {
              if (err.length < 40) err.push(l)
              continue
            }
            // Dòng đếm thì thưa ra; kế hoạch và "bắt đầu file" thì luôn gửi (ít, và UI cần đủ)
            if (ev.t === 'lines') {
              if (Date.now() - lastProgress < PROGRESS_MIN_MS) continue
              lastProgress = Date.now()
            }
            if (!sender.isDestroyed()) sender.send(IPC.LOG_REPORT_PROGRESS, { runId, kind, ev })
          }
          return
        }
        for (const l of lines) {
          bytes += l.length + 1
          out.push(l)
        }
        if (bytes > MAX_STDOUT_BYTES) handle.stop()
      },
      onClose: (info) => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve({ stdout: out.join('\n'), stderr: err.join('\n').trim(), error: info.error, timedOut })
      }
    })
    run.handle = handle
    const timer = setTimeout(() => {
      timedOut = true
      handle.stop()
    }, PART_TIMEOUT_MS)
  })
}

function toPart<T>(kind: LogKind, res: { stdout: string; stderr: string; error?: string; timedOut: boolean }): LogPartResult<T> {
  const parsed = (kind === 'access' ? parseAccessOutput(res.stdout) : parseErrorOutput(res.stdout)) as LogPartResult<T>
  if (parsed.ok) return parsed
  // Không có output: nguyên nhân nằm ở stderr (awk/base64 không có, lỗi SSH…) — đưa nguyên văn lên UI
  if (parsed.problem === 'empty-output' && (res.error || res.stderr)) return { ok: false, problem: 'exec', detail: (res.error || res.stderr).slice(0, 600) }
  if (res.timedOut) return { ok: false, problem: 'incomplete', detail: 'timeout' }
  return res.stderr ? { ...parsed, detail: res.stderr.slice(0, 600) } : parsed
}

async function runReport(event: IpcMainInvokeEvent, input: LogReportRunInput): Promise<LogReportDto> {
  touchActivity()
  const startedAt = Date.now()
  const range = LOG_RANGES.includes(input.range) ? input.range : '24h'
  const rawAccess = Array.isArray(input.accessPaths) ? input.accessPaths.filter((p) => typeof p === 'string' && p.trim()) : []
  const rawError = Array.isArray(input.errorPaths) ? input.errorPaths.filter((p) => typeof p === 'string' && p.trim()) : []
  const accessPaths = cleanLogPaths(rawAccess)
  const errorPaths = cleanLogPaths(rawError)
  const base: LogReportDto = {
    runId: input.runId,
    hostId: input.hostId,
    range,
    accessPaths,
    errorPaths,
    access: null,
    error: null,
    cancelled: false,
    startedAt,
    finishedAt: startedAt
  }
  // Một đường dẫn hỏng thì báo cả phần đó thay vì lặng lẽ bỏ nó đi (user tưởng đã đọc)
  const badA = rawAccess.length > 0 && accessPaths.length !== new Set(rawAccess.map((p) => p.trim())).size
  const badE = rawError.length > 0 && errorPaths.length !== new Set(rawError.map((p) => p.trim())).size
  if (badA) base.access = { ok: false, problem: 'exec', detail: 'invalid path' }
  if (badE) base.error = { ok: false, problem: 'exec', detail: 'invalid path' }
  const wantA = accessPaths.length > 0 && !badA
  const wantE = errorPaths.length > 0 && !badE
  if (!wantA && !wantE) return { ...base, finishedAt: Date.now() }

  const sender = event.sender
  const run: Run = { handle: null, cancelled: false }
  runs.set(input.runId, run)
  const onDestroyed = (): void => cancelRun(input.runId)
  sender.once('destroyed', onDestroyed)
  try {
    const prepared = await prepareConnection(sender, input.hostId)
    const parts: Array<[LogKind, string[]]> = []
    if (wantA) parts.push(['access', accessPaths])
    if (wantE) parts.push(['error', errorPaths])
    for (const [i, [kind, paths]] of parts.entries()) {
      if (run.cancelled) break
      // Phần đầu đo hộ cỡ file của phần sau → UI có một thanh tiến độ chung ngay từ đầu
      const other = i === 0 && parts[1] ? parts[1][1] : []
      const res = await runPart(sender, prepared, input.runId, kind, paths, { ...input, range }, other)
      if (run.cancelled) break
      if (kind === 'access') base.access = toPart(kind, res)
      else base.error = toPart(kind, res)
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    if (wantA && !base.access) base.access = { ok: false, problem: 'exec', detail }
    if (wantE && !base.error) base.error = { ok: false, problem: 'exec', detail }
  } finally {
    runs.delete(input.runId)
    if (!sender.isDestroyed()) sender.off('destroyed', onDestroyed)
  }
  const result: LogReportDto = { ...base, cancelled: run.cancelled, finishedAt: Date.now() }
  if (!result.cancelled) remember(result)
  // Lưu (mã hoá trong vault) để mở lại trang / app vẫn thấy — lỗi lưu không được làm mất kết quả vừa chạy
  if (shouldStoreLogReport(result)) {
    try {
      getVault().saveLogReport(result)
    } catch (error) {
      console.warn('[log-report] not saved:', error instanceof Error ? error.message : error)
    }
  }
  return result
}

function cancelRun(runId: string): void {
  const run = runs.get(runId)
  if (!run) return
  run.cancelled = true
  run.handle?.stop()
}

async function detect(event: IpcMainInvokeEvent, hostId: string): Promise<LogDetectResult> {
  touchActivity()
  try {
    const prepared = await prepareConnection(event.sender, hostId)
    const res = await execOnce(prepared.chain, logDetectCommand(), makeHostKeyVerifier(event.sender), {
      loginSteps: prepared.loginSteps,
      timeoutMs: 30_000
    })
    // `ls` thoát mã 2 khi có glob không khớp — bình thường, vẫn đọc stdout
    const found = classifyLogFiles(res.stdout)
    if (res.status === 'error' && !res.stdout.trim()) return { ok: false, access: [], error: [], detail: (res.error || res.stderr).slice(0, 400) }
    return { ok: true, ...found }
  } catch (error) {
    return { ok: false, access: [], error: [], detail: error instanceof Error ? error.message : String(error) }
  }
}

const EXPORT_FILTERS = { md: { name: 'Markdown', extensions: ['md'] }, html: { name: 'HTML', extensions: ['html'] } } as const

/**
 * Lưu báo cáo renderer đã dựng (Markdown / HTML). File là CHỮ THƯỜNG, không mã hoá — menu xuất nói
 * rõ điều đó. Nơi lưu do user chọn trong hộp của hệ điều hành, renderer chỉ gợi ý được tên file.
 */
async function exportReport(event: IpcMainInvokeEvent, input: unknown): Promise<LogReportSaveResult> {
  touchActivity()
  const { format, name, content } = (input ?? {}) as { format?: unknown; name?: unknown; content?: unknown }
  if ((format !== 'md' && format !== 'html') || typeof content !== 'string' || content === '' || Buffer.byteLength(content, 'utf8') > LOG_REPORT_FILE_MAX) {
    return { ok: false, reason: 'invalid' }
  }
  const base = setupReportFolderName(typeof name === 'string' ? name.replace(/\.(md|html)$/i, '') : '')
  const parent = BrowserWindow.fromWebContents(event.sender)
  const options = { defaultPath: `${base}.${format}`, filters: [{ ...EXPORT_FILTERS[format], extensions: [...EXPORT_FILTERS[format].extensions] }] }
  const pick = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options)
  if (pick.canceled || !pick.filePath) return { ok: false, reason: 'canceled' }
  try {
    await writeFile(pick.filePath, content, 'utf8')
    return { ok: true, path: pick.filePath }
  } catch (error) {
    return { ok: false, reason: 'io', message: error instanceof Error ? error.message : String(error) }
  }
}

export function registerLogReportIpc(): void {
  ipcMain.handle(IPC.LOG_REPORT_EXPORT, (event, input: unknown) => exportReport(event, input))
  ipcMain.handle(IPC.LOG_REPORT_DETECT, (event, hostId: string) => detect(event, hostId))
  ipcMain.handle(IPC.LOG_REPORT_RUN, (event, input: LogReportRunInput) => runReport(event, input))
  ipcMain.handle(IPC.LOG_REPORT_CANCEL, (_e, runId: string): void => cancelRun(runId))
  ipcMain.handle(IPC.LOG_TAIL_RUN, (event, runId: unknown, findingId: unknown, index: unknown) => runFinding(event, runId, findingId, index))
  // Vault khoá / chưa có thì coi như chưa có lịch sử — trang vẫn chạy được
  ipcMain.handle(IPC.LOG_REPORT_HISTORY, (_e, hostId: unknown): LogHistoryItem[] => {
    if (typeof hostId !== 'string' || !hostId) return []
    try {
      return getVault().listLogReports(hostId)
    } catch {
      return []
    }
  })
  ipcMain.handle(IPC.LOG_REPORT_LOAD, (_e, id: unknown): StoredLogReport | null => {
    if (typeof id !== 'string' || !id) return null
    touchActivity()
    try {
      return getVault().getLogReport(id)
    } catch {
      return null
    }
  })
  ipcMain.handle(IPC.LOG_REPORT_SAVE_AI, (_e, id: unknown, text: unknown): void => {
    if (typeof id !== 'string' || typeof text !== 'string') return
    touchActivity()
    getVault().setLogReportAi(id, text)
  })
  ipcMain.handle(IPC.LOG_REPORT_DELETE, (_e, id: unknown): void => {
    if (typeof id !== 'string') return
    touchActivity()
    getVault().deleteLogReport(id)
    recent.delete(id)
  })
}

/** Dừng mọi lượt đang chạy — gọi lúc thoát app. */
export function disposeLogReports(): void {
  for (const id of [...runs.keys()]) cancelRun(id)
}
