import { useEffect, useRef, useState } from 'react'
import { DOCKER_FOLLOW_MAX_LINES, appendLogLines } from '@infra/shared'
import { DIcon } from './DockerArt'
import type { useT } from '../../i18n'

type T = ReturnType<typeof useT>

export const LOG_TAIL = 200

/**
 * Khung log gắn ở đáy trang (sticky): thấy log trong lúc vẫn cuộn danh sách ở trên. Hai chế độ:
 * `tail` (một lượt, 200 dòng cuối) và `follow` (`docker logs -f`, dòng về liên tục).
 *
 * Theo dõi log là một lệnh ĐANG CHẠY trên server: nó phải dừng khi đóng khung, đổi container, đổi
 * host hay đổi sudo. Trang mẹ đặt `key` theo (host, sudo, container) nên mọi lần đổi đó là gỡ hẳn
 * component này — và gỡ là dừng (effect dọn dẹp bên dưới).
 */
export function DockerLogDock({
  hostId,
  hostLabel,
  name,
  sudo,
  initial,
  onClose,
  t
}: {
  hostId: string
  hostLabel: string
  name: string
  sudo: boolean
  initial: 'tail' | 'follow'
  onClose: () => void
  t: T
}) {
  const [mode, setMode] = useState<'tail' | 'follow'>(initial)
  const [text, setText] = useState<string | null>(null)
  const [lines, setLines] = useState<string[]>([])
  const [live, setLive] = useState<'starting' | 'live' | 'ended'>('ended')
  const [note, setNote] = useState<string | undefined>()
  const [tall, setTall] = useState(false)
  const followId = useRef<string | null>(null)
  const gen = useRef(0)
  const box = useRef<HTMLPreElement>(null)
  const stick = useRef(true)

  const stopFollow = (): void => {
    gen.current += 1
    const id = followId.current
    followId.current = null
    if (id) void window.infra.logTail.stop(id)
  }

  const loadTail = async (): Promise<void> => {
    stopFollow()
    const my = gen.current
    setMode('tail')
    setText(null)
    setLive('ended')
    setNote(undefined)
    try {
      const res = await window.infra.docker.logs(hostId, name, LOG_TAIL, sudo)
      if (my === gen.current) setText(res.stdout || res.stderr || res.error || t('docker.logsEmpty'))
    } catch (e) {
      if (my === gen.current) setText(e instanceof Error ? e.message : String(e))
    }
  }

  const startFollow = async (): Promise<void> => {
    stopFollow()
    const my = gen.current
    stick.current = true
    setMode('follow')
    setLines([])
    setLive('starting')
    setNote(undefined)
    try {
      const res = await window.infra.docker.follow(hostId, name, LOG_TAIL, sudo)
      if (my !== gen.current) {
        // Trong lúc chờ mở, khung đã đóng / đổi chế độ: phiên vừa tạo không còn ai nghe — dừng ngay
        if (res.ok) void window.infra.logTail.stop(res.id)
        return
      }
      if (!res.ok) {
        setLive('ended')
        setNote(res.error)
        return
      }
      followId.current = res.id
      setLive('live')
    } catch (e) {
      if (my === gen.current) {
        setLive('ended')
        setNote(e instanceof Error ? e.message : String(e))
      }
    }
  }

  const pause = (): void => {
    stopFollow()
    setLive('ended')
    setNote(undefined)
  }

  useEffect(() => {
    void (initial === 'follow' ? startFollow() : loadTail())
    return () => {
      gen.current += 1
      if (followId.current) void window.infra.logTail.stop(followId.current)
      followId.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Dòng về qua kênh sự kiện chung với công cụ xem log — lọc theo id của phiên mình mở
  useEffect(
    () =>
      window.infra.logTail.onEvent((event) => {
        if (followId.current === null || event.id !== followId.current) return
        if (event.kind === 'lines') {
          const incoming = event.lines.map((line) => line.text)
          setLines((cur) => appendLogLines(cur, incoming))
          return
        }
        followId.current = null
        setLive('ended')
        setNote(event.error ?? (event.code !== null && event.code !== 0 ? `exit ${event.code}` : undefined))
      }),
    []
  )

  // Bám đáy khi có dòng mới — trừ khi user đã cuộn lên để đọc
  useEffect(() => {
    const el = box.current
    if (el && mode === 'follow' && stick.current) el.scrollTop = el.scrollHeight
  }, [lines, mode])

  const btn = 'border-edge text-muted hover:text-content hover:bg-hover inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]'
  return (
    <div className="dk-logdock ui-card sticky bottom-0 z-20 mt-3 overflow-hidden">
      <div className="border-edge flex flex-wrap items-center gap-2 border-b px-2.5 py-1.5">
        <span className="text-accent-fg">
          <DIcon name="log" size={15} />
        </span>
        <span className="text-content min-w-0 truncate font-mono text-[11px] font-medium" title={name}>
          {name}
        </span>
        <span className="text-subtle hidden min-w-0 flex-1 truncate font-mono text-[10px] @3xl:inline">
          docker logs {mode === 'follow' ? '-f ' : ''}--tail {LOG_TAIL} · {hostLabel}
        </span>
        <span className="flex-1 @3xl:hidden" />
        {mode === 'follow' && (
          <span className={`flex items-center gap-1 text-[10px] ${live === 'live' ? 'text-success' : 'text-subtle'}`}>
            {live === 'live' && <span className="bg-success inline-block size-1.5 rounded-full" />}
            {t(live === 'live' ? 'docker.followLive' : live === 'starting' ? 'docker.followStarting' : 'docker.followEnded')}
          </span>
        )}
        {mode === 'follow' && live !== 'ended' ? (
          <button type="button" className={btn} onClick={pause}>
            <DIcon name="pause" size={11} /> {t('docker.followStop')}
          </button>
        ) : (
          <button type="button" className={btn} title={t('docker.followHint')} onClick={() => void startFollow()}>
            <DIcon name="play" size={11} /> {t('docker.follow')}
          </button>
        )}
        <button type="button" className={btn} title={t('docker.logsReload')} onClick={() => void loadTail()}>
          <DIcon name="refresh" size={11} /> {LOG_TAIL}
        </button>
        <button type="button" className={btn} title={t(tall ? 'docker.logsShrink' : 'docker.logsGrow')} aria-label={t(tall ? 'docker.logsShrink' : 'docker.logsGrow')} onClick={() => setTall((v) => !v)}>
          {tall ? '▾' : '▴'}
        </button>
        <button type="button" className="text-subtle hover:text-content cursor-pointer px-1 text-xs" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
          ✕
        </button>
      </div>
      <pre
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
        }}
        className={`text-muted overflow-auto p-2.5 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap select-text ${tall ? 'h-[55vh]' : 'h-56'}`}
      >
        {mode === 'tail'
          ? (text ?? '…')
          : lines.length > 0
            ? lines.join('\n')
            : live === 'starting'
              ? '…'
              : live === 'live'
                ? t('docker.followWaiting')
                : ''}
      </pre>
      {mode === 'follow' && (note || lines.length >= DOCKER_FOLLOW_MAX_LINES) && (
        <div className="border-edge text-subtle border-t px-2.5 py-1 text-[10px]">
          {note && <span className="text-danger mr-2 font-mono break-all">{note}</span>}
          {lines.length >= DOCKER_FOLLOW_MAX_LINES && t('docker.followCapped', { n: DOCKER_FOLLOW_MAX_LINES })}
        </div>
      )}
    </div>
  )
}
