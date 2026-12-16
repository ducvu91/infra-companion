/**
 * Tiến độ một lượt Phân tích log — hàm thuần, để màn hình chờ hiện số THẬT (file thứ mấy, bao
 * nhiêu byte, còn bao lâu) chứ không phải thanh chạy giả.
 *
 * Chương trình awk in ra stderr (xem `logReportAwk.ts`):
 *  - `PL\t<số file>\t<byte>\t<số file loại kia>\t<byte loại kia>` — một lần, sau khi tìm file.
 *    Phần chạy TRƯỚC (access) đo luôn file của phần chạy sau (error) để thanh tiến độ là một;
 *  - `PF\t<thứ tự>\t<byte đã xong>\t<cỡ file>\t<1 = nén>\t<đường dẫn>` — bắt đầu một file;
 *    thứ tự > số file nghĩa là đã đọc hết, đang xếp hạng/in kết quả;
 *  - `P\t<số dòng>\t<byte đã đọc của file này>\t<byte đã đọc của cả phần>` — mỗi 100 nghìn dòng.
 *
 * Cỡ file là cỡ TRÊN ĐĨA. File nén thì không biết cỡ sau giải nén (hỏi `gzip -l` thì tốn thêm một
 * lượt đọc), nên ước theo tỉ lệ nén thường gặp và không cho file đó tự báo xong trước khi xong thật.
 */
import type { LogKind } from './logReport'

export type LogProgressEvent =
  | { t: 'plan'; files: number; bytes: number; otherFiles: number; otherBytes: number }
  | { t: 'file'; index: number; done: number; size: number; packed: boolean; name: string }
  | { t: 'lines'; lines: number; read: number; readTotal: number }

/** Một dòng stderr → sự kiện tiến độ; dòng khác (lỗi của awk, `Password:`…) → null. */
export function parseProgressEvent(line: string): LogProgressEvent | null {
  const f = line.replace(/\r?\n?$/, '').split('\t')
  const nums = (from: number, to: number): number[] | null => {
    const out: number[] = []
    for (let i = from; i < to; i++) {
      const s = f[i]
      if (s === undefined || !/^\d+$/.test(s)) return null
      out.push(Number(s))
    }
    return out
  }
  if (f[0] === 'PL') {
    const n = nums(1, 5)
    return n ? { t: 'plan', files: n[0]!, bytes: n[1]!, otherFiles: n[2]!, otherBytes: n[3]! } : null
  }
  if (f[0] === 'PF') {
    const n = nums(1, 5)
    if (!n || f.length < 6) return null
    const name = f.slice(5).join(' ')
    return { t: 'file', index: n[0]!, done: n[1]!, size: n[2]!, packed: n[3] === 1, name: name === '-' ? '' : name }
  }
  if (f[0] === 'P') {
    const n = nums(1, 4)
    return n ? { t: 'lines', lines: n[0]!, read: n[1]!, readTotal: n[2]! } : null
  }
  return null
}

export interface LogPartProgress {
  /** Số file / byte (trên đĩa) sẽ đọc. */
  files: number
  bytes: number
  /** true = số do phần chạy trước đo hộ, phần này chưa bắt đầu. */
  estimated: boolean
  /** File đang đọc (đếm từ 1); 0 = chưa bắt đầu; > files = đã đọc hết. */
  index: number
  /** Byte trên đĩa của các file đã đọc xong. */
  done: number
  size: number
  packed: boolean
  name: string
  /** Byte đã đọc (sau giải nén) của file đang đọc / của cả phần. */
  read: number
  readTotal: number
  lines: number
}

export interface LogRunProgress {
  /** Thứ tự các phần sẽ chạy (access trước error). */
  parts: LogKind[]
  /** Lúc tìm xong file của phần đầu — mốc tính tốc độ đọc. */
  readingSince: number | null
  byKind: Partial<Record<LogKind, LogPartProgress>>
}

export function newRunProgress(parts: readonly LogKind[]): LogRunProgress {
  return { parts: [...parts], readingSince: null, byKind: {} }
}

function freshPart(files: number, bytes: number, estimated: boolean): LogPartProgress {
  return { files, bytes, estimated, index: 0, done: 0, size: 0, packed: false, name: '', read: 0, readTotal: 0, lines: 0 }
}

export function applyProgressEvent(run: LogRunProgress, kind: LogKind, ev: LogProgressEvent, now: number): LogRunProgress {
  const byKind = { ...run.byKind }
  let readingSince = run.readingSince
  if (ev.t === 'plan') {
    byKind[kind] = freshPart(ev.files, ev.bytes, false)
    readingSince ??= now
    const other = run.parts.find((k) => k !== kind)
    // Chỉ điền hộ phần CHƯA chạy; phần đã chạy (hoặc đã tự báo) giữ số của nó
    if (other && run.parts.indexOf(other) > run.parts.indexOf(kind) && (ev.otherFiles > 0 || ev.otherBytes > 0) && !byKind[other]) {
      byKind[other] = freshPart(ev.otherFiles, ev.otherBytes, true)
    }
  } else {
    const p = byKind[kind] ?? freshPart(0, 0, false)
    if (ev.t === 'file') byKind[kind] = { ...p, estimated: false, index: ev.index, done: ev.done, size: ev.size, packed: ev.packed, name: ev.name, read: 0 }
    else byKind[kind] = { ...p, estimated: false, lines: ev.lines, read: ev.read, readTotal: ev.readTotal }
  }
  return { ...run, readingSince, byKind }
}

/** Log văn bản nén gzip thường nhỏ đi 5–15 lần; lấy mức giữa để ước phần đã đọc của file nén. */
const PACK_RATIO = 8

export type LogRunStage = 'prepare' | 'read' | 'analyze'

export interface LogProgressView {
  stage: LogRunStage
  /** 0..1 cho thanh tiến độ. */
  fraction: number
  /** File đang đọc (đếm chung cả access + error) / tổng số file. */
  fileNo: number
  fileTotal: number
  /** Đường dẫn file đang đọc. */
  fileName: string | null
  /** Tổng dung lượng trên đĩa của các file sẽ đọc. */
  bytesTotal: number
  lines: number
  /** Ước tổng số dòng khi đọc hết (null khi chưa đủ dữ liệu để ước). */
  linesEstimate: number | null
  /** Byte/giây đã đọc (sau giải nén). */
  speed: number | null
  etaSec: number | null
}

function fileShare(p: LogPartProgress): number {
  if (p.index < 1 || p.index > p.files || p.size <= 0) return 0
  return p.packed ? Math.min(0.95, p.read / (p.size * PACK_RATIO)) : Math.min(1, p.read / p.size)
}

export function logProgressView(run: LogRunProgress, now: number): LogProgressView {
  const parts = run.parts.map((k, i) => {
    const p = run.byKind[k]
    // Một phần xong khi đã đọc hết file, hoặc khi phần sau đã tự bắt đầu (phần này không có file nào)
    const laterStarted = run.parts.slice(i + 1).some((k2) => run.byKind[k2] && !run.byKind[k2]!.estimated)
    const started = !!p && !p.estimated
    const finished = !!p && started && (p.index > p.files || laterStarted)
    return { p, started, finished }
  })
  const anyStarted = parts.some((x) => x.started)
  const stage: LogRunStage = !anyStarted ? 'prepare' : parts.every((x) => x.finished) ? 'analyze' : 'read'

  let bytesTotal = 0
  let bytesDone = 0
  let fileTotal = 0
  let fileNo = 0
  let filesDone = 0
  let lines = 0
  let readTotal = 0
  let fileName: string | null = null
  for (const { p, started, finished } of parts) {
    if (!p) continue
    bytesTotal += p.bytes
    fileTotal += p.files
    lines += p.lines
    readTotal += p.readTotal
    if (finished) {
      bytesDone += p.bytes
      fileNo += p.files
      filesDone += p.files
    } else if (started && p.index >= 1) {
      const share = fileShare(p)
      bytesDone += Math.min(p.bytes, p.done + p.size * share)
      fileNo += Math.min(p.index, p.files)
      filesDone += Math.min(p.index - 1 + share, p.files)
      if (p.name) fileName = p.name
    }
  }
  const readFrac =
    stage === 'analyze' ? 1 : bytesTotal > 0 ? Math.min(1, bytesDone / bytesTotal) : fileTotal > 0 ? Math.min(1, filesDone / fileTotal) : 0
  const fraction = stage === 'prepare' ? 0.01 : stage === 'analyze' ? 0.97 : 0.02 + 0.93 * readFrac
  const elapsed = run.readingSince === null ? 0 : (now - run.readingSince) / 1000
  const speed = elapsed >= 2 && readTotal > 0 ? readTotal / elapsed : null
  const etaSec = stage === 'read' && readFrac >= 0.03 && elapsed >= 3 ? Math.round((elapsed * (1 - readFrac)) / readFrac) : null
  const linesEstimate = stage === 'analyze' ? lines : stage === 'read' && readFrac >= 0.05 && lines > 0 ? Math.round(lines / readFrac) : null
  return { stage, fraction, fileNo, fileTotal, fileName: stage === 'read' ? fileName : null, bytesTotal, lines, linesEstimate, speed, etaSec }
}
