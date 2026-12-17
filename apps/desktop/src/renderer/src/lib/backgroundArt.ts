import type { BgPresetId } from '@infra/shared'
import type { I18nKey } from '../i18n/dict'
import moonlitDesk from '../assets/backgrounds/moonlit-desk.webp'
import moonlitDeskThumb from '../assets/backgrounds/moonlit-desk-thumb.webp'
import neonDatacenter from '../assets/backgrounds/neon-datacenter.webp'
import neonDatacenterThumb from '../assets/backgrounds/neon-datacenter-thumb.webp'
import gothicLibrary from '../assets/backgrounds/gothic-library.webp'
import gothicLibraryThumb from '../assets/backgrounds/gothic-library-thumb.webp'
import violetServerRoom from '../assets/backgrounds/violet-server-room.webp'
import violetServerRoomThumb from '../assets/backgrounds/violet-server-room-thumb.webp'
import castleNight from '../assets/backgrounds/castle-night.webp'
import castleNightThumb from '../assets/backgrounds/castle-night-thumb.webp'
import blossomRoom from '../assets/backgrounds/blossom-room.webp'
import blossomRoomThumb from '../assets/backgrounds/blossom-room-thumb.webp'
import sunnyDesk from '../assets/backgrounds/sunny-desk.webp'
import sunnyDeskThumb from '../assets/backgrounds/sunny-desk-thumb.webp'
import wisteriaLab from '../assets/backgrounds/wisteria-lab.webp'
import wisteriaLabThumb from '../assets/backgrounds/wisteria-lab-thumb.webp'
import crystalLab from '../assets/backgrounds/crystal-lab.webp'
import crystalLabThumb from '../assets/backgrounds/crystal-lab-thumb.webp'

/**
 * File ảnh của các ảnh nền có sẵn (mã + thứ tự ở `shared/backgroundPresets.ts`).
 *
 * ⚠️ Import THƯỜNG, đừng thêm `?inline`: `?inline` nhét cả ảnh dạng base64 vào bundle JS, tức mọi
 * lần mở app đều phải đọc hết mọi tấm. Để file rời thì chỉ tấm đang chọn được nạp.
 */
export const BG_PRESET_ART: Record<BgPresetId, { url: string; thumb: string; label: I18nKey }> = {
  'moonlit-desk': { url: moonlitDesk, thumb: moonlitDeskThumb, label: 'settings.bgPreset.moonlitDesk' },
  'neon-datacenter': { url: neonDatacenter, thumb: neonDatacenterThumb, label: 'settings.bgPreset.neonDatacenter' },
  'gothic-library': { url: gothicLibrary, thumb: gothicLibraryThumb, label: 'settings.bgPreset.gothicLibrary' },
  'violet-server-room': { url: violetServerRoom, thumb: violetServerRoomThumb, label: 'settings.bgPreset.violetServerRoom' },
  'castle-night': { url: castleNight, thumb: castleNightThumb, label: 'settings.bgPreset.castleNight' },
  'blossom-room': { url: blossomRoom, thumb: blossomRoomThumb, label: 'settings.bgPreset.blossomRoom' },
  'sunny-desk': { url: sunnyDesk, thumb: sunnyDeskThumb, label: 'settings.bgPreset.sunnyDesk' },
  'wisteria-lab': { url: wisteriaLab, thumb: wisteriaLabThumb, label: 'settings.bgPreset.wisteriaLab' },
  'crystal-lab': { url: crystalLab, thumb: crystalLabThumb, label: 'settings.bgPreset.crystalLab' }
}

/**
 * Giá trị `background-image`. URL nằm trong dấu NGOẶC KÉP: đường dẫn cài app có thể chứa dấu ngoặc
 * tròn (vd `Program Files (x86)`), để trần trong `url(...)` thì CSS hỏng và ảnh mất im lặng.
 */
export function cssUrl(url: string): string {
  return `url("${url}")`
}
