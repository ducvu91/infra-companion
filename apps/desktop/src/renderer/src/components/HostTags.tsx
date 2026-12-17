import { useMemo, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  HOST_TAG_MAX,
  HOST_TAG_MAX_LENGTH,
  HOST_TAG_PRESETS,
  PRODUCTION_TAG,
  hostTagCounts,
  hostTagInfo,
  hostTagKey,
  hostTagViews,
  normalizeHostTags,
  type HostDto,
  type HostTagInfo
} from '@infra/shared'
import { useDataStore } from '../stores/data'
import { useToastsStore } from '../stores/toasts'
import { useT } from '../i18n'
import { MonGlyph } from './MonitorGlyphs'

/**
 * Nhãn của host (production, staging, nhãn tự đặt): chip để nhìn, ô chọn trong form host, và menu gắn
 * nhanh cho một hay nhiều host. Luật (viết tắt, giới hạn, kế thừa từ nhóm) nằm ở shared/hostTags.
 */

const toneStyle = (tone: string): CSSProperties => ({ '--tone': tone }) as CSSProperties

/** Dãy chip của một host. Quá `max` thì gộp thành "+n", tên đầy đủ ở tooltip. Không nhãn → không vẽ gì. */
export function HostTagChips({
  host,
  inherited = true,
  short = false,
  max = 3,
  className = ''
}: {
  readonly host: HostDto
  /** Hiện cả Production có được nhờ cờ của nhóm. Tắt ở chỗ host đã nằm ngay dưới tên nhóm của nó. */
  readonly inherited?: boolean
  /** Bản viết tắt (PROD, STG…) cho cột hẹp. */
  readonly short?: boolean
  readonly max?: number
  readonly className?: string
}) {
  const t = useT()
  const groups = useDataStore((s) => s.groups)
  const views = hostTagViews(host, inherited ? groups : [])
  if (views.length === 0) return null
  const shown = views.slice(0, max)
  const rest = views.slice(max)
  return (
    <span className={`flex shrink-0 items-center gap-1 ${className}`}>
      {shown.map((v) => (
        <span
          key={v.id}
          className={`ht-chip ${short ? 'ht-chip-sm' : ''}`}
          data-inherited={v.inherited || undefined}
          style={toneStyle(v.tone)}
          title={v.inherited ? t('hostTag.inherited') : v.label}
        >
          <span className="truncate">{short ? v.short : v.label}</span>
        </span>
      ))}
      {rest.length > 0 && (
        <span className="text-subtle text-[10px] tabular-nums" title={rest.map((v) => v.label).join(', ')}>
          +{rest.length}
        </span>
      )}
    </span>
  )
}

/** Nhãn để chọn: 5 nhãn có sẵn, rồi nhãn tự đặt đang dùng ở các host và ở `own` (chưa lưu). */
function useTagOptions(own: readonly string[]): HostTagInfo[] {
  const hosts = useDataStore((s) => s.hosts)
  return useMemo(() => {
    const custom = new Map<string, HostTagInfo>()
    // Không đưa nhóm vào: ở đây chỉ cần nhãn tự đặt, mà nhóm chỉ sinh ra nhãn Production
    for (const c of hostTagCounts(hosts, [])) if (!c.preset) custom.set(hostTagKey(c.id), c)
    for (const tag of own) {
      const info = hostTagInfo(tag)
      if (!info.preset && !custom.has(hostTagKey(tag))) custom.set(hostTagKey(tag), info)
    }
    return [...HOST_TAG_PRESETS, ...custom.values()]
  }, [hosts, own])
}

/**
 * Ô "Nhãn" trong form host: bấm chip để bật / tắt, gõ để thêm nhãn riêng. `draft` do form giữ, để bấm
 * Lưu khi còn chữ đang gõ dở thì chữ đó vẫn thành nhãn thay vì biến mất.
 */
export function HostTagField({
  tags,
  draft,
  groupId,
  onChange,
  onDraft
}: {
  readonly tags: readonly string[]
  readonly draft: string
  readonly groupId: string | null
  readonly onChange: (tags: string[]) => void
  readonly onDraft: (text: string) => void
}) {
  const t = useT()
  const groups = useDataStore((s) => s.groups)
  const options = useTagOptions(tags)
  const on = new Set(tags.map(hostTagKey))
  const full = tags.length >= HOST_TAG_MAX
  const inherited = hostTagViews({ groupId, tags }, groups).some((v) => v.inherited)
  const production = inherited || on.has(PRODUCTION_TAG)

  const commit = (): void => {
    if (draft.trim()) onChange(withDraftTag(tags, draft))
    onDraft('')
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {options.map((o) => {
          const active = on.has(hostTagKey(o.id))
          return (
            <button
              key={o.id}
              type="button"
              aria-pressed={active}
              disabled={!active && full}
              onClick={() => onChange(active ? tags.filter((x) => hostTagKey(x) !== hostTagKey(o.id)) : normalizeHostTags([...tags, o.id]))}
              className="ht-toggle"
              style={toneStyle(o.tone)}
            >
              <span className="ht-dot" />
              <span className="truncate">{o.label}</span>
              {active && <MonGlyph id="check" size={11} />}
            </button>
          )
        })}
        <input
          value={draft}
          disabled={full}
          maxLength={HOST_TAG_MAX_LENGTH}
          onChange={(e) => onDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            // Enter trong ô này là thêm nhãn, KHÔNG phải lưu cả form
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault()
              commit()
            }
          }}
          placeholder={full ? t('hostTag.max', { max: HOST_TAG_MAX }) : t('hostTag.addPh')}
          aria-label={t('hostTag.addPh')}
          className="ui-field border-edge bg-input text-content placeholder:text-subtle focus:border-accent min-w-44 flex-1 rounded-lg border px-2.5 py-1 text-xs outline-none disabled:opacity-60"
        />
      </div>
      {production && (
        <p className="text-muted text-[11px] leading-relaxed">
          {inherited && `${t('hostTag.fromGroup')} `}
          {t('hostTag.prodNote')}
        </p>
      )}
    </div>
  )
}

/** Nhãn sau khi gộp chữ đang gõ dở (có thể gồm nhiều nhãn cách nhau bằng dấu phẩy). */
export function withDraftTag(tags: readonly string[], draft: string): string[] {
  return normalizeHostTags([...tags, ...draft.split(',')])
}

const MENU_W = 248

/**
 * Menu gắn nhãn nhanh cho một hay nhiều host: mỗi lần bấm là lưu ngay, menu vẫn mở để gắn tiếp. Vẽ
 * `fixed` theo nút đã bấm (nút nằm trong khung cuộn của bảng).
 */
export function HostTagMenu({ hostIds, anchor, onClose }: { readonly hostIds: readonly string[]; readonly anchor: DOMRect; readonly onClose: () => void }) {
  const t = useT()
  const allHosts = useDataStore((s) => s.hosts)
  const tagHosts = useDataStore((s) => s.tagHosts)
  const push = useToastsStore((s) => s.push)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const hosts = allHosts.filter((h) => hostIds.includes(h.id))
  const own = useMemo(() => hosts.flatMap((h) => h.tags ?? []), [allHosts, hostIds]) // eslint-disable-line react-hooks/exhaustive-deps
  const options = useTagOptions(own)
  const countOf = (id: string): number => hosts.filter((h) => (h.tags ?? []).some((x) => hostTagKey(x) === hostTagKey(id))).length

  const run = async (add: string[], remove: string[]): Promise<void> => {
    setBusy(true)
    const result = await tagHosts({ hostIds: hosts.map((h) => h.id), add, remove })
    setBusy(false)
    if (result && result.full.length > 0) push(t('hostTag.full', { hosts: result.full.slice(0, 5).join(', '), n: result.full.length, max: HOST_TAG_MAX }))
  }
  const addText = (): void => {
    const tags = normalizeHostTags(text.split(','))
    setText('')
    if (tags.length > 0) void run(tags, [])
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      onClose()
    }
  }

  const below = window.innerHeight - anchor.bottom - 12
  const up = below < 300 && anchor.top > below
  const style: CSSProperties = {
    width: MENU_W,
    left: Math.max(8, Math.min(anchor.right - MENU_W, window.innerWidth - MENU_W - 8)),
    maxHeight: Math.min(420, up ? anchor.top - 12 : below),
    ...(up ? { bottom: window.innerHeight - anchor.top + 4 } : { top: anchor.bottom + 4 })
  }

  return createPortal(
    <>
      <div className="fixed inset-0 z-[70]" onClick={onClose} onContextMenu={onClose} />
      <div className="ui-menu border-edge-strong bg-elevated fixed z-[71] flex flex-col rounded-lg border p-1 shadow-xl" style={style} onKeyDown={onKey} role="dialog" aria-label={t('hostTag.field')}>
        <div className="text-muted truncate px-2 py-1.5 text-[11px] font-medium">
          {hosts.length === 1 ? t('hostTag.menuOne', { label: hosts[0]!.label }) : t('hostTag.menuMany', { n: hosts.length })}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {options.map((o) => {
            const n = countOf(o.id)
            const all = n > 0 && n === hosts.length
            return (
              <button
                key={o.id}
                type="button"
                role="checkbox"
                aria-checked={all ? true : n > 0 ? 'mixed' : false}
                disabled={busy || hosts.length === 0}
                onClick={() => void run(all ? [] : [o.id], all ? [o.id] : [])}
                className="text-content hover:bg-hover flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs"
                style={toneStyle(o.tone)}
              >
                <span className={`grid size-3.5 shrink-0 place-items-center rounded border ${n > 0 ? 'bg-accent border-accent text-white' : 'border-edge-strong'}`}>
                  {all ? <MonGlyph id="check" size={10} /> : n > 0 ? <span className="h-0.5 w-2 rounded bg-current" /> : null}
                </span>
                <span className="ht-dot" />
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {n > 0 && !all && <span className="text-subtle text-[10px] tabular-nums">{`${n}/${hosts.length}`}</span>}
              </button>
            )
          })}
        </div>
        <div className="border-edge mt-1 border-t p-1.5">
          <input
            autoFocus
            value={text}
            maxLength={HOST_TAG_MAX_LENGTH}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addText()
              }
            }}
            placeholder={t('hostTag.addPh')}
            aria-label={t('hostTag.addPh')}
            className="ui-field border-edge bg-input text-content placeholder:text-subtle focus:border-accent w-full rounded-md border px-2 py-1 text-xs outline-none"
          />
        </div>
      </div>
    </>,
    document.body
  )
}
