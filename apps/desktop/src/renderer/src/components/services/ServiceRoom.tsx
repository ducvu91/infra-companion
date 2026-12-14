import type { CSSProperties } from 'react'
import { serviceTone, type ServiceInfoDto, type ServiceTone } from '@infra/shared'
import { useT } from '../../i18n'
import { ZONE_KEY, toneVar } from './ServiceCharts'

export const shortUnit = (unit: string): string => unit.replace(/\.service$/, '')

/** Bật chạy cùng máy mà đang dừng: thường là service đáng lẽ phải chạy (chết sau khi khởi động, bị stop tay…). */
export const bootButStopped = (s: ServiceInfoDto): boolean => s.enabled === 'enabled' && serviceTone(s) === 'stopped'

/** Khối nhỏ hình hộp isometric, ba mặt cùng màu trạng thái với độ đậm khác nhau. */
function Cube() {
  return (
    <svg viewBox="0 0 12 12" className="size-3 shrink-0" aria-hidden>
      <path d="M6 1 11 3.5 6 6 1 3.5Z" fill="var(--tone)" />
      <path d="M1 3.5 6 6v5L1 8.5Z" fill="var(--tone)" opacity={0.6} />
      <path d="M11 3.5 6 6v5l5-2.5Z" fill="var(--tone)" opacity={0.35} />
    </svg>
  )
}

function Tile({ s, tone, selected, onSelect }: { s: ServiceInfoDto; tone: ServiceTone; selected: boolean; onSelect: () => void }) {
  const t = useT()
  const warn = bootButStopped(s)
  return (
    <button
      type="button"
      data-tone={tone}
      aria-pressed={selected}
      onClick={onSelect}
      className="svc-tile text-content flex min-w-0 cursor-pointer items-center gap-1.5 px-1.5 py-1 text-left text-[11px]"
      style={{ '--tone': toneVar(tone) } as CSSProperties}
      title={`${s.unit}\n${s.description}\n${s.active}/${s.sub}${s.enabled ? ` · ${s.enabled}` : ''}${warn ? `\n⚠ ${t('svc.bootStopped')}` : ''}`}
    >
      <Cube />
      <span className="min-w-0 flex-1 truncate font-mono">{shortUnit(s.unit)}</span>
      {warn && <span className="bg-warning size-1.5 shrink-0 rounded-full" aria-label={t('svc.bootStopped')} />}
    </button>
  )
}

export function Zone({
  tone,
  services,
  selected,
  onSelect,
  filtered
}: {
  tone: ServiceTone
  services: ServiceInfoDto[]
  selected: string | null
  onSelect: (unit: string) => void
  /** Đang lọc: khu rỗng nói "không khớp" thay vì "không có". */
  filtered: boolean
}) {
  const t = useT()
  const empty = filtered ? t('svc.noMatch') : tone === 'failed' ? t('svc.noFailed') : t('svc.zoneEmpty')
  return (
    <section
      className="svc-zone p-2"
      style={{ '--tone': toneVar(tone) } as CSSProperties}
      aria-label={t(ZONE_KEY[tone])}
      title={tone === 'active' ? t('svc.zoneTip.active') : undefined}
    >
      <header className="mb-1.5 flex items-center gap-1.5 px-0.5 text-[11px]">
        <span className="size-2 rounded-full" style={{ background: 'var(--tone)' }} />
        <span className="text-content font-semibold">{t(ZONE_KEY[tone])}</span>
        <span className="text-subtle tabular-nums">{services.length}</span>
      </header>
      {services.length === 0 ? (
        <p className="text-subtle px-1 pb-1 text-[11px]">{!filtered && tone === 'failed' ? `✓ ${empty}` : empty}</p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(7.25rem,1fr))] gap-1">
          {services.map((s) => (
            <Tile key={s.unit} s={s} tone={tone} selected={selected === s.unit} onSelect={() => onSelect(s.unit)} />
          ))}
        </div>
      )}
    </section>
  )
}
