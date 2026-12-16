import type { CSSProperties } from 'react'
import type { ReplTone } from '@infra/shared'
import { DatabaseIcon, DiagramLinks, type DiagramLink } from '../diagram'
import { useT } from '../../i18n'
import { TONE_COLOR } from './replFormat'

/**
 * Sơ đồ một cụm: master bên trái, mỗi replica một đường nối, độ trễ ghi ngay trên đường; replica
 * gãy thì đường đỏ và đứng yên. Thuần trình bày — câu chữ và màu đã tính sẵn bằng cùng hàm với
 * danh sách replica bên dưới, nên hai nơi không bao giờ nói hai điều khác nhau.
 */

export interface ReplicaNode {
  id: string
  label: string
  /** Câu tóm tắt; rỗng khi chưa đo. */
  headline: string
  /** Chữ trên đường nối; rỗng khi chưa đo. */
  lagText: string
  tone: ReplTone | 'none'
  io: boolean | null
  sql: boolean | null
  issues: number
  selected: boolean
}

const ROW = 62
const PAD_Y = 14
const MIN_HEIGHT = 190

const LINK: Record<ReplTone | 'none', string> = {
  ok: 'text-success link-flow',
  lag: 'text-warning link-flow',
  unknown: 'text-accent link-flow',
  broken: 'text-danger link-idle',
  none: 'text-edge-strong link-idle'
}

function Led({ label, on }: { label: string; on: boolean | null }) {
  return (
    <span className="text-subtle inline-flex items-center gap-1 text-[10.5px]">
      <span className="size-1.5 rounded-full" style={{ background: on === null ? 'var(--c-edge-strong)' : on ? 'var(--c-success)' : 'var(--c-danger)' }} />
      {label}
      <span style={{ color: on === null ? undefined : on ? 'var(--c-success)' : 'var(--c-danger)' }}>{on === null ? '' : on ? '✓' : '✕'}</span>
    </span>
  )
}

export function ReplTopology({
  masterLabel,
  masterSub,
  masterRole,
  masterTracked,
  masterError,
  replicas,
  onPick
}: {
  masterLabel: string
  /** `file:pos` của master, rỗng khi chưa đọc được. */
  masterSub: string
  /** Nhãn vai trò: "Ghi được" / "read_only" / rỗng khi chưa biết. */
  masterRole: { text: string; tone: string } | null
  /** false = cụm chỉ theo dõi slave (không có đường tới master). */
  masterTracked: boolean
  masterError: boolean
  replicas: ReplicaNode[]
  onPick: (replicaId: string) => void
}) {
  const t = useT()
  const n = replicas.length
  const height = Math.max(MIN_HEIGHT, n * ROW + PAD_Y * 2)
  const top = (height - n * ROW) / 2
  const rowY = (i: number): number => top + i * ROW + ROW / 2
  const centerY = height / 2
  const flowing = replicas.some((r) => r.tone === 'ok' || r.tone === 'lag' || r.tone === 'unknown')
  const masterTone = !masterTracked ? 'var(--c-edge-strong)' : masterError ? 'var(--c-warning)' : flowing ? 'var(--c-accent)' : 'var(--c-edge-strong)'
  const links: DiagramLink[] = replicas.map((r, i) => ({
    key: r.id,
    // Tách điểm xuất phát vài px: chung một điểm thì đoạn đầu các đường nét đứt chồng lên nhau thành một dải sọc.
    y1: centerY + (i - (n - 1) / 2) * Math.min(6, 36 / Math.max(1, n - 1)),
    y2: rowY(i),
    className: LINK[r.tone],
    strokeWidth: r.tone === 'none' ? 1.4 : 1.9
  }))

  return (
    <div className="overflow-x-auto">
      <div className="relative flex min-w-[620px] items-stretch" style={{ height }}>
        {/* ── master ── */}
        <div className="relative flex w-56 shrink-0 flex-col items-center justify-center text-center">
          <div className="rp-master relative mb-2 flex size-[74px] items-center justify-center rounded-full" style={{ '--tone': masterTone } as CSSProperties} data-live={masterTracked && flowing && !masterError ? '' : undefined}>
            <DatabaseIcon size={38} />
          </div>
          <div className="text-subtle text-[10.5px] font-semibold tracking-wider uppercase">{t('repl.masterLabel')}</div>
          <div className="text-content mt-0.5 max-w-full truncate text-sm font-semibold" title={masterLabel}>
            {masterLabel}
          </div>
          <div className={`max-w-full truncate font-mono text-[10.5px] ${masterError ? 'text-warning' : 'text-subtle'}`} title={masterSub}>
            {!masterTracked ? t('repl.diag.noMaster') : masterSub || '—'}
          </div>
          {masterRole && (
            <span className="um-pill mt-1.5 inline-flex items-center gap-1 px-2 py-px text-[10.5px] font-medium" style={{ '--tone': masterRole.tone } as CSSProperties}>
              <span className="size-1.5 rounded-full" style={{ background: masterRole.tone }} />
              {masterRole.text}
            </span>
          )}
        </div>

        {/* ── đường replication + độ trễ ── */}
        <div className="relative min-w-24 flex-1">
          <DiagramLinks height={height} links={links} />
          {replicas.map((r, i) =>
            r.lagText ? (
              <span
                key={r.id}
                className="rp-lag absolute left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full px-2 font-mono text-[10.5px] leading-[18px] whitespace-nowrap"
                style={{ top: (centerY + rowY(i)) / 2, '--tone': TONE_COLOR[r.tone] } as CSSProperties}
              >
                {r.lagText}
              </span>
            ) : null
          )}
        </div>

        {/* ── replica ── */}
        <div className="relative w-[330px] shrink-0">
          {replicas.map((r, i) => (
            <div key={r.id} className="absolute inset-x-0 -translate-y-1/2" style={{ top: rowY(i) }}>
              <button
                type="button"
                title={t('repl.diag.openDetail')}
                onClick={() => onPick(r.id)}
                aria-pressed={r.selected}
                className="rp-node flex h-[52px] w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 text-left"
                style={{ '--tone': TONE_COLOR[r.tone] } as CSSProperties}
              >
                <span className="rp-node-icon shrink-0">
                  <DatabaseIcon size={24} />
                </span>
                <div className="min-w-0 flex-1 leading-tight">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="size-2 shrink-0 rounded-full" style={{ background: TONE_COLOR[r.tone] }} />
                    <span className="text-content truncate text-[13px] font-semibold" title={r.label}>
                      {r.label}
                    </span>
                  </div>
                  <div className="rp-node-sub mt-0.5 truncate text-[11px]">{r.headline || t('repl.notMeasuredYet')}</div>
                </div>
                <div className="flex shrink-0 flex-col items-start gap-0.5">
                  <Led label="IO" on={r.io} />
                  <Led label="SQL" on={r.sql} />
                </div>
                {r.issues > 0 && (
                  <span className="um-pill shrink-0 px-1.5 text-[10.5px] leading-4" style={{ '--tone': TONE_COLOR[r.tone === 'ok' ? 'lag' : r.tone] } as CSSProperties} title={t('repl.issueCount', { n: r.issues })}>
                    {r.issues}
                  </span>
                )}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
