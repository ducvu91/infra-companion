import type { BrowserWindow } from 'electron'

/**
 * Đưa cửa sổ chính trở lại — một chỗ duy nhất cho khay, thông báo của hệ điều hành, nhân vật ngoài
 * desktop, MCP và Setup. Trước đây mỗi nơi tự viết và sai theo hai kiểu khác nhau, cả hai đều im lặng:
 *
 *  - `focus()` lên cửa sổ đang ẩn không làm gì cả: bấm thông báo lúc app ở khay thì không có gì mở ra.
 *  - `BrowserWindow.getAllWindows()[0]` KHÔNG phải cửa sổ chính mà là cửa sổ tạo SAU CÙNG: lúc nhân vật
 *    ngoài desktop hay cửa sổ giám sát tách rời đang mở thì bấm thông báo trỏ nhầm vào chúng.
 */

/**
 * Làm cho cửa sổ hiện ra VÀ vẽ được.
 *
 * Hỏi `isVisible()` TRƯỚC `restore()`. Cửa sổ thu nhỏ rồi mới vào khay: `restore()` làm nó hiện ra
 * nhưng trang vẫn tưởng mình đang ẩn (`document.hidden` = true, 0 khung/giây) nên cả app đứng hình.
 * Hỏi sau đó thì `isVisible()` đã là true, và `show()` — thứ duy nhất đánh thức trang — bị bỏ qua.
 *
 * `focus: false` cho lúc app tự bung ra chứ không phải user gọi: đừng để phím đang gõ ở app khác rơi
 * vào đây.
 */
export function revealWindow(win: BrowserWindow, opts: { focus: boolean }): void {
  if (win.isDestroyed()) return
  const hidden = !win.isVisible()
  if (win.isMinimized()) win.restore()
  if (hidden) {
    if (opts.focus) win.show()
    else win.showInactive()
  }
  if (opts.focus) win.focus()
}

let opener: (() => void) | null = null

/** `main/index.ts` đăng ký một lần: chỉ nó biết cửa sổ nào là cửa sổ chính. */
export function setMainWindowOpener(open: () => void): void {
  opener = open
}

/** Mở lại cửa sổ chính từ bất kỳ đâu trong main (bấm thông báo…), kể cả khi app đang ở khay. */
export function openMainWindow(): void {
  opener?.()
}
