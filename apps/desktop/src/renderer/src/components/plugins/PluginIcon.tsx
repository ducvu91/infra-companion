import { useState } from 'react'
import type { PluginV2Dto, PluginV2IconDto } from '@infra/shared'

/**
 * Icon của plugin (hoặc của một tab): file trong gói qua `infra-plugin://`, emoji, hoặc chữ cái đầu.
 * Ảnh hỏng (file thiếu, gói vừa gỡ) thì rơi về chữ cái thay vì hiện ô ảnh vỡ.
 */
export function PluginIcon({ plugin, icon, size = 36 }: { plugin: PluginV2Dto; icon?: PluginV2IconDto | null; size?: number }) {
  const chosen = icon ?? plugin.icon
  const [broken, setBroken] = useState(false)
  const box = { width: size, height: size }
  if (chosen?.kind === 'file' && !broken) {
    const src = `infra-plugin://${plugin.id}/${chosen.value.split('/').map(encodeURIComponent).join('/')}`
    return <img src={src} alt="" style={box} className="shrink-0 rounded-md object-contain" onError={() => setBroken(true)} draggable={false} />
  }
  const text = chosen?.kind === 'emoji' ? chosen.value : (plugin.name.trim()[0] ?? '?').toUpperCase()
  return (
    <span
      aria-hidden
      style={{ ...box, fontSize: Math.round(size * 0.5) }}
      // Một màu cho mọi ô chữ cái: màu trạng thái (xanh/vàng/đỏ) để dành cho ý nghĩa ổn/cảnh báo/lỗi
      className="bg-accent/15 text-accent-fg flex shrink-0 items-center justify-center rounded-md font-semibold"
    >
      {text}
    </span>
  )
}
