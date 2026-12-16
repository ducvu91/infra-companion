import { describe, expect, it } from 'vitest'
import { LOG_AI_FIX_MARKER, splitLogAiAnswer } from '@infra/shared'

describe('splitLogAiAnswer', () => {
  it('splits at the marker line and drops the marker', () => {
    const text = ['**Main cause**: backend timeouts.', '', `${LOG_AI_FIX_MARKER}`, '1. Check the proxy timeout.', '```sh', 'grep -i timeout /etc/httpd/conf/httpd.conf', '```'].join('\n')
    const r = splitLogAiAnswer(text)
    expect(r.analysis).toBe('**Main cause**: backend timeouts.')
    expect(r.fix).toBe(['1. Check the proxy timeout.', '```sh', 'grep -i timeout /etc/httpd/conf/httpd.conf', '```'].join('\n'))
    expect(r.fix).not.toContain(LOG_AI_FIX_MARKER)
  })

  it('accepts the marker wrapped in Markdown decoration', () => {
    for (const line of [`**${LOG_AI_FIX_MARKER}**`, `\`${LOG_AI_FIX_MARKER}\``, `## ${LOG_AI_FIX_MARKER}`, `  ${LOG_AI_FIX_MARKER}  `]) {
      const r = splitLogAiAnswer(`Cause.\n${line}\n1. Step`)
      expect(r, line).toEqual({ analysis: 'Cause.', fix: '1. Step' })
    }
  })

  it('falls back to a fix heading for older answers without the marker', () => {
    const en = splitLogAiAnswer('### 1) Main cause\nTimeouts.\n### 4) What to do next\n1. Look at the proxy.')
    expect(en).toEqual({ analysis: '### 1) Main cause\nTimeouts.', fix: '1. Look at the proxy.' })
    const vi = splitLogAiAnswer('**Nguyên nhân chính**\nQuá tải.\n**4) Việc nên làm tiếp:**\n1. Kiểm tra cấu hình.')
    expect(vi.fix).toBe('1. Kiểm tra cấu hình.')
    expect(vi.analysis).toBe('**Nguyên nhân chính**\nQuá tải.')
    expect(splitLogAiAnswer('原因\n負荷。\n## 対処手順\n1. 設定を確認').fix).toBe('1. 設定を確認')
  })

  it('does not treat a numbered step inside the text as the fix heading', () => {
    const text = 'Cause.\n1. Fix the timeout first because it is the main cause of 5xx errors seen across the whole window today\n2. Then the rest.'
    expect(splitLogAiAnswer(text)).toEqual({ analysis: text, fix: null })
    const short = 'Cause.\n1. Fix the timeout.\n2. Reload.'
    expect(splitLogAiAnswer(short)).toEqual({ analysis: short, fix: null })
  })

  it('keeps the whole text when there is nothing to split', () => {
    expect(splitLogAiAnswer('Just an analysis.\n- a\n- b')).toEqual({ analysis: 'Just an analysis.\n- a\n- b', fix: null })
    // Dòng phân cách ở cuối, không có gì sau nó: không có thẻ khắc phục rỗng
    expect(splitLogAiAnswer(`Cause.\n${LOG_AI_FIX_MARKER}\n  `)).toEqual({ analysis: 'Cause.', fix: null })
    // Tiêu đề ở dòng đầu: không tách (sẽ ra phân tích rỗng)
    expect(splitLogAiAnswer('## How to fix\n1. Step').fix).toBeNull()
  })
})
