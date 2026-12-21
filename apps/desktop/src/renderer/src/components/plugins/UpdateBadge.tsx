/**
 * Huy hiệu số bản cập nhật plugin trên lối vào Market. Không có gì để cập nhật thì không vẽ gì.
 * Màu accent chứ không đỏ: có bản mới không phải lỗi, đỏ để dành cho cảnh báo thật.
 * Chữ trắng trên nền accent đặc (không dùng `accent-fg`: với màu nhấn tự chọn, fg = chính màu nhấn).
 */
export function UpdateBadge({ count, className = '' }: { readonly count: number; readonly className?: string }) {
  if (count <= 0) return null
  return (
    <span
      aria-hidden
      data-update-badge={count}
      className={`ui-update-badge bg-accent flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[9px] leading-none font-semibold text-white tabular-nums ${className}`}
    >
      {count > 9 ? '9+' : count}
    </span>
  )
}
