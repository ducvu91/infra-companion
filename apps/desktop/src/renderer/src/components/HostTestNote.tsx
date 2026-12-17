import type { HostTestErrorCode, HostTestResult } from '@infra/shared'
import { useT } from '../i18n'
import type { I18nKey } from '../i18n/dict'
import { MonGlyph } from './MonitorGlyphs'

const ERR_KEY: Record<HostTestErrorCode, I18nKey> = {
  agent: 'hostTest.err.agent',
  auth: 'hostTest.err.auth',
  timeout: 'hostTest.err.timeout',
  refused: 'hostTest.err.refused',
  dns: 'hostTest.err.dns',
  unreachable: 'hostTest.err.unreachable',
  hostkey: 'hostTest.err.hostkey',
  tunnel: 'hostTest.err.tunnel',
  key: 'hostTest.err.key',
  'no-port': 'hostTest.err.noPort',
  cancelled: 'hostTest.err.cancelled',
  config: 'hostTest.err.config',
  other: 'hostTest.err.other'
}

/** Câu gốc chỉ hiện thẳng ở những lỗi mà câu dịch chưa nói được nguyên nhân; còn lại nằm ở tooltip. */
const SHOW_DETAIL: ReadonlySet<HostTestErrorCode> = new Set(['config', 'other', 'key', 'tunnel'])

/** Dòng kết quả của nút "Thử kết nối" ở chân hộp Thêm / Sửa host. `basis-64`: cửa sổ hẹp thì các nút xuống hàng dưới, chữ không bị ép thành cột. */
export function HostTestNote({ testing, result, port }: { readonly testing: boolean; readonly result: HostTestResult | null; readonly port: string }) {
  const t = useT()
  if (testing || !result) return null
  if (result.ok) {
    const via = result.via.length > 0 ? ` ${t('hostTest.via', { hosts: result.via.join(' → ') })}` : ''
    const main =
      result.kind === 'login'
        ? t('hostTest.okLogin', { ms: result.ms })
        : t(result.kind === 'serial' ? 'hostTest.okSerial' : 'hostTest.okPort', { port, ms: result.ms })
    return (
      <p className="min-w-0 grow basis-64 text-xs leading-relaxed" role="status">
        <span className="text-success inline-flex items-start gap-1.5 font-medium">
          <MonGlyph id="check" size={14} className="mt-0.5 shrink-0" />
          <span>
            {main}
            {via}
          </span>
        </span>
        {result.loginSteps > 0 && <span className="text-muted block">{t('hostTest.loginSteps', { n: result.loginSteps })}</span>}
      </p>
    )
  }
  const error = result.error ?? { code: 'other' as const }
  return (
    <p className="text-danger flex min-w-0 grow basis-64 items-start gap-1.5 text-xs leading-relaxed" role="status" title={error.detail}>
      <MonGlyph id="warn" size={14} className="mt-0.5 shrink-0" />
      <span className="min-w-0 break-words">
        {error.at && <b className="font-semibold">{error.at}: </b>}
        {t(ERR_KEY[error.code] ?? 'hostTest.err.other')}
        {error.detail && SHOW_DETAIL.has(error.code) && <span className="text-muted block">{error.detail}</span>}
      </span>
    </p>
  )
}
