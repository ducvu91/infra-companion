/**
 * Quét nền của sơ đồ hạ tầng ("Canh nền"): host nào tới lượt quét. Hàm thuần — main chỉ gom dữ
 * kiện (Monitoring, kho sơ đồ, vault) rồi gọi.
 *
 * Chỉ quét host mà người dùng ĐÃ chủ động dùng sơ đồ (từng quét thành công) và đang bật Monitoring:
 * quét nền là để phát hiện kết nối mất, không phải để âm thầm mở SSH tới cả fleet.
 */

/** Mỗi host tối đa một lần quét nền mỗi 2 phút. */
export const MAP_WATCH_INTERVAL_MS = 120_000

export interface MapWatchCandidate {
  hostId: string
  /** Host SSH còn trong vault. */
  ssh: boolean
  /** Đang có lượt quét khác (bấm tay hoặc nền) chạy trên host này. */
  inFlight: boolean
  /** Tạm bỏ qua tới mốc này (cần mật khẩu / host key lạ); null = không bị chặn. */
  blockedUntil: number | null
  /** Mẫu Monitoring mới nhất trả lời được. Máy đang không trả lời thì lệnh quét chỉ treo tới timeout. */
  monitorOk: boolean
  /** Lần thử quét sơ đồ gần nhất; null = chưa từng quét. */
  last: { attemptAt: number; everOk: boolean } | null
}

export function pickMapWatchTargets(candidates: readonly MapWatchCandidate[], now: number, intervalMs: number = MAP_WATCH_INTERVAL_MS): string[] {
  return candidates
    .filter((c) => {
      if (!c.ssh || c.inFlight || !c.monitorOk) return false
      if (c.blockedUntil !== null && c.blockedUntil > now) return false
      return c.last !== null && c.last.everOk && now - c.last.attemptAt >= intervalMs
    })
    .map((c) => c.hostId)
}
