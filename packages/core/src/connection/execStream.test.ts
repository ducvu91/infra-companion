import { describe, expect, test } from 'vitest'
import { LineBuffer } from './execStream'

describe('LineBuffer', () => {
  test('chỉ trả dòng ĐÃ TRỌN VẸN, giữ lại phần dở', () => {
    const buf = new LineBuffer()
    expect(buf.push('mot\nhai\nba')).toEqual(['mot', 'hai'])
    expect(buf.push(' phan sau\n')).toEqual(['ba phan sau'])
  })

  test('dòng bị cắt làm nhiều chunk vẫn ghép lại đúng', () => {
    // Chunk SSH cắt ở đâu là chuyện tầng vận chuyển, không theo ranh giới dòng
    const buf = new LineBuffer()
    expect(buf.push('ERR')).toEqual([])
    expect(buf.push('OR: khong')).toEqual([])
    expect(buf.push(' noi duoc\n')).toEqual(['ERROR: khong noi duoc'])
  })

  test('CRLF và CR đều quy về một dòng (log từ máy Windows/thiết bị mạng)', () => {
    expect(new LineBuffer().push('a\r\nb\rc\n')).toEqual(['a', 'b', 'c'])
  })

  test('flush trả dòng cuối không có \\n — bỏ qua là nuốt mất chính nó', () => {
    const buf = new LineBuffer()
    expect(buf.push('dong cuoi khong xuong dong')).toEqual([])
    expect(buf.flush()).toEqual(['dong cuoi khong xuong dong'])
    expect(buf.flush()).toEqual([]) // gọi lại không nhân đôi
  })

  test('dòng trống được giữ, không bị nuốt', () => {
    expect(new LineBuffer().push('a\n\nb\n')).toEqual(['a', '', 'b'])
  })

  test('chunk rỗng không sinh ra dòng ma', () => {
    const buf = new LineBuffer()
    expect(buf.push('')).toEqual([])
    expect(buf.flush()).toEqual([])
  })
})
