import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOG_AI_FIX_MARKER } from '@infra/shared'
import { AiService } from './AiService'

/** Bắt request gửi đi và trả về `reply` như API thật — không gọi mạng. */
function stubFetch(reply: unknown): { bodies: Array<Record<string, unknown>> } {
  const bodies: Array<Record<string, unknown>> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string }) => {
      bodies.push(JSON.parse(init.body) as Record<string, unknown>)
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
  )
  return { bodies }
}

const GEMINI = { provider: 'gemini' as const, model: 'gemini-test', apiKey: 'test-key' }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AiService.ask — Gemini', () => {
  it('reports an answer cut off by the token limit instead of an unexplained empty string', async () => {
    // Model có bước suy luận: nghĩ hết trần token, không còn phần trả lời
    const { bodies } = stubFetch({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'thinking…', thought: true }] } }] })
    const res = await new AiService().ask(GEMINI, { mode: 'log-report', input: 'summary' })
    expect(res).toMatchObject({ text: '', truncated: true, finish: 'MAX_TOKENS' })
    // Trần đủ rộng cho model suy luận (1500 cũ là nguyên nhân câu trả lời rỗng)
    expect((bodies[0]!.generationConfig as { maxOutputTokens: number }).maxOutputTokens).toBeGreaterThanOrEqual(8192)
  })

  it('asks for the fix guide after the marker line the page splits on', async () => {
    const { bodies } = stubFetch({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }] })
    await new AiService().ask(GEMINI, { mode: 'log-report', input: 'summary' })
    expect(JSON.stringify(bodies[0])).toContain(LOG_AI_FIX_MARKER)
  })

  it('returns only the answer, never the model\'s internal thoughts', async () => {
    stubFetch({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'secret plan', thought: true }, { text: '## Main cause\nWorkers ran out.' }] } }] })
    const res = await new AiService().ask(GEMINI, { mode: 'log-report', input: 'summary' })
    expect(res).toMatchObject({ text: '## Main cause\nWorkers ran out.', truncated: false })
  })

  it('passes on the provider\'s stop reason when the answer is filtered out', async () => {
    // Bộ lọc nội dung chặn câu TRẢ LỜI: có candidate nhưng không có phần chữ nào
    stubFetch({ candidates: [{ finishReason: 'SAFETY' }] })
    const res = await new AiService().ask(GEMINI, { mode: 'log-report', input: 'summary' })
    expect(res).toMatchObject({ text: '', truncated: false, finish: 'SAFETY' })
  })

  it('says why a blocked request has no answer', async () => {
    stubFetch({ promptFeedback: { blockReason: 'SAFETY' } })
    await expect(new AiService().ask(GEMINI, { mode: 'log-report', input: 'summary' })).rejects.toThrow(/SAFETY/)
  })
})

describe('AiService.ask — OpenAI / Ollama', () => {
  it('flags a reply that stopped at the length limit', async () => {
    stubFetch({ choices: [{ finish_reason: 'length', message: { content: 'partial' } }] })
    const res = await new AiService().ask({ provider: 'openai', model: 'gpt-test', apiKey: 'test-key' }, { mode: 'log-report', input: 'x' })
    expect(res).toMatchObject({ text: 'partial', truncated: true })
  })

  it('reads Ollama\'s done_reason', async () => {
    stubFetch({ done_reason: 'stop', message: { content: 'ok' } })
    const res = await new AiService().ask({ provider: 'ollama', model: 'llama-test' }, { mode: 'explain', input: 'ls' })
    expect(res).toMatchObject({ text: 'ok', truncated: false })
  })
})
