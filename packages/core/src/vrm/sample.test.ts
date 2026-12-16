import { describe, expect, it } from 'vitest'
import {
  isRetiredSamplePath,
  orderSamplesForStart,
  replacementSampleFor,
  sampleDownloadCap,
  sampleErrorMessage,
  VRM_SAMPLE_MODELS
} from '@infra/shared'

describe('danh sách model mẫu', () => {
  it('mỗi model có đủ thông tin để tải và kiểm', () => {
    for (const m of VRM_SAMPLE_MODELS) {
      expect(m.id).toBeTruthy()
      expect(m.url.startsWith('https://')).toBe(true)
      // sha256 là 64 ký tự hex — sai định dạng thì mọi lượt tải đều hỏng ở bước kiểm
      expect(m.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(m.sizeBytes).toBeGreaterThan(0)
      expect(m.fileName.endsWith('.vrm')).toBe(true)
    }
  })

  it('model mặc định (phần tử đầu) là Violet Scholar, các model cũ vẫn còn', () => {
    // `StartScreen` mời tải phần tử đầu. Bỏ một model khỏi danh sách thì `retireOldSamples` xoá
    // file đó trên máy người đang dùng nó, nên đổi mặc định là đổi THỨ TỰ, không phải bỏ
    expect(VRM_SAMPLE_MODELS[0]?.id).toBe('violet-scholar')
    for (const id of ['pink-pastel', 'lavender-cat', 'lilac-bloom']) {
      expect(VRM_SAMPLE_MODELS.some((m) => m.id === id), id).toBe(true)
    }
  })

  it('Lavender Cat bản vẽ lại (v0.12.0) dùng tên file MỚI, không đè tên cũ', () => {
    // Giữ `lavender-cat.vrm` thì máy đã tải bản cũ coi như đã có và không bao giờ nhận bản mới;
    // đăng đè asset cũ thì mọi bản app đã phát hành từ chối nó vì sai sha256
    const cat = VRM_SAMPLE_MODELS.find((m) => m.id === 'lavender-cat')
    expect(cat?.fileName).toBe('lavender-cat-v2.vrm')
    expect(VRM_SAMPLE_MODELS.some((m) => m.fileName === 'lavender-cat.vrm')).toBe(false)
    // …nên bản cũ trong thư mục của app được thu hồi ở lần mở kế tiếp
    const dir = 'C:\\Users\\deploy\\AppData\\Roaming\\app\\vrm-samples'
    const current = VRM_SAMPLE_MODELS.map((m) => m.fileName)
    expect(isRetiredSamplePath(dir + '\\lavender-cat.vrm', dir, current)).toBe(true)
  })

  it('id không trùng nhau', () => {
    expect(new Set(VRM_SAMPLE_MODELS.map((m) => m.id)).size).toBe(VRM_SAMPLE_MODELS.length)
  })

  it('tên file không trùng nhau (không phân biệt hoa/thường)', () => {
    // Hai model cùng tên file thì tải cái sau là ghi đè cái trước trong `vrm-samples/`
    const names = VRM_SAMPLE_MODELS.map((m) => m.fileName.toLowerCase())
    expect(new Set(names).size).toBe(names.length)
  })

  it('tên file trên máy trùng tên asset trên release', () => {
    // Lệch thì người đăng dễ đính kèm nhầm tên → mọi lượt tải 404
    for (const m of VRM_SAMPLE_MODELS) expect(m.url.endsWith('/' + m.fileName)).toBe(true)
  })

  it('model mẫu hiện hành không bao giờ bị coi là thu hồi', () => {
    // Quên đưa model mới vào danh sách tên file thì app sẽ xoá nó ngay sau khi tải
    const dir = 'C:\\Users\\deploy\\AppData\\Roaming\\app\\vrm-samples'
    const current = VRM_SAMPLE_MODELS.map((m) => m.fileName)
    for (const m of VRM_SAMPLE_MODELS) expect(isRetiredSamplePath(dir + '\\' + m.fileName, dir, current)).toBe(false)
  })

  it('luôn ghi tác giả và giấy phép', () => {
    // Repo public: đưa model của người khác vào mà không nói giấy phép là chỗ dễ sai nhất
    for (const m of VRM_SAMPLE_MODELS) {
      expect(m.author.length).toBeGreaterThan(0)
      expect(m.license.length).toBeGreaterThan(0)
      expect(m.licenseUrl.startsWith('https://')).toBe(true)
    }
  })

  it('tải qua HTTPS, không bao giờ HTTP trần', () => {
    for (const m of VRM_SAMPLE_MODELS) {
      for (const u of [m.url, ...(m.mirrors ?? [])]) expect(u.startsWith('https://')).toBe(true)
    }
  })
})

describe('trần dung lượng tải', () => {
  it('nới hơn cỡ thật để chênh lệch bình thường không bị chặn nhầm', () => {
    expect(sampleDownloadCap(10_000_000)).toBeGreaterThan(10_000_000)
  })

  it('nhưng không nới vô hạn — link chuyển hướng sai phải bị chặn', () => {
    expect(sampleDownloadCap(10_000_000)).toBeLessThan(20_000_000)
  })

  it('model nhỏ vẫn có trần tối thiểu hợp lý', () => {
    // Không có sàn thì một model 1 KB sẽ bị chặn ngay bởi phần đệm của giao thức
    expect(sampleDownloadCap(1000)).toBeGreaterThanOrEqual(1_000_000)
  })
})

describe('câu báo lỗi', () => {
  it('mỗi nguyên nhân một câu khác nhau, nói được việc phải làm', () => {
    const msgs = (['network', 'checksum', 'canceled', 'io', 'unknown'] as const).map(sampleErrorMessage)
    expect(new Set(msgs).size).toBe(msgs.length)
    for (const m of msgs) expect(m.length).toBeGreaterThan(10)
  })

  it('lỗi mã kiểm tra nói rõ file đã bị BỎ — không để user tưởng đã tải xong', () => {
    expect(sampleErrorMessage('checksum')).toMatch(/bỏ|không khớp/i)
  })
})

describe('model mẫu đã bị thu hồi', () => {
  const dir = 'C:\\Users\\deploy\\AppData\\Roaming\\app\\vrm-samples'
  const current = ['pink-pastel.vrm']

  it('model mẫu cũ trong thư mục của app → thu hồi', () => {
    expect(isRetiredSamplePath(dir + '\\sendagaya-shino.vrm', dir, current)).toBe(true)
  })

  it('model mẫu hiện hành → giữ', () => {
    expect(isRetiredSamplePath(dir + '\\pink-pastel.vrm', dir, current)).toBe(false)
  })

  it('file của USER ở chỗ khác không bao giờ bị thu hồi, kể cả trùng tên model cũ', () => {
    // Xoá nhầm ở đây là xoá file của người dùng — lỗi nặng nhất hàm này có thể gây ra
    expect(isRetiredSamplePath('D:\\models\\sendagaya-shino.vrm', dir, current)).toBe(false)
    expect(isRetiredSamplePath('D:\\models\\my-avatar.vrm', dir, current)).toBe(false)
  })

  it('thư mục chỉ TRÙNG TIỀN TỐ tên thì không tính là thư mục của app', () => {
    expect(isRetiredSamplePath(dir + '-backup\\sendagaya-shino.vrm', dir, current)).toBe(false)
  })

  it('không phân biệt hoa/thường và dấu gạch chéo (Windows trả cả hai kiểu)', () => {
    const alt = dir.replace(/\\/g, '/').toUpperCase()
    expect(isRetiredSamplePath(alt + '/Sendagaya-Shino.VRM', dir, current)).toBe(true)
    expect(isRetiredSamplePath(alt + '/PINK-PASTEL.VRM', dir, current)).toBe(false)
  })

  it('file nằm sâu hơn một cấp, hoặc thư mục rỗng → để yên', () => {
    expect(isRetiredSamplePath(dir + '\\sub\\old.vrm', dir, current)).toBe(false)
    expect(isRetiredSamplePath('sendagaya-shino.vrm', '', current)).toBe(false)
  })
})

describe('model thay thế cho bản đã thu hồi', () => {
  it('Lavender Cat cũ → mời tải Lavender Cat mới, dù đường dẫn hay hoa/thường khác nhau', () => {
    expect(replacementSampleFor('lavender-cat.vrm')?.id).toBe('lavender-cat')
    expect(replacementSampleFor('C:\\Users\\deploy\\AppData\\Roaming\\app\\vrm-samples\\Lavender-Cat.VRM')?.id).toBe('lavender-cat')
    expect(replacementSampleFor('/home/deploy/.config/app/vrm-samples/lavender-cat.vrm')?.id).toBe('lavender-cat')
  })

  it('file không có bản thay thế (model CC0 cũ, file của user) → null', () => {
    expect(replacementSampleFor('sendagaya-shino.vrm')).toBeNull()
    expect(replacementSampleFor('my-avatar.vrm')).toBeNull()
    expect(replacementSampleFor('')).toBeNull()
  })

  it('không model hiện hành nào tự thay thế chính tên file của nó', () => {
    // Nếu có, file vừa tải về sẽ trùng tên một bản "đã thu hồi" → vòng lặp xoá/tải
    for (const m of VRM_SAMPLE_MODELS) {
      for (const r of m.replaces ?? []) {
        expect(VRM_SAMPLE_MODELS.some((x) => x.fileName.toLowerCase() === r.toLowerCase()), r).toBe(false)
      }
    }
  })

  it('đưa model được gợi ý lên đầu, giữ thứ tự phần còn lại', () => {
    const ids = orderSamplesForStart(VRM_SAMPLE_MODELS, 'lavender-cat').map((m) => m.id)
    expect(ids[0]).toBe('lavender-cat')
    expect(ids.slice(1)).toEqual(VRM_SAMPLE_MODELS.map((m) => m.id).filter((id) => id !== 'lavender-cat'))
  })

  it('không gợi ý hoặc gợi ý lạ → giữ nguyên thứ tự (model mặc định vẫn đứng đầu)', () => {
    expect(orderSamplesForStart(VRM_SAMPLE_MODELS, null)).toBe(VRM_SAMPLE_MODELS)
    expect(orderSamplesForStart(VRM_SAMPLE_MODELS, 'khong-co')).toBe(VRM_SAMPLE_MODELS)
    expect(orderSamplesForStart(VRM_SAMPLE_MODELS, VRM_SAMPLE_MODELS[0]!.id)).toBe(VRM_SAMPLE_MODELS)
  })
})
