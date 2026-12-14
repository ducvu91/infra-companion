import { describe, expect, it } from 'vitest'
import { MAP_WATCH_INTERVAL_MS, pickMapWatchTargets, type MapWatchCandidate } from './watch'

const NOW = 10_000_000
const cand = (hostId: string, over: Partial<MapWatchCandidate> = {}): MapWatchCandidate => ({
  hostId,
  ssh: true,
  inFlight: false,
  blockedUntil: null,
  monitorOk: true,
  last: { attemptAt: NOW - MAP_WATCH_INTERVAL_MS, everOk: true },
  ...over
})

describe('pickMapWatchTargets', () => {
  it('host đủ điều kiện và đã tới lượt thì được quét', () => {
    expect(pickMapWatchTargets([cand('app-01')], NOW)).toEqual(['app-01'])
  })

  it('chưa từng quét sơ đồ thành công thì không tự mở SSH tới nó', () => {
    expect(pickMapWatchTargets([cand('app-01', { last: null }), cand('app-02', { last: { attemptAt: 0, everOk: false } })], NOW)).toEqual([])
  })

  it('mới quét gần đây (bấm tay hay nền) thì chờ tới lượt', () => {
    expect(pickMapWatchTargets([cand('app-01', { last: { attemptAt: NOW - 30_000, everOk: true } })], NOW)).toEqual([])
  })

  it('đang quét dở, không phải SSH, hoặc Monitoring báo không trả lời thì bỏ qua', () => {
    expect(pickMapWatchTargets([cand('a', { inFlight: true }), cand('b', { ssh: false }), cand('c', { monitorOk: false })], NOW)).toEqual([])
  })

  it('host cần người nhập mật khẩu bị tạm chặn tới mốc, hết mốc thì thử lại', () => {
    const blocked = cand('app-05', { blockedUntil: NOW + 1 })
    expect(pickMapWatchTargets([blocked], NOW)).toEqual([])
    expect(pickMapWatchTargets([blocked], NOW + 1)).toEqual(['app-05'])
  })

  it('giữ thứ tự đầu vào, chỉ lọc', () => {
    expect(pickMapWatchTargets([cand('app-03'), cand('app-01', { inFlight: true }), cand('app-02')], NOW)).toEqual(['app-03', 'app-02'])
  })
})
