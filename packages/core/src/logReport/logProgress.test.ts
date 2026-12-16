import { describe, expect, it } from 'vitest'
import { applyProgressEvent, logProgressView, newRunProgress, type LogKind, type LogProgressEvent, type LogRunProgress } from '@infra/shared'

const T0 = 1_000_000

function feed(run: LogRunProgress, kind: LogKind, evs: LogProgressEvent[], at = T0): LogRunProgress {
  return evs.reduce((p, e) => applyProgressEvent(p, kind, e, at), run)
}

describe('logProgressView', () => {
  it('starts in "prepare" until the server has found the files', () => {
    const v = logProgressView(newRunProgress(['access', 'error']), T0)
    expect(v).toMatchObject({ stage: 'prepare', fileNo: 0, fileTotal: 0, speed: null, etaSec: null, linesEstimate: null })
    expect(v.fraction).toBeGreaterThan(0)
    expect(v.fraction).toBeLessThan(0.05)
  })

  it('counts bytes on disk across both parts, the second one sized by the first', () => {
    let p = feed(newRunProgress(['access', 'error']), 'access', [
      { t: 'plan', files: 2, bytes: 1000, otherFiles: 1, otherBytes: 1000 },
      { t: 'file', index: 1, done: 0, size: 600, packed: false, name: '/var/log/httpd/access_log' },
      { t: 'lines', lines: 3000, read: 300, readTotal: 300 }
    ])
    let v = logProgressView(p, T0 + 10_000)
    expect(v).toMatchObject({ stage: 'read', fileNo: 1, fileTotal: 3, bytesTotal: 2000, fileName: '/var/log/httpd/access_log', lines: 3000 })
    // 300 of 2000 bytes = 15% of reading
    expect(v.fraction).toBeCloseTo(0.02 + 0.93 * 0.15, 5)
    expect(v.speed).toBe(30) // 300 B in 10 s
    expect(v.linesEstimate).toBe(20_000)
    expect(v.etaSec).toBe(57) // 10 s for 15% → ~57 s for the remaining 85%

    // access done; the error part has not reported yet → still reading, 2 of 3 files done
    p = feed(p, 'access', [{ t: 'file', index: 3, done: 1000, size: 0, packed: false, name: '' }])
    v = logProgressView(p, T0 + 20_000)
    expect(v).toMatchObject({ stage: 'read', fileNo: 2, fileTotal: 3, fileName: null })
    expect(v.fraction).toBeCloseTo(0.02 + 0.93 * 0.5, 5)

    // the error part reports its own numbers (replace the estimate) and finishes
    p = feed(p, 'error', [
      { t: 'plan', files: 1, bytes: 800, otherFiles: 0, otherBytes: 0 },
      { t: 'file', index: 1, done: 0, size: 800, packed: false, name: '/var/log/httpd/error_log' },
      { t: 'file', index: 2, done: 800, size: 0, packed: false, name: '' }
    ])
    v = logProgressView(p, T0 + 25_000)
    expect(v).toMatchObject({ stage: 'analyze', fileNo: 3, fileTotal: 3, bytesTotal: 1800, etaSec: null, linesEstimate: 3000 })
  })

  it('does not let a compressed file look finished before it is', () => {
    const p = feed(newRunProgress(['access']), 'access', [
      { t: 'plan', files: 1, bytes: 100, otherFiles: 0, otherBytes: 0 },
      { t: 'file', index: 1, done: 0, size: 100, packed: true, name: 'access_log-1.gz' },
      { t: 'lines', lines: 10, read: 5000, readTotal: 5000 }
    ])
    expect(logProgressView(p, T0 + 5000).fraction).toBeCloseTo(0.02 + 0.93 * 0.95, 5)
  })

  it('falls back to counting files when sizes are unknown (busybox ls)', () => {
    const p = feed(newRunProgress(['error']), 'error', [
      { t: 'plan', files: 4, bytes: 0, otherFiles: 0, otherBytes: 0 },
      { t: 'file', index: 3, done: 0, size: 0, packed: false, name: 'x' }
    ])
    expect(logProgressView(p, T0).fraction).toBeCloseTo(0.02 + 0.93 * 0.5, 5)
  })

  it('treats a part with no files as done once the next part starts', () => {
    // access: every source missing → the program prints its plan then stops, no "file" events
    const p = feed(
      feed(newRunProgress(['access', 'error']), 'access', [{ t: 'plan', files: 0, bytes: 0, otherFiles: 1, otherBytes: 50 }]),
      'error',
      [{ t: 'plan', files: 1, bytes: 50, otherFiles: 0, otherBytes: 0 }]
    )
    const v = logProgressView(p, T0)
    expect(v).toMatchObject({ stage: 'read', fileTotal: 1 })
  })

  it('keeps the speed and time left empty until there is enough to go on', () => {
    const p = feed(newRunProgress(['access']), 'access', [
      { t: 'plan', files: 1, bytes: 1000, otherFiles: 0, otherBytes: 0 },
      { t: 'file', index: 1, done: 0, size: 1000, packed: false, name: 'a' },
      { t: 'lines', lines: 1, read: 10, readTotal: 10 }
    ])
    expect(logProgressView(p, T0 + 1000)).toMatchObject({ speed: null, etaSec: null, linesEstimate: null })
  })
})
