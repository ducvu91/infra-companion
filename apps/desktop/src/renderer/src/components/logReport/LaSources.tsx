import { useState } from 'react'
import { cleanLogPath, isTomcatLog, LOG_MAX_SOURCES } from '@infra/shared'
import { useT } from '../../i18n'
import { TextInput } from '../ui'
import { DIcon } from '../docker/DockerArt'

/**
 * Chọn NHIỀU file log cho một loại (access hoặc error): danh sách file dò được + file tự gõ thêm,
 * mỗi dòng một ô tích. Mẫu có `*` (họ file theo ngày của Tomcat) hiện nhãn "theo ngày".
 */
export function SourcePicker({
  label,
  hint,
  candidates,
  extra,
  selected,
  onChange
}: {
  readonly label: string
  readonly hint: string
  /** File dò được trên host. */
  readonly candidates: readonly string[]
  /** File user tự gõ thêm. */
  readonly extra: readonly string[]
  readonly selected: readonly string[]
  readonly onChange: (selected: string[], extra: string[]) => void
}) {
  const t = useT()
  const [draft, setDraft] = useState('')
  const all = [...candidates, ...extra.filter((p) => !candidates.includes(p)), ...selected.filter((p) => !candidates.includes(p) && !extra.includes(p))]
  const draftClean = cleanLogPath(draft)
  const draftBad = draft.trim() !== '' && !draftClean
  const full = selected.length >= LOG_MAX_SOURCES

  const toggle = (p: string): void => {
    if (selected.includes(p)) onChange(selected.filter((x) => x !== p), [...extra])
    else if (!full) onChange([...selected, p], [...extra])
  }
  const add = (): void => {
    if (!draftClean || full) return
    const nextExtra = candidates.includes(draftClean) || extra.includes(draftClean) ? [...extra] : [...extra, draftClean]
    onChange(selected.includes(draftClean) ? [...selected] : [...selected, draftClean], nextExtra)
    setDraft('')
  }
  const remove = (p: string): void => onChange(selected.filter((x) => x !== p), extra.filter((x) => x !== p))

  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">
      <div className="flex items-center gap-2">
        <span className="text-muted text-[11px] font-medium">{label}</span>
        <span className="flex-1" />
        <span className="text-subtle text-[10.5px] tabular-nums">{t('la.src.count', { n: selected.length, total: all.length })}</span>
      </div>
      {all.length > 0 && (
        <ul className="la-src-list border-edge grid max-h-56 grid-cols-[minmax(0,1fr)] overflow-y-auto rounded-lg border" role="group" aria-label={label}>
          {all.map((p) => {
            const on = selected.includes(p)
            const slash = p.lastIndexOf('/')
            const isExtra = extra.includes(p) && !candidates.includes(p)
            return (
              <li key={p} className="la-src-row flex min-w-0 items-center gap-2 px-2.5 py-1.5" data-on={on ? '' : undefined}>
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2" title={p}>
                  <input type="checkbox" className="accent-accent shrink-0" checked={on} disabled={!on && full} onChange={() => toggle(p)} />
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]">
                    <span className="text-subtle">{p.slice(0, slash + 1)}</span>
                    <span className="text-content">{p.slice(slash + 1)}</span>
                  </span>
                </label>
                {p.includes('*') && <span className="la-src-tag shrink-0 rounded px-1.5 text-[10px]">{t('la.src.dated')}</span>}
                {isTomcatLog(p) && <span className="la-src-tag shrink-0 rounded px-1.5 text-[10px]">Tomcat</span>}
                {isExtra && (
                  <button type="button" className="um-icon-btn flex size-5 shrink-0 cursor-pointer items-center justify-center" title={t('la.src.remove')} aria-label={t('la.src.remove')} onClick={() => remove(p)}>
                    <span aria-hidden className="text-sm leading-none">×</span>
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <form
        className="flex min-w-0 items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          add()
        }}
      >
        <TextInput
          className={`h-8 min-w-0 flex-1 font-mono !text-xs ${draftBad ? '!border-danger' : ''}`}
          value={draft}
          placeholder={all.length > 0 ? t('la.src.addPh') : hint}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="um-icon-btn flex h-8 shrink-0 cursor-pointer items-center gap-1 px-2.5 text-[11px] disabled:cursor-not-allowed disabled:opacity-50" disabled={!draftClean || full}>
          <DIcon name="plus" size={11} />
          {t('la.src.add')}
        </button>
      </form>
      {draftBad && <span className="text-danger text-[10.5px]">{t('la.badPath')}</span>}
      {full && <span className="text-subtle text-[10.5px]">{t('la.src.max', { n: LOG_MAX_SOURCES })}</span>}
    </div>
  )
}
