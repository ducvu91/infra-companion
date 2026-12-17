import { useEffect, useRef, useState } from 'react'
import { hostTagsMatch, type DockerFleetMemo, type GroupDto, type HostDto } from '@infra/shared'
import { DIcon } from './DockerArt'
import type { useT } from '../../i18n'

type T = ReturnType<typeof useT>

const UNGROUPED = '\u0000none'

/** Ô tích ba trạng thái cho đầu nhóm: chọn hết / chọn một phần / chưa chọn. */
function TriCheck({ state, onChange, label }: { state: 'all' | 'some' | 'none'; onChange: (on: boolean) => void; label: string }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === 'some'
  }, [state])
  return <input ref={ref} type="checkbox" className="accent-accent" aria-label={label} title={label} checked={state === 'all'} onChange={(e) => onChange(e.target.checked)} />
}

/**
 * Chọn host cho lượt quét cả fleet. Quét là mở một kết nối SSH tới TỪNG host, nên mặc định không
 * chọn gì cả: chọn theo tay, theo nhóm, theo workspace, hoặc "những host lần trước có Docker"
 * (app nhớ trên máy này). Host đã biết là không có Docker thì mờ đi.
 */
export function FleetHostPicker({
  hosts,
  groups,
  workspaces,
  memo,
  selected,
  onChange,
  t
}: {
  hosts: HostDto[]
  groups: GroupDto[]
  workspaces: { id: string; name: string; hostIds: string[] }[]
  memo: DockerFleetMemo
  selected: Set<string>
  onChange: (next: Set<string>) => void
  t: T
}) {
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  const shown = hosts.filter((h) => !needle || h.label.toLowerCase().includes(needle) || h.hostname.toLowerCase().includes(needle) || hostTagsMatch(h, needle))

  const byId = new Map(groups.map((g) => [g.id, g]))
  const pathOf = (gid: string | null): string => {
    const names: string[] = []
    const seen = new Set<string>()
    let cur = gid
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      const g = byId.get(cur)
      if (!g) break
      names.unshift(g.name)
      cur = g.parentId
    }
    return names.join(' › ')
  }
  const sections = [...new Set(shown.map((h) => (h.groupId && byId.has(h.groupId) ? h.groupId : UNGROUPED)))]
    .map((key) => ({
      key,
      name: key === UNGROUPED ? t('docker.fleet.ungrouped') : pathOf(key),
      hosts: shown.filter((h) => (h.groupId && byId.has(h.groupId) ? h.groupId : UNGROUPED) === key).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))
    }))
    .sort((a, b) => (a.key === UNGROUPED ? 1 : b.key === UNGROUPED ? -1 : a.name.localeCompare(b.name)))

  const withDocker = hosts.filter((h) => memo[h.id]?.docker === true).map((h) => h.id)
  const setMany = (ids: string[], on: boolean): void => {
    const next = new Set(selected)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    onChange(next)
  }
  const btn = 'border-edge text-muted hover:text-content hover:bg-hover inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded border px-2 py-1 text-[11px] disabled:cursor-default disabled:opacity-45'

  return (
    <section className="ui-card mb-4 p-3" data-picker>
      <div className="mb-2.5 flex flex-wrap items-center gap-2">
        <h3 className="text-content text-xs font-semibold">{t('docker.fleet.pickTitle')}</h3>
        <span className="text-subtle text-[11px] tabular-nums">{t('docker.fleet.picked', { n: selected.size, total: hosts.length })}</span>
        <span className="flex-1" />
        <button type="button" className={btn} disabled={withDocker.length === 0} title={t('docker.fleet.withDockerTip')} onClick={() => onChange(new Set(withDocker))} data-act="pick-docker">
          <DIcon name="cube" size={12} /> {t('docker.fleet.withDocker', { n: withDocker.length })}
        </button>
        {workspaces.length > 0 && (
          <select
            className="ui-field border-edge bg-input text-muted rounded border px-1.5 py-1 text-[11px] outline-none"
            value=""
            aria-label={t('docker.fleet.byWorkspace')}
            onChange={(e) => {
              const ws = workspaces.find((w) => w.id === e.target.value)
              if (ws) onChange(new Set(ws.hostIds.filter((id) => hosts.some((h) => h.id === id))))
            }}
          >
            <option value="">{t('docker.fleet.byWorkspace')}</option>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} ({w.hostIds.filter((id) => hosts.some((h) => h.id === id)).length})
              </option>
            ))}
          </select>
        )}
        <button type="button" className={btn} disabled={shown.length === 0} onClick={() => setMany(shown.map((h) => h.id), true)}>
          {t(needle ? 'docker.fleet.allShown' : 'docker.fleet.all')}
        </button>
        <button type="button" className={btn} disabled={selected.size === 0} onClick={() => onChange(new Set())}>
          {t('docker.fleet.none')}
        </button>
      </div>
      <label className="ui-field border-edge bg-input focus-within:border-accent mb-2.5 flex items-center gap-2 rounded border px-2.5">
        <span className="text-subtle">
          <DIcon name="search" size={13} />
        </span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('docker.fleet.search')} className="text-content placeholder-subtle min-w-0 flex-1 bg-transparent py-1.5 text-xs outline-none" />
      </label>
      <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
        {sections.map((s) => {
          const ids = s.hosts.map((h) => h.id)
          const n = ids.filter((id) => selected.has(id)).length
          return (
            <div key={s.key}>
              <div className="text-muted mb-1.5 flex items-center gap-2 text-[11px] font-medium">
                <TriCheck state={n === 0 ? 'none' : n === ids.length ? 'all' : 'some'} onChange={(on) => setMany(ids, on)} label={t('docker.fleet.groupToggle', { name: s.name })} />
                <span className="truncate">{s.name}</span>
                <span className="text-subtle tabular-nums">
                  {n}/{ids.length}
                </span>
              </div>
              <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))' }}>
                {s.hosts.map((h) => {
                  const m = memo[h.id]
                  const on = selected.has(h.id)
                  return (
                    <label
                      key={h.id}
                      className={`dk-pick flex min-w-0 cursor-pointer items-center gap-2 rounded border px-2 py-1 text-xs ${m?.docker === false && !on ? 'opacity-55' : ''}`}
                      data-on={on || undefined}
                      title={m ? `${t(m.docker ? 'docker.fleet.hasDocker' : 'docker.fleet.noDocker')} · ${t('docker.fleet.lastSeen', { time: new Date(m.at).toLocaleString() })}` : h.hostname}
                    >
                      <input type="checkbox" className="accent-accent" checked={on} onChange={(e) => setMany([h.id], e.target.checked)} />
                      <span className="text-content min-w-0 flex-1 truncate">{h.label}</span>
                      {m && (
                        <span className={`shrink-0 text-[10px] ${m.docker ? 'text-success' : 'text-subtle'}`}>
                          {m.docker ? <DIcon name="cube" size={12} /> : '—'}
                        </span>
                      )}
                    </label>
                  )
                })}
              </div>
            </div>
          )
        })}
        {sections.length === 0 && <p className="text-subtle py-3 text-center text-[11px]">{t('docker.fleet.noMatch')}</p>}
      </div>
    </section>
  )
}
