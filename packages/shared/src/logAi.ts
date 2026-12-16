/**
 * Câu trả lời AI của trang Phân tích log có hai phần: phân tích (nguyên nhân, bằng chứng, ảnh
 * hưởng) và HƯỚNG DẪN KHẮC PHỤC. Phần sau là thứ user cần làm nên trang vẽ nó thành một thẻ
 * riêng, nổi hơn — muốn tách được thì prompt bắt AI in một dòng phân cách cố định trước nó.
 *
 * Model không phải lúc nào cũng nghe lời (và câu trả lời cũ đã lưu trong lịch sử thì chưa có dòng
 * phân cách), nên còn một đường dự phòng: tiêu đề kiểu "What to do next" / "Hướng dẫn khắc phục".
 * Không tìm được thì trả nguyên văn, `fix = null` — trang hiện như trước, không mất chữ nào.
 */

/** Dòng phân cách AI in ngay trước phần hướng dẫn khắc phục (xem prompt `log-report` ở core). */
export const LOG_AI_FIX_MARKER = '===FIX==='

export interface LogAiParts {
  analysis: string
  fix: string | null
}

/** Bỏ trang trí Markdown quanh một dòng: `#`, `**`, `` ` ``, số thứ tự "4)" / "4.". */
function bare(line: string): string {
  return line
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[*_`]+|[*_`]+$/g, '')
    .replace(/^\d+\s*[.)]\s*/, '')
    .replace(/^[*_`]+|[*_`:：]+$/g, '')
    .trim()
}

/**
 * Tiêu đề mở đầu phần khắc phục, ở 3 ngôn ngữ app hỗ trợ. Phải là CẢ dòng (cho phép thêm một
 * ngoặc chú thích) — "1. Fix the timeout." là một bước, không phải tiêu đề.
 */
const FIX_HEADING =
  /^(what to do( next)?|next steps?|how to fix|fix( guide)?|remediation|recommended actions?|việc (nên|cần) làm( tiếp)?|(các )?bước tiếp theo|hướng dẫn (khắc phục|xử lý|fix)|cách (khắc phục|xử lý)|khắc phục|xử lý|対処(手順|方法)?|対応(手順|方法)?|次にやること|次の手順)(\s*[(（].*)?$/i

/** Dòng trông như tiêu đề: có `#`, hoặc in đậm cả dòng, hoặc "4) …" ngắn. */
function headingLike(line: string): boolean {
  const s = line.trim()
  if (s.length === 0 || s.length > 80) return false
  return /^#{1,6}\s/.test(s) || /^\*\*.+\*\*:?$/.test(s) || /^\d+\s*[.)]\s*\S/.test(s)
}

export function splitLogAiAnswer(text: string): LogAiParts {
  const lines = text.split(/\r?\n/)
  const marker = lines.findIndex((l) => bare(l) === LOG_AI_FIX_MARKER)
  if (marker >= 0) {
    const fix = lines.slice(marker + 1).join('\n').trim()
    return { analysis: lines.slice(0, marker).join('\n').trim(), fix: fix || null }
  }
  // Dự phòng: tiêu đề phần khắc phục. Bỏ dòng đầu — cả câu trả lời mở bằng nó thì không có gì để tách.
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!
    if (!headingLike(line) || !FIX_HEADING.test(bare(line))) continue
    const fix = lines.slice(i + 1).join('\n').trim()
    if (!fix) break
    return { analysis: lines.slice(0, i).join('\n').trim(), fix }
  }
  return { analysis: text.trim(), fix: null }
}
