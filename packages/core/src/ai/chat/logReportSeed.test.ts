import { describe, expect, it } from 'vitest'
import { AI_CHAT_LOG_REPORT_CHARS, cleanLogReportContext, LOG_AI_FIX_MARKER, logReportChatSeed } from '@infra/shared'

const BRIEF = 'Range: last 24h (server local time).\n## Access log\nTop IPs: 198.51.100.20 12600 req'

const seedOf = (answer: string) =>
  logReportChatSeed({
    hostLabel: 'app-01',
    title: 'app-01 · 24 giờ · 17/12 11:42',
    brief: BRIEF,
    answer,
    askText: 'Phân tích báo cáo log của app-01',
    fixHeading: 'Hướng dẫn khắc phục',
    ts: 42
  })

describe('logReportChatSeed', () => {
  it('tin user mang báo cáo + host, tin assistant là câu trả lời đã có', () => {
    const [user, assistant] = seedOf('Nguyên nhân: backend quá tải.')
    expect(user).toEqual({
      role: 'user',
      text: 'Phân tích báo cáo log của app-01',
      ts: 42,
      context: { hostLabel: 'app-01', logReport: { title: 'app-01 · 24 giờ · 17/12 11:42', brief: BRIEF } }
    })
    expect(assistant).toEqual({ role: 'assistant', ts: 42, steps: [{ text: 'Nguyên nhân: backend quá tải.', calls: [] }] })
  })

  it('dòng phân cách của trang đổi thành tiêu đề phần khắc phục', () => {
    const [, assistant] = seedOf(`Nguyên nhân: backend quá tải.\n${LOG_AI_FIX_MARKER}\n1. Kiểm tra pool.\n2. ⚠️ Tăng MaxRequestWorkers.`)
    const text = assistant?.role === 'assistant' ? assistant.steps[0]!.text : ''
    expect(text).not.toContain(LOG_AI_FIX_MARKER)
    expect(text).toBe('Nguyên nhân: backend quá tải.\n\n## Hướng dẫn khắc phục\n\n1. Kiểm tra pool.\n2. ⚠️ Tăng MaxRequestWorkers.')
  })

  it('câu trả lời chỉ có phần khắc phục → không để dòng trống ở đầu', () => {
    const [, assistant] = seedOf(`${LOG_AI_FIX_MARKER}\n1. Kiểm tra pool.`)
    expect(assistant?.role === 'assistant' && assistant.steps[0]!.text).toBe('## Hướng dẫn khắc phục\n\n1. Kiểm tra pool.')
  })
})

describe('cleanLogReportContext', () => {
  it('sai kiểu hoặc tóm tắt rỗng → bỏ', () => {
    for (const bad of [null, 'text', 5, {}, { title: 'x' }, { title: 'x', brief: '   ' }, { brief: 7 }]) expect(cleanLogReportContext(bad)).toBeUndefined()
  })

  it('gọn nhãn, cắt bản tóm tắt quá dài, nhãn sai kiểu thành rỗng', () => {
    const out = cleanLogReportContext({ title: '  app-01 ·\n 24h  ', brief: 'y'.repeat(AI_CHAT_LOG_REPORT_CHARS + 50) })
    expect(out?.title).toBe('app-01 · 24h')
    expect(out?.brief).toHaveLength(AI_CHAT_LOG_REPORT_CHARS)
    expect(cleanLogReportContext({ title: 3, brief: 'b' })).toEqual({ title: '', brief: 'b' })
  })
})
