import { generateKeyPairSync, sign } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { buildContactUrl, CONTACT_FINAL_URL_MAX, isValidContactUrl, parseCatalog, resolveContact, type CatalogV1 } from './catalog'

/**
 * Nút "Mua" / "Xin mã": danh mục mang `contact` (cấp nguồn) và `price` / `buyUrl` (cấp plugin), main
 * dựng URL cuối rồi mở bằng `shell.openExternal`. Ở đây: chỉ hai scheme an toàn, chỗ trống không
 * chèn được gì đổi máy đích, giá trị sai chỉ mất đúng trường đó.
 */

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const KEY = publicKey.export({ format: 'jwk' }).x as string
const MACHINE = 'ABCD-EFGH-JKMN-PQRS'

function signed(payload: Record<string, unknown>): string {
  const text = JSON.stringify({ version: 1, name: 'Example Publisher', key: KEY, sequence: 1, issuedAt: '', revoked: [], ...payload })
  const signature = sign(null, Buffer.from(`infra-plugin-catalog-v1\n${text}`, 'utf8'), privateKey).toString('base64url')
  return JSON.stringify({ format: 'infra-plugin-catalog', payload: text, signature })
}

function rawEntry(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'log-tool',
    name: 'Phân tích log',
    version: '1.2.0',
    category: 'tools',
    tags: [],
    permissions: [],
    access: 'restricted',
    package: { url: 'https://example.com/p.ipkg', sha256: 'a'.repeat(64), size: 10 },
    keys: {},
    ...over
  }
}

function parsed(payload: Record<string, unknown>): CatalogV1 {
  const r = parseCatalog(signed(payload), KEY)
  if (!r.ok) throw new Error(`catalog: ${r.error}`)
  return r.catalog
}

describe('mẫu URL liên hệ', () => {
  test('nhận https và mailto, kể cả có chỗ trống', () => {
    expect(isValidContactUrl('https://example.com/buy')).toBe(true)
    expect(isValidContactUrl('https://example.com/buy?m={machine}&p={plugin}&n={name}&v={version}')).toBe(true)
    expect(isValidContactUrl('https://example.com/{plugin}/buy')).toBe(true)
    expect(isValidContactUrl('mailto:user@example.com?subject=Code%20{plugin}&body={machine}')).toBe(true)
  })

  test('từ chối scheme khác, user:pass, ngoặc lẻ, khoảng trắng / ký tự vô hình, quá dài', () => {
    for (const bad of [
      'http://example.com/buy',
      'http://127.0.0.1:8080/buy',
      'file:///C:/Windows/System32/calc.exe',
      'javascript:alert(1)',
      'smb://203.0.113.10/share',
      'ms-settings:privacy',
      'https://user:pw@example.com/',
      'https://example.com@203.0.113.10/',
      'mailto:',
      'mailto:?subject=x',
      'https://example.com/buy?m={machin}',
      'https://example.com/buy?m={machine',
      'https://example.com/buy now',
      'https://example.com/buy\n',
      'https://example.com/\u202ebuy',
      'https://example.com/\u200bbuy',
      `https://example.com/${'a'.repeat(500)}`,
      '',
      42,
      null
    ]) {
      expect(isValidContactUrl(bad), String(bad)).toBe(false)
    }
  })

  test('URL cuối: thay chỗ trống bằng giá trị đã mã hoá, không đổi được máy đích', () => {
    const url = buildContactUrl('https://example.com/buy?m={machine}&p={plugin}&n={name}&v={version}', {
      machine: MACHINE,
      plugin: 'log-tool',
      name: 'Phân tích log & báo cáo',
      version: '1.2.0'
    })
    expect(url).toBe('https://example.com/buy?m=ABCD-EFGH-JKMN-PQRS&p=log-tool&n=Ph%C3%A2n%20t%C3%ADch%20log%20%26%20b%C3%A1o%20c%C3%A1o&v=1.2.0')
    // Giá trị chứa / @ ? # không làm ra máy khác
    const evil = buildContactUrl('https://example.com/{name}', { name: '@203.0.113.10/x?y#z' })
    expect(new URL(evil!).hostname).toBe('example.com')
    expect(buildContactUrl('https://example.com/a?m={machine}', {})).toBe('https://example.com/a?m=')
    expect(buildContactUrl('mailto:user@example.com?subject={plugin}', { plugin: 'log-tool' })).toBe('mailto:user@example.com?subject=log-tool')
    // Tên miền quốc tế → punycode: hộp xem trước hiện đúng máy sẽ mở
    expect(buildContactUrl('https://bücher.example/', {})).toBe('https://xn--bcher-kva.example/')
  })

  test('URL cuối quá dài (tên dài có dấu) → null, không cắt', () => {
    const long = 'ơ'.repeat(400)
    expect(buildContactUrl('https://example.com/?n={name}', { name: long })).toBeNull()
    expect(buildContactUrl('https://example.com/?n={name}', { name: 'ơ'.repeat(10) })!.length).toBeLessThanOrEqual(CONTACT_FINAL_URL_MAX)
  })

  test('mẫu sai thì không dựng gì', () => {
    expect(buildContactUrl('javascript:alert({machine})', { machine: MACHINE })).toBeNull()
  })
})

describe('danh mục: contact / price / buyUrl', () => {
  test('đọc được cả ba; không ghi thì null (danh mục cũ)', () => {
    const c = parsed({
      contact: { url: 'https://example.com/buy?m={machine}', label: 'Trang mua' },
      plugins: [rawEntry({ price: ' 199.000đ / năm ', buyUrl: 'mailto:user@example.com?subject={plugin}' }), rawEntry({ id: 'plain' })]
    })
    expect(c.contact).toEqual({ url: 'https://example.com/buy?m={machine}', label: 'Trang mua' })
    expect(c.plugins[0]).toMatchObject({ price: '199.000đ / năm', buyUrl: 'mailto:user@example.com?subject={plugin}' })
    expect(c.plugins[1]).toMatchObject({ price: null, buyUrl: null })
    expect(parsed({ plugins: [] }).contact).toBeNull()
  })

  test('giá trị sai chỉ bỏ trường đó, không bỏ entry hay cả nguồn', () => {
    const c = parsed({
      contact: { url: 'http://example.com/buy', label: 'x' },
      plugins: [
        rawEntry({ price: 'x'.repeat(41), buyUrl: 'javascript:alert(1)' }),
        rawEntry({ id: 'b', price: 'giá\u202e', buyUrl: 42 }),
        rawEntry({ id: 'c', price: 12 })
      ]
    })
    expect(c.contact).toBeNull()
    expect(c.plugins.map((p) => [p.id, p.price, p.buyUrl])).toEqual([
      ['log-tool', null, null],
      ['b', null, null],
      ['c', null, null]
    ])
    expect(c.dropped).toEqual([])
    // Nhãn sai: giữ link, bỏ nhãn
    expect(parsed({ contact: { url: 'https://example.com/', label: 'x'.repeat(41) }, plugins: [] }).contact).toEqual({ url: 'https://example.com/', label: null })
  })
})

describe('resolveContact', () => {
  const catalog = (over: Partial<CatalogV1> = {}): CatalogV1 =>
    parsed({
      contact: { url: 'https://example.com/buy?m={machine}&p={plugin}', label: 'Trang mua' },
      plugins: [rawEntry({ price: '199.000đ / năm' }), rawEntry({ id: 'solo', buyUrl: 'mailto:user@example.com?subject={name}%20{version}' }), rawEntry({ id: 'gift' })],
      ...over
    })

  test('plugin có giá → "Mua", URL của nguồn có mã máy + id plugin', () => {
    expect(resolveContact(catalog(), 'log-tool', MACHINE)).toEqual({
      ok: true,
      url: 'https://example.com/buy?m=ABCD-EFGH-JKMN-PQRS&p=log-tool',
      scheme: 'https',
      kind: 'buy',
      label: 'Trang mua',
      price: '199.000đ / năm'
    })
    expect(resolveContact(catalog(), 'gift', MACHINE)).toMatchObject({ ok: true, kind: 'contact', price: null })
  })

  test('buyUrl của plugin thắng contact của nguồn (không mang nhãn của nguồn)', () => {
    expect(resolveContact(catalog(), 'solo', MACHINE)).toMatchObject({
      ok: true,
      url: 'mailto:user@example.com?subject=Ph%C3%A2n%20t%C3%ADch%20log%201.2.0',
      scheme: 'mailto',
      label: null
    })
  })

  test('cấp nguồn: chỗ trống của plugin để rỗng; không đọc được mã máy cũng vẫn mở được', () => {
    expect(resolveContact(catalog(), null, MACHINE)).toMatchObject({ ok: true, url: 'https://example.com/buy?m=ABCD-EFGH-JKMN-PQRS&p=', kind: 'contact' })
    expect(resolveContact(catalog(), null, null)).toMatchObject({ ok: true, url: 'https://example.com/buy?m=&p=' })
  })

  test('lỗi nói được nguyên nhân', () => {
    expect(resolveContact(null, 'log-tool', MACHINE)).toEqual({ ok: false, error: 'not-found' })
    expect(resolveContact(catalog(), 'missing', MACHINE)).toEqual({ ok: false, error: 'not-found' })
    expect(resolveContact(catalog({ contact: null }), 'log-tool', MACHINE)).toEqual({ ok: false, error: 'no-link' })
    expect(resolveContact(catalog({ contact: null }), null, MACHINE)).toEqual({ ok: false, error: 'no-link' })
    // Mẫu hợp lệ nhưng URL cuối quá dài (tên plugin dài có dấu)
    const longName = parsed({ contact: { url: 'https://example.com/?n={name}', label: null }, plugins: [rawEntry({ name: 'ữ'.repeat(80) })] })
    const longer: CatalogV1 = { ...longName, contact: { url: `https://example.com/?a={name}&b={name}&c={name}`, label: null } }
    expect(resolveContact(longer, 'log-tool', MACHINE)).toEqual({ ok: false, error: 'invalid-url' })
  })
})

describe('nguồn đề xuất (featured)', () => {
  const otherKey = (): string => generateKeyPairSync('ed25519').publicKey.export({ format: 'jwk' }).x as string
  const A = otherKey()
  const B = otherKey()

  test('danh mục không có trường featured (mọi danh mục cũ) → danh sách rỗng', () => {
    expect(parsed({ plugins: [] }).featured).toEqual([])
  })

  test('giữ entry hợp lệ, bỏ riêng từng entry sai mà không hỏng cả danh mục', () => {
    const c = parsed({
      plugins: [rawEntry()],
      featured: [
        { name: 'Example Plugins', catalogUrl: 'https://example.com/a/catalog.json', key: A },
        { name: 'http thường', catalogUrl: 'http://example.com/b/catalog.json', key: B },
        { name: 'Khoá hỏng', catalogUrl: 'https://example.com/c/catalog.json', key: 'not-a-key' },
        { name: 'Trùng khoá', catalogUrl: 'https://example.com/d/catalog.json', key: A },
        { name: 'Chính nó', catalogUrl: 'https://example.com/e/catalog.json', key: KEY },
        { catalogUrl: 'https://example.com/f/catalog.json', key: B },
        'chuỗi lạ'
      ]
    })
    expect(c.plugins).toHaveLength(1)
    expect(c.featured).toEqual([{ name: 'Example Plugins', catalogUrl: 'https://example.com/a/catalog.json', key: A }])
  })

  test('tối đa 8 nguồn; featured không phải mảng thì bỏ qua', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ name: `Nguồn ${i}`, catalogUrl: `https://example.com/${i}/catalog.json`, key: otherKey() }))
    expect(parsed({ plugins: [], featured: many }).featured).toHaveLength(8)
    expect(parsed({ plugins: [], featured: { name: 'x' } }).featured).toEqual([])
  })
})
