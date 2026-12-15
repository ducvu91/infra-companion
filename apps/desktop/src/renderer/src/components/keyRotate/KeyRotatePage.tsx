import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  rotateBackupStamp,
  rotateHostRows,
  rotateNodeStates,
  rotateTally,
  SSH_KEY_ALGORITHMS,
  type HostDto,
  type SshKeyAlgorithm,
  type SshKeyDto,
  type RotateLive,
  type RotateResult,
  type RotateStep
} from '@infra/shared'
import { useDataStore } from '../../stores/data'
import { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'
import { Button, ConfirmModal, ModalOrPanel } from '../ui'
import { ServerStack } from '../ServerStack'
import { HostGlyph } from '../icons'
import { DIcon } from '../docker/DockerArt'
import { GearGlyph, KeyGlyph, KeyPicker, Seg, StepHeads, StepTrack } from './KrParts'

type View = 'list' | 'cards' | 'matrix'
type Source = 'existing' | 'new'
type Method = 'replace' | 'add'
type RowStatus = 'idle' | 'ready' | 'queued' | 'running' | 'stopped' | RotateResult['stage']

const ALGO_LABEL: Record<SshKeyAlgorithm, string> = { ed25519: 'ed25519', rsa: 'RSA 4096' }
const LS_VIEW = 'infra.keyRotate.view'
const LS_OPTS = 'infra.keyRotate.opts'
const STATUS_LABEL: Record<RowStatus, I18nKey> = {
  idle: 'kr.sIdle',
  ready: 'kr.sReady',
  queued: 'rotate.waiting',
  running: 'rotate.running',
  stopped: 'rotate.stopped',
  rotated: 'rotate.stage.rotated',
  installed: 'rotate.stage.installed',
  'not-verified': 'rotate.stage.not-verified',
  error: 'rotate.stage.error'
}
const STATUS_TONE: Record<RowStatus, string> = {
  idle: 'var(--c-subtle)',
  ready: 'var(--c-accent-fg)',
  queued: 'var(--c-muted)',
  running: 'var(--c-accent-fg)',
  stopped: 'var(--c-subtle)',
  rotated: 'var(--c-success)',
  installed: 'var(--c-warning)',
  'not-verified': 'var(--c-danger)',
  error: 'var(--c-danger)'
}

/** Icon máy: chồng khối ở Neon, hình 2 tầng ở theme khác — tô theo trạng thái của máy. */
function HostIcon({ status, size }: { readonly status: RowStatus; readonly size: number }) {
  const tone = status === 'idle' || status === 'ready' || status === 'queued' || status === 'stopped' ? 'var(--c-accent)' : STATUS_TONE[status]
  return (
    <span className="kr-host-icon inline-flex shrink-0 justify-center" style={{ '--tone': tone, width: size + 2 } as CSSProperties}>
      <ServerStack live={status === 'running' || status === 'rotated'} className="" size={size} />
      <span className="ui-classic-only">
        <HostGlyph color={tone} />
      </span>
    </span>
  )
}

/** Key mới mặc định = key tạo gần nhất (thường là key vừa sinh để xoay), không phải key đầu danh sách. */
function newestKeyId(keys: readonly SshKeyDto[]): string {
  return keys.reduce<SshKeyDto | undefined>((a, k) => (!a || k.createdAt > a.createdAt ? k : a), undefined)?.id ?? ''
}

function loadOpts(): { backup: boolean; updateHost: boolean } {
  try {
    const v = JSON.parse(localStorage.getItem(LS_OPTS) ?? '{}') as { backup?: boolean; updateHost?: boolean }
    return { backup: v.backup !== false, updateHost: v.updateHost !== false }
  } catch {
    return { backup: true, updateHost: true }
  }
}

/**
 * F42 — xoay vòng SSH key trên nhiều máy, dạng trang trong tab: 4 bước (chọn máy → key → cấu
 * hình → chạy) trên CÙNG một màn, bảng máy có đường 5 bước (kết nối → sao lưu → cài key mới →
 * đăng nhập thử → gỡ key cũ) cập nhật theo sự kiện tiến độ từ main.
 *
 * Bất biến nằm ở main: không bao giờ gỡ key cũ khi key mới chưa đăng nhập được. Chạy TUẦN TỰ chứ
 * không song song: thấy hỏng ở máy đầu là dừng được ngay, chưa đụng tới cả hai chục máy.
 */
export function KeyRotatePage() {
  const t = useT()
  const allHosts = useDataStore((s) => s.hosts)
  const groups = useDataStore((s) => s.groups)
  const keys = useDataStore((s) => s.keys)

  const [view, setView] = useState<View>(() => {
    const v = localStorage.getItem(LS_VIEW)
    return v === 'cards' || v === 'matrix' ? v : 'list'
  })
  const [source, setSource] = useState<Source>(keys.length === 0 ? 'new' : 'existing')
  const [newKeyId, setNewKeyId] = useState(() => newestKeyId(keys))
  const [algo, setAlgo] = useState<SshKeyAlgorithm>('ed25519')
  const [comment, setComment] = useState(() => `infra-rotate-${new Date().toISOString().slice(0, 10)}`)
  const [method, setMethod] = useState<Method>('replace')
  const [oldKeyId, setOldKeyId] = useState('')
  const [opts, setOpts] = useState(loadOpts)
  const [query, setQuery] = useState('')
  const [chip, setChip] = useState<string | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [results, setResults] = useState<RotateResult[]>([])
  const [busy, setBusy] = useState(false)
  const [live, setLive] = useState<{ hostId: string; step: RotateStep } | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Lượt chạy gần nhất — chốt lúc bấm chạy, để đổi lựa chọn sau đó không làm bảng nói sai. */
  const [queue, setQueue] = useState<{ ids: string[]; backup: boolean; removesOld: boolean; keyLabel: string }>({ ids: [], backup: true, removesOld: false, keyLabel: '' })
  const stopRef = useRef(false)

  useEffect(() => window.infra.keys.onRotateProgress((p) => setLive(p)), [])
  // Key đã chọn bị xoá ở nơi khác → bỏ chọn, đừng gửi id ma sang main
  useEffect(() => {
    if (newKeyId && !keys.some((k) => k.id === newKeyId)) setNewKeyId(newestKeyId(keys))
    if (oldKeyId && !keys.some((k) => k.id === oldKeyId)) setOldKeyId('')
  }, [keys, newKeyId, oldKeyId])

  const view0 = useMemo(() => rotateHostRows(allHosts, groups, query, chip), [allHosts, groups, query, chip])
  const keyById = useMemo(() => new Map(keys.map((k) => [k.id, k])), [keys])
  const sshHosts = useMemo(() => allHosts.filter((h) => h.protocol === 'ssh'), [allHosts])
  const picked = sshHosts.filter((h) => selected.has(h.id))
  const newKey = source === 'existing' ? keyById.get(newKeyId) : undefined
  const removesOld = method === 'replace' && oldKeyId !== '' && oldKeyId !== newKeyId
  const keyReady = source === 'new' ? comment.trim() !== '' : Boolean(newKey)
  const methodReady = method === 'add' || removesOld
  const canRun = !busy && picked.length > 0 && keyReady && methodReady
  const tally = rotateTally(results)
  const finished = !busy && queue.ids.length > 0

  const setOpt = (k: 'backup' | 'updateHost', v: boolean): void => {
    const next = { ...opts, [k]: v }
    setOpts(next)
    try {
      localStorage.setItem(LS_OPTS, JSON.stringify(next))
    } catch {
      /* chỉ mất phần ghi nhớ */
    }
  }
  const pickView = (v: View): void => {
    setView(v)
    try {
      localStorage.setItem(LS_VIEW, v)
    } catch {
      /* chỉ mất phần ghi nhớ */
    }
  }
  const toggle = (id: string): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const visibleIds = view0.rows.map((r) => r.host.id)
  const allVisible = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id))
  const toggleVisible = (): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      for (const id of visibleIds) {
        if (allVisible) next.delete(id)
        else next.add(id)
      }
      return next
    })

  const run = async (): Promise<void> => {
    setConfirm(false)
    setError(null)
    const ids = picked.map((h) => h.id)
    if (ids.length === 0) return
    let keyId = newKeyId
    let keyLabel = newKey?.label ?? ''
    if (source === 'new') {
      // Sinh key ngay trước khi chạy: thất bại thì dừng, chưa đụng máy nào
      const created = await useDataStore.getState().generateKey(comment.trim(), algo)
      if (!created) return setError(t('kr.genFail'))
      keyId = created.id
      keyLabel = created.label
      setNewKeyId(created.id)
      setSource('existing') // chạy lại thì dùng đúng key vừa sinh, không sinh thêm
    }
    const stamp = rotateBackupStamp(new Date())
    setBusy(true)
    setResults([])
    setLive(null)
    setQueue({ ids, backup: opts.backup, removesOld, keyLabel })
    stopRef.current = false
    const collected: RotateResult[] = []
    for (const hostId of ids) {
      if (stopRef.current) break
      try {
        collected.push(
          await window.infra.keys.rotate({
            hostId,
            newKeyId: keyId,
            oldKeyId: removesOld ? oldKeyId : null,
            backup: opts.backup,
            backupStamp: stamp,
            updateHost: opts.updateHost
          })
        )
      } catch (err) {
        collected.push({ hostId, host: allHosts.find((h) => h.id === hostId)?.label ?? hostId, stage: 'error', message: err instanceof Error ? err.message : String(err) })
      }
      setResults([...collected])
    }
    setBusy(false)
    setLive(null)
    // Host đã lưu được đổi sang key mới ở main → nạp lại để sidebar/form thấy đúng key
    if (collected.some((r) => r.hostUpdated)) void useDataStore.getState().refreshAll()
  }

  const rowInfo = (host: HostDto): { status: RowStatus; states: ReturnType<typeof rotateNodeStates>; result?: RotateResult } => {
    const result = results.find((r) => r.hostId === host.id)
    const inQueue = queue.ids.includes(host.id)
    const planOpts = inQueue ? { backup: queue.backup, removesOld: queue.removesOld } : { backup: opts.backup, removesOld }
    if (result) return { status: result.stage, states: rotateNodeStates(result, planOpts), result }
    if (inQueue && busy) {
      const l: RotateLive = live && live.hostId === host.id ? live.step : 'queued'
      return { status: l === 'queued' ? 'queued' : 'running', states: rotateNodeStates(undefined, planOpts, l) }
    }
    // Lượt đã kết thúc (bấm Dừng) mà máy này chưa tới lượt
    if (inQueue) return { status: 'stopped', states: rotateNodeStates(undefined, planOpts, 'stopped') }
    return { status: selected.has(host.id) ? 'ready' : 'idle', states: rotateNodeStates(undefined, planOpts, 'queued') }
  }

  const currentKey = (host: HostDto): ReactNode => {
    if (host.authType === 'key' || host.authType === 'key+password') {
      const k = host.keyId ? keyById.get(host.keyId) : undefined
      const isOld = removesOld && host.keyId === oldKeyId
      return (
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="text-content truncate" title={k?.fingerprint ?? undefined}>
            {k?.label ?? t('kr.keyMissing')}
          </span>
          {isOld && (
            <span className="kr-badge shrink-0 px-1.5 text-[10px]" style={{ '--tone': 'var(--c-warning)' } as CSSProperties} title={t('kr.oldKeyTip')}>
              {t('kr.oldKeyTag')}
            </span>
          )}
        </span>
      )
    }
    const auth: Record<string, I18nKey> = { password: 'kr.authPassword', agent: 'kr.authAgent', secret: 'kr.authSecret' }
    return <span className="text-subtle truncate">{host.authType && auth[host.authType] ? t(auth[host.authType]!) : '—'}</span>
  }

  // ── Bước của trình tự 4 bước ở đầu trang: xong / đang ở / chưa tới
  const stepDone = [picked.length > 0, keyReady, methodReady && picked.length > 0 && keyReady, finished]
  const stepCurrent = busy ? 3 : stepDone.findIndex((d) => !d)
  const stepper = (
    <div className="kr-stepper ui-card mb-3 flex flex-wrap items-center gap-x-2 gap-y-2 px-3 py-2.5">
      {(['kr.s1', 'kr.s2', 'kr.s3', 'kr.s4'] as const).map((k, i) => (
        <div key={k} className="flex min-w-0 flex-1 items-center gap-2">
          <span className="kr-step flex min-w-0 flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium" data-state={i === stepCurrent ? 'current' : stepDone[i] ? 'done' : 'todo'}>
            <span className="kr-step-num flex size-5 shrink-0 items-center justify-center rounded-full text-[10px]">{stepDone[i] && i !== stepCurrent ? '✓' : i + 1}</span>
            <span className="truncate">{t(k)}</span>
          </span>
          {i < 3 && <span className="kr-arrow hidden shrink-0 text-sm @3xl:inline">→</span>}
        </div>
      ))}
    </div>
  )

  const tile = (icon: ReactNode, label: string, body: ReactNode, hint?: string): ReactNode => (
    <div className="ui-card kr-tile flex min-w-0 items-start gap-3 p-3">
      <span className="kr-tile-icon flex size-9 shrink-0 items-center justify-center rounded-lg">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-muted mb-1 truncate text-[11px] font-medium">{label}</div>
        {body}
        {hint && <div className="text-subtle mt-1 text-[10.5px] leading-snug">{hint}</div>}
      </div>
    </div>
  )

  const topRow = (
    <div className="mb-3 grid grid-cols-1 gap-3 @2xl:grid-cols-2 @6xl:grid-cols-4">
      {tile(
        <KeyGlyph />,
        t('kr.source'),
        <div className="grid gap-1.5">
          <Seg<Source>
            full
            value={source}
            disabled={busy}
            onChange={setSource}
            options={[
              { value: 'existing', label: t('kr.srcExisting') },
              { value: 'new', label: t('kr.srcNew') }
            ]}
          />
          {source === 'existing' && <KeyPicker keys={keys} value={newKeyId} onChange={setNewKeyId} placeholder={t('kr.pickKey')} disabled={busy} />}
        </div>
      )}
      {tile(
        <DIcon name="stack" size={18} />,
        t('kr.algo'),
        source === 'new' ? (
          <Seg<SshKeyAlgorithm> full value={algo} disabled={busy} onChange={setAlgo} options={SSH_KEY_ALGORITHMS.map((a) => ({ value: a, label: ALGO_LABEL[a] }))} />
        ) : (
          <div className="text-content truncate font-mono text-sm">
            {newKey?.keyType ?? '—'}
            {newKey?.bits ? <span className="text-subtle"> · {newKey.bits} bit</span> : null}
          </div>
        ),
        source === 'new' ? t('kr.algoNewHint') : newKey ? (newKey.source === 'generated' ? t('kr.srcGenerated') : t('kr.srcImported')) : undefined
      )}
      {tile(
        <DIcon name="hash" size={18} />,
        t('kr.comment'),
        source === 'new' ? (
          <input
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            disabled={busy}
            maxLength={60}
            className="ui-field border-edge-strong bg-input text-content focus:border-accent w-full rounded border px-2.5 py-1.5 font-mono text-sm outline-none"
          />
        ) : (
          <div className="min-w-0">
            <div className="text-content truncate text-sm">{newKey?.label ?? '—'}</div>
            {newKey?.fingerprint && (
              <div className="text-subtle truncate font-mono text-[10.5px]" title={newKey.fingerprint}>
                {newKey.fingerprint}
              </div>
            )}
          </div>
        ),
        source === 'new' ? t('kr.commentHint') : undefined
      )}
      {tile(
        <DIcon name="list" size={18} />,
        t('kr.view'),
        <Seg<View>
          full
          value={view}
          onChange={pickView}
          options={[
            { value: 'list', label: <><DIcon name="list" size={13} />{t('kr.vList')}</> },
            { value: 'cards', label: <><DIcon name="table" size={13} />{t('kr.vCards')}</> },
            { value: 'matrix', label: <><DIcon name="topology" size={13} />{t('kr.vMatrix')}</> }
          ]}
        />
      )}
    </div>
  )

  const statusPill = (status: RowStatus): ReactNode => (
    <span className={`kr-badge inline-block max-w-full truncate px-2 py-0.5 align-middle text-[11px] whitespace-nowrap ${status === 'running' ? 'animate-pulse' : ''}`} style={{ '--tone': STATUS_TONE[status] } as CSSProperties} title={t(STATUS_LABEL[status])}>
      {t(STATUS_LABEL[status])}
    </span>
  )
  const groupChip = (name: string): ReactNode => (name ? <span className="kr-gchip inline-block max-w-full truncate px-1.5 py-0.5 text-[10.5px]">{name}</span> : <span className="text-subtle">—</span>)
  const resultLine = (r: RotateResult | undefined): ReactNode =>
    r ? (
      <div className="text-subtle mt-1 text-[11px] leading-relaxed">
        {r.message}
        {r.backupPath && <span className="text-muted"> · {t('kr.backupAt', { path: r.backupPath })}</span>}
        {r.hostUpdated && <span className="text-success"> · {t('kr.hostSwitched')}</span>}
      </div>
    ) : null

  const hostsCard = (
    <div className="ui-card kr-hosts min-w-0 p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" className="accent-accent size-4" checked={allVisible} disabled={busy || visibleIds.length === 0} onChange={toggleVisible} />
          <span className="text-content text-sm font-semibold">{t('kr.hostsTitle', { n: picked.length, total: view0.total })}</span>
        </label>
        <span className="flex-1" />
        <label className="ui-field border-edge-strong bg-input focus-within:border-accent flex w-56 max-w-full items-center gap-2 rounded border px-2.5 py-1">
          <span className="text-subtle">
            <DIcon name="search" size={13} />
          </span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('kr.search')} className="text-content placeholder-subtle min-w-0 flex-1 bg-transparent text-xs outline-none" />
        </label>
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5">
        <button type="button" className="kr-chip cursor-pointer px-2.5 py-1 text-[11px]" aria-pressed={chip === null} onClick={() => setChip(null)}>
          {t('kr.chipAll', { n: view0.chips.reduce((a, c) => a + c.count, 0) })}
        </button>
        {view0.chips.map((c) => (
          <button key={c.name || '·'} type="button" className="kr-chip cursor-pointer px-2.5 py-1 text-[11px]" aria-pressed={chip === c.name} onClick={() => setChip(chip === c.name ? null : c.name)}>
            {c.name || t('kr.ungrouped')} ({c.count})
          </button>
        ))}
      </div>

      {view0.total === 0 ? (
        <p className="text-subtle py-8 text-center text-xs">{t('pkg.noHosts')}</p>
      ) : view0.rows.length === 0 ? (
        <p className="text-subtle py-8 text-center text-xs">{t('kr.noMatch')}</p>
      ) : view === 'list' ? (
        <div className="overflow-x-auto">
          <div className="min-w-[860px]">
            <div className="kr-thead text-muted grid grid-cols-[28px_minmax(130px,1.1fr)_minmax(120px,0.9fr)_minmax(90px,0.7fr)_minmax(110px,0.9fr)_minmax(250px,2fr)_minmax(130px,1.1fr)] items-center gap-x-3 rounded-md px-2 py-2 text-[11px] font-medium">
              <span />
              <span>{t('kr.colHost')}</span>
              <span>{t('kr.colAddr')}</span>
              <span>{t('kr.colGroup')}</span>
              <span>{t('kr.colKey')}</span>
              <StepHeads />
              <span className="text-right">{t('kr.colStatus')}</span>
            </div>
            {view0.rows.map(({ host, group }) => {
              const info = rowInfo(host)
              const on = selected.has(host.id)
              return (
                <div key={host.id} className="kr-row rounded-md px-2 py-1.5" data-on={on ? '' : undefined} data-status={info.status}>
                  <div className="grid grid-cols-[28px_minmax(130px,1.1fr)_minmax(120px,0.9fr)_minmax(90px,0.7fr)_minmax(110px,0.9fr)_minmax(250px,2fr)_minmax(130px,1.1fr)] items-center gap-x-3 text-xs">
                    <input type="checkbox" className="accent-accent size-4" checked={on} disabled={busy} onChange={() => toggle(host.id)} />
                    <span className="flex min-w-0 items-center gap-2">
                      <HostIcon status={info.status} size={22} />
                      <span className="text-content truncate font-medium">{host.label}</span>
                    </span>
                    <span className="text-muted truncate font-mono text-[11px]">
                      {host.username ? `${host.username}@` : ''}
                      {host.hostname}
                      {host.port !== 22 ? `:${host.port}` : ''}
                    </span>
                    <span className="min-w-0">{groupChip(group)}</span>
                    <span className="min-w-0 text-[11px]">{currentKey(host)}</span>
                    <StepTrack states={info.states} />
                    <span className="min-w-0 text-right">{statusPill(info.status)}</span>
                  </div>
                  {info.result && <div className="pl-[40px]">{resultLine(info.result)}</div>}
                </div>
              )
            })}
          </div>
        </div>
      ) : view === 'cards' ? (
        <div className="grid grid-cols-1 gap-2.5 @3xl:grid-cols-2 @7xl:grid-cols-3">
          {view0.rows.map(({ host, group }) => {
            const info = rowInfo(host)
            const on = selected.has(host.id)
            return (
              <label key={host.id} className="kr-card flex min-w-0 cursor-pointer flex-col gap-2 rounded-lg p-3" data-on={on ? '' : undefined}>
                <div className="flex min-w-0 items-center gap-2">
                  <input type="checkbox" className="accent-accent size-4" checked={on} disabled={busy} onChange={() => toggle(host.id)} />
                  <HostIcon status={info.status} size={26} />
                  <div className="min-w-0 flex-1">
                    <div className="text-content truncate text-sm font-medium">{host.label}</div>
                    <div className="text-muted truncate font-mono text-[11px]">{host.hostname}</div>
                  </div>
                  {statusPill(info.status)}
                </div>
                <div className="flex min-w-0 items-center gap-2 text-[11px]">
                  {groupChip(group)}
                  <span className="text-subtle">·</span>
                  <span className="min-w-0 flex-1">{currentKey(host)}</span>
                </div>
                <div className="text-subtle text-[10px]">
                  <StepHeads />
                </div>
                <StepTrack states={info.states} />
                {resultLine(info.result)}
              </label>
            )
          })}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-1.5 @2xl:grid-cols-3 @5xl:grid-cols-4 @7xl:grid-cols-6">
          {view0.rows.map(({ host }) => {
            const info = rowInfo(host)
            const on = selected.has(host.id)
            return (
              <button
                key={host.id}
                type="button"
                disabled={busy}
                title={info.result?.message ?? t(STATUS_LABEL[info.status])}
                className="kr-mcell flex min-w-0 cursor-pointer flex-col items-start gap-1.5 rounded-md px-2.5 py-2 text-left disabled:cursor-default"
                data-on={on ? '' : undefined}
                style={{ '--tone': STATUS_TONE[info.status] } as CSSProperties}
                onClick={() => toggle(host.id)}
              >
                <span className="flex w-full min-w-0 items-center gap-1.5">
                  <span className="kr-dot size-2 shrink-0 rounded-full" />
                  <span className="text-content truncate text-xs font-medium">{host.label}</span>
                </span>
                <StepTrack states={info.states} compact />
              </button>
            )
          })}
        </div>
      )}
    </div>
  )

  const check = (on: boolean, onChange: ((v: boolean) => void) | null, label: string, hint?: string): ReactNode => (
    <label className={`flex items-start gap-2.5 py-1.5 ${onChange ? 'cursor-pointer' : ''}`}>
      <input type="checkbox" className="accent-accent mt-0.5 size-4 shrink-0" checked={on} disabled={busy || !onChange} onChange={(e) => onChange?.(e.target.checked)} />
      <span className="min-w-0">
        <span className="text-content block text-xs">{label}</span>
        {hint && <span className="text-subtle block text-[10.5px] leading-snug">{hint}</span>}
      </span>
    </label>
  )

  const configCard = (
    <div className="ui-card kr-config min-w-0 p-4">
      <div className="mb-3 flex items-center gap-2">
        <span className="text-accent-fg">
          <GearGlyph />
        </span>
        <span className="text-content text-sm font-semibold">{t('kr.configTitle')}</span>
      </div>
      <div className="text-muted mb-1.5 text-[11px] font-medium">{t('kr.method')}</div>
      <div className="mb-2 grid gap-1.5">
        {(['replace', 'add'] as const).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={method === m} disabled={busy} className="kr-radio flex cursor-pointer items-start gap-2 rounded-md px-2.5 py-2 text-left disabled:cursor-not-allowed" onClick={() => setMethod(m)}>
            <span className="kr-radio-dot mt-0.5 size-3.5 shrink-0 rounded-full" />
            <span className="min-w-0">
              <span className="text-content block text-xs font-medium">{t(m === 'replace' ? 'kr.mReplace' : 'kr.mAdd')}</span>
              <span className="text-subtle block text-[10.5px] leading-snug">{t(m === 'replace' ? 'kr.mReplaceHint' : 'kr.mAddHint')}</span>
            </span>
          </button>
        ))}
      </div>
      {method === 'replace' && (
        <div className="mb-3">
          <div className="text-muted mb-1 text-[11px] font-medium">{t('rotate.oldKey')}</div>
          <KeyPicker keys={keys.filter((k) => source === 'new' || k.id !== newKeyId)} value={oldKeyId} onChange={setOldKeyId} placeholder={t('kr.pickOld')} disabled={busy} />
          {!removesOld && <p className="text-warning mt-1 text-[10.5px]">{t('kr.needOld')}</p>}
        </div>
      )}
      <div className="border-edge border-t pt-2">
        {check(opts.backup, (v) => setOpt('backup', v), t('kr.optBackup'), t('kr.optBackupHint'))}
        {check(true, null, t('kr.optVerify'), t('kr.optVerifyHint'))}
        {check(opts.updateHost, (v) => setOpt('updateHost', v), t('kr.optUpdate'), t('kr.optUpdateHint'))}
      </div>
      <p className="text-subtle border-edge mt-2 border-t pt-2 text-[10.5px] leading-relaxed">{t('rotate.note')}</p>
    </div>
  )

  const summary = (icon: ReactNode, value: ReactNode, label: string): ReactNode => (
    <div className="flex min-w-0 items-center gap-3 px-3">
      <span className="kr-sum-icon flex size-9 shrink-0 items-center justify-center rounded-lg">{icon}</span>
      <div className="min-w-0">
        <div className="text-content truncate text-sm font-semibold">{value}</div>
        <div className="text-subtle truncate text-[11px]">{label}</div>
      </div>
    </div>
  )

  const footer = (
    <div className="ui-card kr-footer mt-3 flex flex-wrap items-center gap-y-3 p-3">
      <div className="kr-sums grid min-w-0 flex-1 grid-cols-1 gap-y-2 @3xl:grid-cols-3">
        {summary(<DIcon name="stack" size={18} />, t('kr.sumHosts', { n: picked.length }), t('kr.sumHostsSub'))}
        {summary(
          <KeyGlyph />,
          source === 'new' ? `${ALGO_LABEL[algo]} · ${comment.trim() || '—'}` : newKey ? `${newKey.keyType} · ${newKey.label}` : '—',
          source === 'new' ? t('kr.sumKeyNew') : t('kr.sumKey')
        )}
        {busy || finished
          ? summary(
              <DIcon name="status" size={18} />,
              t('rotate.progress', { done: results.length, total: queue.ids.length }),
              t('kr.sumTally', { ok: tally.rotated, kept: tally.installed, fail: tally.failed })
            )
          : summary(<DIcon name="refresh" size={18} />, removesOld ? (keyById.get(oldKeyId)?.label ?? '—') : t('kr.sumNoRemove'), t('kr.sumOld'))}
      </div>
      <div className="flex shrink-0 items-center gap-2 px-2">
        {busy ? (
          <Button variant="danger" onClick={() => (stopRef.current = true)}>
            {t('rotate.stopAfter')}
          </Button>
        ) : (
          <Button variant="primary" className="kr-run !px-5 !py-2.5" disabled={!canRun} onClick={() => setConfirm(true)}>
            <span className="inline-flex items-center gap-2">
              <DIcon name="play" size={14} />
              {t('kr.run', { n: picked.length })}
            </span>
          </Button>
        )}
      </div>
    </div>
  )

  return (
    <ModalOrPanel embedded title={t('rotate.title')}>
      <div className="kr-page">
        <div className="mb-3 flex items-center gap-3">
          <span className="kr-hero flex size-12 shrink-0 items-center justify-center rounded-xl">
            <KeyGlyph size={26} />
          </span>
          <div className="min-w-0">
            <h2 className="text-content text-lg leading-tight font-semibold">{t('rotate.title')}</h2>
            <p className="text-muted text-xs leading-relaxed">{t('rotate.desc')}</p>
          </div>
        </div>
        {stepper}
        {keys.length === 0 && source === 'existing' && <p className="text-warning mb-3 text-xs">{t('copyId.noKeys')}</p>}
        {error && <p className="text-danger mb-3 text-xs">{error}</p>}
        {topRow}
        <div className="grid items-start gap-3 @6xl:grid-cols-[minmax(0,1fr)_320px]">
          {hostsCard}
          {configCard}
        </div>
        {footer}
      </div>
      {confirm && (
        <ConfirmModal
          title={t('kr.confirmTitle')}
          tone={removesOld ? 'danger' : 'primary'}
          confirmLabel={t('kr.run', { n: picked.length })}
          message={
            <div className="grid gap-1.5 text-xs leading-relaxed">
              <p>{t('kr.confirmHosts', { n: picked.length })}</p>
              <p>{source === 'new' ? t('kr.confirmNewKey', { label: comment.trim(), algo: ALGO_LABEL[algo] }) : t('kr.confirmKey', { label: newKey?.label ?? '' })}</p>
              <p className={removesOld ? 'text-warning' : 'text-muted'}>
                {removesOld ? t('kr.confirmRemove', { label: keyById.get(oldKeyId)?.label ?? '' }) : t('kr.confirmKeep')}
              </p>
              {opts.backup && <p className="text-muted">{t('kr.confirmBackup')}</p>}
            </div>
          }
          onConfirm={() => void run()}
          onCancel={() => setConfirm(false)}
        />
      )}
    </ModalOrPanel>
  )
}
