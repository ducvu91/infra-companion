import { useT } from '../../i18n'

/** "3 phút trước" — đủ thô cho thẻ và nhật ký, không cần thư viện. */
export function useAgo(): (ts: number) => string {
  const t = useT()
  return (ts) => {
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
    if (s < 60) return t('pv2.agoNow')
    if (s < 3600) return t('pv2.agoMin', { n: Math.round(s / 60) })
    if (s < 86_400) return t('pv2.agoHour', { n: Math.round(s / 3600) })
    return t('pv2.agoDay', { n: Math.round(s / 86_400) })
  }
}
