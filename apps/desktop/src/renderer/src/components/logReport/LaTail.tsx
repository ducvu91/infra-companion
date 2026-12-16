import { useEffect, useMemo, useRef, useState } from 'react'
import {
  COMMON_LOG_PATHS,
  assignHostTones,
  highlightSegments,
  lineMatches,
  padLabel,
  prefixWidth,
  type LogFilter,
  type LogLine
} from '@infra/shared'
import { Button, TextInput } from '../ui'
import { PickMenu, type PickItem } from '../replication/ReplParts'
import { DIcon } from '../docker/DockerArt'
import { useDataStore } from '../../stores/data'
import { useToastsStore } from '../../stores/toasts'
import { useT } from '../../i18n'

/**
 * Trần số dòng giữ trong bộ nhớ. Một log ồn chạy qua đêm sẽ ăn hết RAM nếu giữ tất cả —
 * đây là cửa sổ theo dõi, không phải kho lưu trữ (muốn lưu thì đã có session logging).
 */
const MAX_LINES = 5000

/** Một dòng log kèm host phát ra nó — tail nhiều host gộp chung một dòng chảy. */
type TailLine = LogLine & { hostId: string }

/** Trạng thái từng phiên tail (một host = một phiên `tail -F` riêng ở main). */
interface HostSession {
  hostId: string
  sessionId: string | null
  status: 'starting' | 'running' | 'closed' | 'error'
  error?: string
  /** Mã thoát khi lệnh tự kết thúc (lệnh chạy-một-lần); `tail -F` bị dừng thì null. */
  code?: number | null
}

/**
 * Yêu cầu chạy một lệnh của Đề xuất xử lý (trang Phân tích log). Chỉ mang MÃ — main dựng lại
 * lệnh từ báo cáo và chọn đúng máy, nên panel không cần user chọn máy hay đường dẫn.
 * `nonce` đổi mỗi lần bấm để bấm lại cùng một lệnh vẫn chạy lại.
 */
export interface LogRunRequest {
  nonce: number
  runId: string
  findingId: string
  index: number
  /** Tiêu đề phát hiện, đã dịch — chỉ để hiển thị. */
  title: string
}

/** Lệnh đang hiện kết quả ở đầu panel. `command` null = main chưa trả lời. */
interface CmdRun {
  req: LogRunRequest
  command: string | null
  failed: boolean
}

/** Đường dẫn có ký tự glob: `tail -F` nhận nguyên văn (đã quote) nên không theo dõi được. */
const isGlob = (p: string): boolean => /[*?[]/.test(p)

/**
 * Tab con "Xem log" của trang Phân tích log (trước là công cụ "Xem log (tail)" riêng, F30) —
 * theo dõi file log mà không chiếm một tab terminal.
 *
 * Trước đây mở `tail -f` là mất trọn một tab, và tab đó không dùng vào việc gì khác được nữa.
 * Panel này chạy qua kênh exec riêng: lọc/tô màu tại chỗ, tự cuộn khi đang ở đáy, và dừng
 * dứt khoát khi đóng.
 *
 * **Nhiều host cùng lúc**: chọn N máy → N phiên `tail -F` cùng một đường dẫn, dòng gộp theo thứ
 * tự tới, mỗi dòng mang prefix `[tên máy]` tô màu cố định theo máy. Với fleet app-01…09 sau load
 * balancer, câu hỏi thật là "lỗi 500 đang nổ ở máy nào" — tail từng máy một không trả lời được.
 * Bộ lọc áp lên NỘI DUNG dòng (không tính prefix), nên `/500/` không khớp nhầm vào tên máy.
 *
 * Hai chế độ: **Server của báo cáo** (`pageHostId` — máy đang phân tích, gợi ý sẵn các file của
 * báo cáo) và **Tự do** (chọn một hay nhiều máy bất kỳ, đường dẫn bất kỳ — đúng như công cụ cũ).
 * Nhận `runRequest`: kết quả lệnh của Đề xuất xử lý hiện ngay tại đây.
 */
export function LogTailPanel({
  pageHostId,
  pathOptions,
  runRequest,
  boxClassName
}: {
  readonly pageHostId?: string
  readonly pathOptions?: readonly string[]
  readonly runRequest?: LogRunRequest | null
  readonly boxClassName?: string
}) {
  const t = useT()
  const allHosts = useDataStore((s) => s.hosts)
  // useMemo: lọc lại mỗi render là mảng mới → `hostLabel` đổi → effect onEvent bên dưới huỷ/đăng ký lại mỗi render
  const hosts = useMemo(() => allHosts.filter((h) => h.protocol === 'ssh'), [allHosts])
  const tailPaths = useMemo(() => (pathOptions ?? []).filter((p) => !isGlob(p)), [pathOptions])
  // Rỗng = chưa chọn. Panel này không tự nối, nhưng mặc định sẵn một máy thì rất dễ bấm
  // Bắt đầu nhầm máy — giữ nhất quán với các hộp thoại khác: phải chọn tường minh.
  // Ngoại lệ: chế độ "Server của báo cáo" thì máy chính là máy trang đang phân tích.
  const [free, setFree] = useState(!pageHostId)
  const lockedHostId = free ? undefined : pageHostId
  const [hostIds, setHostIds] = useState<string[]>(pageHostId ? [pageHostId] : [])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [path, setPath] = useState(tailPaths[0] ?? '/var/log/syslog')
  const [sessions, setSessions] = useState<HostSession[]>([])
  const [lines, setLines] = useState<TailLine[]>([])
  const [filter, setFilter] = useState<LogFilter>({ query: '', invert: false, caseSensitive: false })
  const [follow, setFollow] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [cmdRun, setCmdRun] = useState<CmdRun | null>(null)
  const seqRef = useRef(0)
  const boxRef = useRef<HTMLDivElement>(null)
  const sessionsRef = useRef<HostSession[]>([])
  sessionsRef.current = sessions
  const handledNonce = useRef<number | null>(null)

  const running = sessions.some((s) => s.sessionId !== null)
  const hostLabel = useMemo(() => new Map(allHosts.map((h) => [h.id, h.label])), [allHosts])
  const tones = useMemo(() => assignHostTones(hostIds), [hostIds])
  const multi = hostIds.length > 1
  const width = useMemo(() => prefixWidth(hostIds.map((id) => hostLabel.get(id) ?? id)), [hostIds, hostLabel])

  useEffect(() => {
    const off = window.infra.logTail.onEvent((event) => {
      const session = sessionsRef.current.find((s) => s.sessionId === event.id)
      if (!session) return
      if (event.kind === 'lines') {
        setLines((prev) => {
          const next = [...prev]
          for (const line of event.lines) next.push({ seq: seqRef.current++, text: line.text, source: line.source, hostId: session.hostId })
          // Cắt từ ĐẦU: dòng mới mới là dòng đáng xem
          return next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next
        })
        if (session.status === 'starting') {
          setSessions((prev) => prev.map((s) => (s.hostId === session.hostId ? { ...s, status: 'running' } : s)))
        }
      } else {
        setSessions((prev) =>
          prev.map((s) =>
            s.hostId === session.hostId
              ? { ...s, sessionId: null, status: event.error ? 'error' : 'closed', error: event.error, code: event.code }
              : s
          )
        )
        if (event.error) {
          const why = event.error === 'timeout' ? t('tail.cmd.timeout') : event.error
          setError(`${hostLabel.get(session.hostId) ?? session.hostId}: ${why}`)
        }
      }
    })
    return off
  }, [hostLabel, t])

  // Dừng mọi phiên khi đóng panel — không có bước này thì `tail -F` chạy tiếp trên remote
  useEffect(
    () => () => {
      for (const s of sessionsRef.current) if (s.sessionId) void window.infra.logTail.stop(s.sessionId)
    },
    []
  )

  const shown = lines.filter((line) => lineMatches(line.text, filter))

  // Tự cuộn CHỈ khi đang bám đáy: kéo lên đọc mà bị giật xuống là mất chỗ đang đọc
  useEffect(() => {
    if (follow && boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
  }, [shown.length, follow])

  /** Dừng mọi phiên đang mở và quên chúng (sự kiện đóng về sau sẽ không khớp phiên nào). */
  const stopAll = async (): Promise<void> => {
    const open = sessionsRef.current.filter((s) => s.sessionId)
    sessionsRef.current = []
    setSessions([])
    await Promise.all(open.map((s) => window.infra.logTail.stop(s.sessionId!)))
  }

  const start = async (): Promise<void> => {
    setError(null)
    setCmdRun(null)
    setBusy(true)
    setLines([])
    seqRef.current = 0
    const initial: HostSession[] = hostIds.map((hostId) => ({ hostId, sessionId: null, status: 'starting' }))
    setSessions(initial)
    try {
      // Song song: mỗi host một kết nối SSH riêng; một máy lỗi không cản các máy còn lại
      const results = await Promise.all(
        hostIds.map(async (hostId) => {
          try {
            const result = await window.infra.logTail.start(hostId, path.trim())
            return result.ok
              ? ({ hostId, sessionId: result.id, status: 'starting' } satisfies HostSession)
              : ({ hostId, sessionId: null, status: 'error', error: result.error } satisfies HostSession)
          } catch (err) {
            return { hostId, sessionId: null, status: 'error', error: err instanceof Error ? err.message : String(err) } satisfies HostSession
          }
        })
      )
      setSessions(results)
      const failed = results.filter((r) => r.status === 'error')
      if (failed.length > 0) setError(failed.map((f) => `${hostLabel.get(f.hostId) ?? f.hostId}: ${f.error ?? ''}`).join(' · '))
    } finally {
      setBusy(false)
    }
  }

  /** Chạy lệnh của Đề xuất xử lý: thay hẳn nội dung khung bằng output của lệnh đó. */
  const runCmd = async (req: LogRunRequest): Promise<void> => {
    await stopAll()
    setError(null)
    setLines([])
    seqRef.current = 0
    setFilter((f) => ({ ...f, query: '' }))
    setFollow(true)
    setCmdRun({ req, command: null, failed: false })
    setBusy(true)
    try {
      const res = await window.infra.logTail.runFinding(req.runId, req.findingId, req.index)
      if (!res.ok) {
        setError(res.error === 'not-found' ? t('tail.cmd.notFound') : res.error)
        setCmdRun({ req, command: null, failed: true })
        return
      }
      const session: HostSession = { hostId: res.hostId, sessionId: res.id, status: 'starting' }
      // Gán ref ngay: dòng đầu tiên có thể về trước lần render kế tiếp
      sessionsRef.current = [session]
      setSessions([session])
      setHostIds([res.hostId])
      // Lệnh luôn chạy trên máy của báo cáo — về chế độ đó cho nhãn máy khớp với output
      if (res.hostId === pageHostId) setFree(false)
      setCmdRun({ req, command: res.command, failed: false })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setCmdRun({ req, command: null, failed: true })
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    // Mỗi yêu cầu chạy đúng một lần (StrictMode gọi effect hai lần khi dựng)
    if (!runRequest || handledNonce.current === runRequest.nonce) return
    handledNonce.current = runRequest.nonce
    void runCmd(runRequest)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ chạy khi có yêu cầu MỚI
  }, [runRequest?.nonce])

  const stop = async (): Promise<void> => {
    const open = sessions.filter((s) => s.sessionId)
    await Promise.all(open.map((s) => window.infra.logTail.stop(s.sessionId!)))
    setSessions((prev) => prev.map((s) => (s.sessionId ? { ...s, sessionId: null, status: 'closed' } : s)))
  }

  const toggleHost = (id: string): void =>
    setHostIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))

  const pickerLabel =
    hostIds.length === 0
      ? t('common.pickHost')
      : hostIds.length === 1
        ? (hostLabel.get(hostIds[0]!) ?? '')
        : t('tail.hostsPicked', { n: hostIds.length })

  const reportItems: PickItem[] = lockedHostId ? tailPaths.map((p) => ({ id: p, label: p, sub: t('tail.reportFiles'), icon: 'file' })) : []
  const commonItems: PickItem[] = COMMON_LOG_PATHS.flatMap((g) => g.paths.map((p) => ({ id: p, label: p, sub: g.software }))).filter((it) => !reportItems.some((r) => r.id === it.id))
  const presetItems: PickItem[] = [...reportItems, ...commonItems.map((it, i) => (i === 0 && reportItems.length > 0 ? { ...it, divider: true } : it))]

  const cmdSession = cmdRun ? sessions[0] : undefined
  const cmdState: 'running' | 'done' | 'error' | null = !cmdRun
    ? null
    : cmdRun.failed || cmdSession?.status === 'error'
      ? 'error'
      : cmdSession && (cmdSession.status === 'closed' || cmdSession.sessionId === null) && cmdRun.command
        ? 'done'
        : 'running'

  const idleText =
    cmdState === 'running'
      ? t('tail.cmd.running')
      : cmdState === 'done'
        ? t('tail.cmd.empty')
        : cmdState === 'error'
          ? t('tail.cmd.failed')
          : running
            ? t('tail.waiting')
            : t(lockedHostId ? 'tail.idleLocked' : 'tail.idle')

  return (
    <div className="w-full">
      {pageHostId && (
        <div className="mb-3 flex flex-wrap items-center gap-2.5">
          <div className="um-seg flex h-9 items-center gap-0.5 p-1" role="radiogroup" aria-label={t('tail.mode')}>
            <button
              type="button"
              role="radio"
              aria-checked={!free}
              disabled={running}
              className="um-seg-btn inline-flex h-full cursor-pointer items-center gap-1.5 px-3 text-xs font-medium disabled:cursor-not-allowed"
              onClick={() => {
                setFree(false)
                setHostIds([pageHostId])
              }}
            >
              <DIcon name="terminal" size={12} />
              {t('tail.mode.report', { host: hostLabel.get(pageHostId) ?? pageHostId })}
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={free}
              disabled={running}
              className="um-seg-btn inline-flex h-full cursor-pointer items-center gap-1.5 px-3 text-xs font-medium disabled:cursor-not-allowed"
              onClick={() => setFree(true)}
            >
              <DIcon name="fleet" size={12} />
              {t('tail.mode.free')}
            </button>
          </div>
          <span className="text-subtle min-w-0 flex-1 text-[11px]">{t(free ? 'tail.mode.freeHint' : 'tail.mode.reportHint')}</span>
        </div>
      )}
      {cmdRun && (
        <div className="tail-cmd mb-3 rounded-xl p-3" role="status" aria-live="polite">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="tail-cmd-icon flex size-8 shrink-0 items-center justify-center rounded-lg">
              <DIcon name="terminal" size={15} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-subtle text-[10.5px]">
                {t('tail.cmd.from')} · {hostLabel.get(cmdSession?.hostId ?? lockedHostId ?? '') ?? ''}
              </div>
              <div className="text-content truncate text-[13px] font-semibold">{cmdRun.req.title}</div>
            </div>
            <span className="tail-cmd-state inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium" data-state={cmdState ?? undefined}>
              <span className={`size-1.5 rounded-full ${cmdState === 'running' ? 'bg-warning animate-pulse' : cmdState === 'error' ? 'bg-danger' : 'bg-success'}`} />
              {cmdState === 'running'
                ? t('tail.cmd.stateRunning')
                : cmdState === 'error'
                  ? t('tail.cmd.stateError')
                  : t('tail.cmd.stateDone', { n: lines.length })}
              {cmdState === 'done' && cmdSession?.code != null && cmdSession.code !== 0 && <span className="text-warning">· {t('tail.cmd.exit', { code: cmdSession.code })}</span>}
            </span>
            {cmdState === 'running' ? (
              <Button className="!text-xs" variant="danger" onClick={() => void stop()}>
                {t('tail.stop')}
              </Button>
            ) : (
              <Button className="!text-xs" disabled={busy} onClick={() => void runCmd({ ...cmdRun.req, nonce: -Date.now() })}>
                {t('tail.cmd.again')}
              </Button>
            )}
            {cmdRun.command && (
              <button
                type="button"
                className="um-icon-btn flex size-8 shrink-0 cursor-pointer items-center justify-center"
                title={t('la.copy')}
                aria-label={t('la.copy')}
                onClick={() => {
                  void navigator.clipboard.writeText(cmdRun.command!)
                  useToastsStore.getState().push(t('la.copied'), 'info')
                }}
              >
                <DIcon name="copy" size={13} />
              </button>
            )}
            <button
              type="button"
              className="um-icon-btn flex size-8 shrink-0 cursor-pointer items-center justify-center"
              title={t('tail.cmd.close')}
              aria-label={t('tail.cmd.close')}
              onClick={() => {
                if (cmdState === 'running') void stopAll()
                setCmdRun(null)
                setError(null)
              }}
            >
              ×
            </button>
          </div>
          {cmdRun.command && (
            <pre className="bg-input text-content mt-2.5 rounded-md px-2.5 py-1.5 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">{cmdRun.command}</pre>
          )}
          <p className="text-subtle mt-1.5 text-[10.5px]">{t('tail.cmd.note')}</p>
        </div>
      )}

      <div className="mb-2 flex items-center gap-2">
        {lockedHostId ? (
          <span className="border-edge bg-input text-content flex max-w-52 shrink-0 items-center gap-1.5 rounded border px-2 py-1.5 text-xs" title={t('tail.lockedHost')}>
            <DIcon name="terminal" size={12} className="text-accent-fg" />
            <span className="truncate">{hostLabel.get(lockedHostId) ?? lockedHostId}</span>
          </span>
        ) : (
          /* Chọn NHIỀU máy: nút mở danh sách tick — <select multiple> vừa xấu vừa không hiện được số đã chọn */
          <div className="relative shrink-0">
            <button
              type="button"
              disabled={running}
              onClick={() => setPickerOpen((v) => !v)}
              className={`border-edge-strong bg-input text-content hover:bg-hover flex max-w-52 items-center gap-1.5 rounded border px-2 py-1.5 text-xs disabled:opacity-60 ${
                pickerOpen ? 'border-accent' : ''
              }`}
              title={t('tail.hosts')}
            >
              <span className="truncate">{pickerLabel}</span>
              <span className="text-subtle">▾</span>
            </button>
            {pickerOpen && (
              <div className="ui-menu border-edge bg-elevated absolute top-full left-0 z-20 mt-1 max-h-72 w-64 overflow-y-auto rounded border p-1 shadow-xl">
                <div className="text-subtle px-2 py-1 text-[10px] leading-relaxed">{t('tail.multiHint')}</div>
                {hosts.map((h) => (
                  <label key={h.id} className="hover:bg-hover flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs">
                    <input type="checkbox" checked={hostIds.includes(h.id)} onChange={() => toggleHost(h.id)} className="accent-accent" />
                    <span className="text-content min-w-0 flex-1 truncate">{h.label}</span>
                    <span className="text-subtle truncate font-mono text-[10px]">{h.hostname}</span>
                  </label>
                ))}
                <div className="border-edge mt-1 flex justify-between border-t px-1 pt-1">
                  <button type="button" className="text-subtle hover:text-content text-[11px]" onClick={() => setHostIds([])}>
                    {t('tail.clearHosts')}
                  </button>
                  <button type="button" className="text-accent hover:text-content text-[11px]" onClick={() => setPickerOpen(false)}>
                    {t('common.close')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        <TextInput
          className="flex-1 font-mono"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/var/log/nginx/error.log"
          disabled={running}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !running && !busy && hostIds.length > 0) void start()
          }}
        />
        {/* Gợi ý đường dẫn: file của báo cáo trước (chế độ Server của báo cáo), rồi đường dẫn mặc
            định của phần mềm hay gặp. Ô nhập vẫn tự do — bản cài tự dựng để log ở đâu cũng được. */}
        <PickMenu
          className="border-edge-strong bg-input text-content hover:bg-hover flex max-w-48 shrink-0 cursor-pointer items-center gap-1.5 rounded border px-2 py-1.5 text-xs"
          align="right"
          width={380}
          title={t('tail.presets')}
          button={
            <>
              <span className="truncate">{t('tail.presets')}</span>
              <span className="text-subtle">▾</span>
            </>
          }
          items={presetItems}
          value={path}
          onPick={(id) => id && !running && setPath(id)}
        />
        {running && !cmdRun ? (
          <Button variant="danger" onClick={() => void stop()}>
            {t('tail.stop')}
          </Button>
        ) : (
          <Button variant="primary" disabled={busy || running || hostIds.length === 0 || !path.trim()} onClick={() => void start()}>
            {busy && !cmdRun ? t('tail.starting') : t('tail.start')}
          </Button>
        )}
      </div>

      {/* Chip từng máy khi tail nhiều host: màu = màu prefix, chấm = trạng thái phiên */}
      {multi && sessions.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {sessions.map((s) => (
            <span
              key={s.hostId}
              className={`border-edge bg-input flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${tones[s.hostId] ?? ''}`}
              title={s.error ?? s.status}
            >
              <span
                className={`size-1.5 rounded-full ${
                  s.status === 'running' ? 'bg-success' : s.status === 'starting' ? 'bg-warning animate-pulse' : s.status === 'error' ? 'bg-danger' : 'bg-edge-strong'
                }`}
              />
              {hostLabel.get(s.hostId) ?? s.hostId}
              {s.status === 'closed' && <span className="text-subtle">· {t('tail.hostClosed')}</span>}
            </span>
          ))}
        </div>
      )}

      <div className="mb-2 flex items-center gap-2">
        <TextInput
          className="flex-1"
          value={filter.query}
          onChange={(e) => setFilter({ ...filter, query: e.target.value })}
          placeholder={t('tail.filterPh')}
        />
        <label className="text-muted flex items-center gap-1 text-[11px] select-none">
          <input
            type="checkbox"
            checked={filter.invert}
            onChange={(e) => setFilter({ ...filter, invert: e.target.checked })}
          />
          {t('tail.invert')}
        </label>
        <label className="text-muted flex items-center gap-1 text-[11px] select-none">
          <input
            type="checkbox"
            checked={filter.caseSensitive}
            onChange={(e) => setFilter({ ...filter, caseSensitive: e.target.checked })}
          />
          Aa
        </label>
        <label className="text-muted flex items-center gap-1 text-[11px] select-none">
          <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          {t('tail.follow')}
        </label>
      </div>

      {error && <p className="text-danger mb-2 text-xs leading-relaxed break-words">{error}</p>}

      <div
        ref={boxRef}
        // Bám đáy hay không do CHÍNH việc user cuộn quyết định, không phải do ô tick
        onScroll={(e) => {
          const el = e.currentTarget
          setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
        }}
        className={`border-edge bg-app overflow-auto rounded border p-2 font-mono text-[11px] leading-relaxed ${
          boxClassName ?? 'h-[calc(100vh-16rem)]'
        }`}
      >
        {shown.length === 0 ? (
          <p className="text-subtle py-8 text-center">{idleText}</p>
        ) : (
          shown.map((line) => (
            <div key={line.seq} className={`whitespace-pre ${line.source === 'stderr' ? 'text-warning' : 'text-content'}`}>
              {multi && (
                <span className={`${tones[line.hostId] ?? 'text-subtle'} select-none`}>
                  [{padLabel(hostLabel.get(line.hostId) ?? line.hostId, width)}]{' '}
                </span>
              )}
              {highlightSegments(line.text, filter).map((seg, i) =>
                seg.hit ? (
                  <mark key={i} className="bg-accent/30 text-content rounded-sm">
                    {seg.text}
                  </mark>
                ) : (
                  <span key={i}>{seg.text}</span>
                )
              )}
              {line.text === '' && ' '}
            </div>
          ))
        )}
      </div>

      <div className="text-subtle mt-1.5 flex items-center justify-between text-[10px]">
        <span>{t('tail.shown', { shown: shown.length, total: lines.length })}</span>
        <span>{cmdRun ? t('tail.cmd.keep') : t('tail.note')}</span>
      </div>
    </div>
  )
}
