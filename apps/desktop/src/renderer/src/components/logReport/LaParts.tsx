import { createContext, useContext, useState, type CSSProperties, type ReactNode } from 'react'
import { isTomcatLog, logSourceLabel, type AccessSource, type ErrorSource, type LogCommand, type LogFileRead, type LogFinding, type LogPartResult, type LogSourceBase } from '@infra/shared'
import { useT } from '../../i18n'
import { useToastsStore } from '../../stores/toasts'
import { DIcon } from '../docker/DockerArt'
import { fmtBytes } from '../replication/replFormat'
import { CMD_LABEL_KEY, PROBLEM_KEY, SEV_COLOR, SEV_KEY, findingDetail, findingRec, findingTitle, fmtDelta, fmtN, fmtPct, deltaPct } from './laFormat'

/** Dấu mức độ: icon + chữ (không bao giờ chỉ có màu). */
export function SevBadge({ severity }: { readonly severity: LogFinding['severity'] | 'ok' }) {
  const t = useT()
  return (
    <span className="um-pill inline-flex shrink-0 items-center gap-1 px-2 py-px text-[10.5px] font-semibold" style={{ '--tone': SEV_COLOR[severity] } as CSSProperties}>
      {severity === 'critical' ? '⛔' : severity === 'warning' ? '⚠' : severity === 'ok' ? '✓' : 'ℹ'} {t(SEV_KEY[severity])}
    </span>
  )
}

/**
 * Nút "Chạy" của lệnh: trang Phân tích log cung cấp hàm này (chuyển sang tab Xem log và chạy).
 * Vắng (vd ở harness) thì khối lệnh chỉ có nút chép.
 */
export const LaRunContext = createContext<((finding: LogFinding, index: number) => void) | null>(null)

/**
 * Một lệnh chỉ-đọc kèm nút chép và nút Chạy. Mọi lệnh trong danh mục đều chỉ đọc (grep/tail/ss/
 * df/SHOW…) nên chạy không cần hỏi lại; app vẫn KHÔNG chạy lệnh sửa nào (CLAUDE.md §4). Nút Chạy
 * chỉ gửi mã phát hiện + thứ tự lệnh — main dựng lại lệnh từ báo cáo, không nhận chuỗi lệnh.
 */
export function CommandBlock({ cmd, finding, index = 0 }: { readonly cmd: LogCommand; readonly finding?: LogFinding; readonly index?: number }) {
  const t = useT()
  const run = useContext(LaRunContext)
  return (
    <div className="border-edge overflow-hidden rounded-md border">
      <div className="flex items-center gap-2 px-2 py-1">
        <span className="text-muted min-w-0 flex-1 truncate text-[11px]">{t(CMD_LABEL_KEY[cmd.label])}</span>
        {run && finding && (
          <button type="button" className="la-run-btn inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-semibold" title={t('la.runCmdTitle')} onClick={() => run(finding, index)}>
            <DIcon name="play" size={10} />
            {t('la.runCmd')}
          </button>
        )}
        <button
          type="button"
          className="um-icon-btn flex size-6 shrink-0 cursor-pointer items-center justify-center"
          title={t('la.copy')}
          aria-label={t('la.copy')}
          onClick={() => {
            void navigator.clipboard.writeText(cmd.command)
            useToastsStore.getState().push(t('la.copied'), 'info')
          }}
        >
          <DIcon name="copy" size={12} />
        </button>
      </div>
      {/* Xuống dòng thay vì cuộn ngang: ở cột hẹp, lệnh bị cắt là user không biết mình chép/chạy gì */}
      <pre className="bg-input text-content px-2.5 py-1.5 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap">{cmd.command}</pre>
    </div>
  )
}

/** Thẻ một bất thường. `compact`: chỉ tiêu đề + chi tiết (cột tổng quan); đầy đủ thì thêm việc nên làm + lệnh. */
export function FindingCard({ finding, compact = false, onOpen }: { readonly finding: LogFinding; readonly compact?: boolean; readonly onOpen?: () => void }) {
  const t = useT()
  const [open, setOpen] = useState(!compact && finding.severity !== 'info')
  const tone = SEV_COLOR[finding.severity]
  const body = (
    <>
      <span className="la-finding-icon flex size-8 shrink-0 items-center justify-center rounded-lg text-sm" style={{ '--tone': tone } as CSSProperties} aria-hidden>
        {finding.severity === 'critical' ? '⛔' : finding.severity === 'warning' ? '⚠' : 'ℹ'}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-start gap-2">
          <span className="text-content min-w-0 flex-1 text-[13px] leading-snug font-semibold">{findingTitle(t, finding)}</span>
          <SevBadge severity={finding.severity} />
        </span>
        <span className="text-muted mt-0.5 block text-[11.5px] leading-relaxed break-words">{findingDetail(t, finding)}</span>
      </span>
    </>
  )
  if (compact) {
    return (
      <button type="button" className="la-finding flex w-full cursor-pointer items-start gap-2.5 rounded-lg p-2.5 text-left" style={{ '--tone': tone } as CSSProperties} onClick={onOpen}>
        {body}
      </button>
    )
  }
  return (
    <div className="la-finding rounded-lg" style={{ '--tone': tone } as CSSProperties}>
      <button type="button" className="flex w-full cursor-pointer items-start gap-2.5 p-3 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {body}
        <DIcon name="chevron" size={12} className={`text-subtle mt-1.5 transition-transform ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="border-edge grid gap-2 border-t px-3 pt-2.5 pb-3">
          <p className="text-content text-xs leading-relaxed">
            <b className="text-accent-fg mr-1">{t('la.recLabel')}</b>
            {findingRec(t, finding)}
          </p>
          {finding.commands.map((c, i) => (
            <CommandBlock key={i} cmd={c} finding={finding} index={i} />
          ))}
        </div>
      )}
    </div>
  )
}

/** Phần báo cáo không chạy được: nói nguyên nhân bằng câu, kèm chi tiết thô từ server. */
export function ProblemBanner({ label, part }: { readonly label: string; readonly part: LogPartResult<unknown> }) {
  const t = useT()
  if (part.ok) return null
  return (
    <div className="la-problem mb-3 flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-xs">
      <span aria-hidden>⚠</span>
      <div className="min-w-0 flex-1">
        <p className="text-content font-semibold">
          {label}: {t(PROBLEM_KEY[part.problem])}
        </p>
        {part.detail && <pre className="text-muted mt-1 font-mono text-[11px] whitespace-pre-wrap">{part.detail}</pre>}
      </div>
    </div>
  )
}

/** "Đã đọc 3 file · 19.873 dòng" + danh sách file khi rê chuột. File không đọc được nói rõ. */
export function FilesNote({ files, lines }: { readonly files: LogFileRead[]; readonly lines: number }) {
  const t = useT()
  const read = files.filter((f) => f.lines >= 0)
  const denied = files.filter((f) => f.lines === -1)
  const tip = files.map((f) => `${f.path} — ${f.lines === -1 ? t('la.file.denied') : t('la.file.lines', { n: fmtN(f.lines) })}`).join('\n')
  return (
    <span className="text-subtle inline-flex items-center gap-1.5 text-[11px]" title={tip}>
      <DIcon name="file" size={12} />
      {t('la.filesRead', { files: read.length, lines: fmtN(lines) })}
      {denied.length > 0 && <span className="text-warning">· {t('la.filesDenied', { n: denied.length })}</span>}
    </span>
  )
}

export interface Column<T> {
  key: string
  label: string
  className?: string
  render: (row: T, index: number) => ReactNode
}

/** Bảng gọn cho các danh sách top. */
export function MiniTable<T>({ rows, columns, empty }: { readonly rows: T[]; readonly columns: Column<T>[]; readonly empty: string }) {
  if (rows.length === 0) return <p className="text-subtle py-6 text-center text-xs">{empty}</p>
  return (
    <div className="overflow-x-auto">
      <table className="w-full table-fixed text-xs">
        <thead>
          <tr className="text-subtle border-edge border-b text-left text-[10.5px] uppercase">
            {columns.map((c) => (
              <th key={c.key} className={`px-2 py-1.5 font-medium ${c.className ?? ''}`}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-edge hover:bg-hover border-b last:border-b-0">
              {columns.map((c) => (
                <td key={c.key} className={`text-content px-2 py-1.5 align-middle ${c.className ?? ''}`}>
                  {c.render(r, i)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Nguồn đã tích mà server không thấy file nào khớp — nói ra, đừng để user tưởng đã đọc. */
export function MissingSources({ label, sources }: { readonly label: string; readonly sources: readonly LogSourceBase[] }) {
  const t = useT()
  const missing = sources.filter((x) => x.found === 0)
  if (missing.length === 0) return null
  return (
    <div className="la-problem mb-3 flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-xs">
      <span aria-hidden>⚠</span>
      <div className="min-w-0 flex-1">
        <p className="text-content font-semibold">{t('la.src.missing', { label, n: missing.length })}</p>
        <p className="text-muted mt-1 font-mono text-[11px] break-all">{missing.map((x) => x.path).join('  ·  ')}</p>
        {missing.some((x) => x.dirs > 0) && <p className="text-muted mt-1 text-[11px] leading-relaxed">{t('la.src.isDir')}</p>}
      </div>
    </div>
  )
}

/** Tên file + đường dẫn mờ + nhãn Tomcat, dùng trong bảng "Theo file". */
function SourceName({ path }: { readonly path: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={path}>
      <span className="text-content truncate font-mono text-[11.5px]">{logSourceLabel(path)}</span>
      {isTomcatLog(path) && <span className="la-src-tag shrink-0 rounded px-1.5 text-[10px]">Tomcat</span>}
    </span>
  )
}

/** Bảng "Theo file" của access log: mỗi nguồn bao nhiêu request, lỗi, so với kỳ trước. */
export function AccessSourcesTable({ sources }: { readonly sources: readonly AccessSource[] }) {
  const t = useT()
  return (
    <MiniTable
      rows={[...sources]}
      empty={t('la.empty')}
      columns={[
        { key: 'file', label: t('la.col.file'), render: (r) => <SourceName path={r.path} /> },
        { key: 'req', label: t('la.col.requests'), className: 'w-24 text-right tabular-nums', render: (r) => (r.found === 0 ? <span className="text-warning">{t('la.src.notFound')}</span> : fmtN(r.total)) },
        { key: 'prev', label: t('la.col.vsPrev'), className: 'w-20 text-right tabular-nums text-muted', render: (r) => (r.found === 0 ? '' : fmtDelta(deltaPct(r.total, r.prevTotal))) },
        { key: 'c4', label: '4xx', className: 'w-16 text-right tabular-nums', render: (r) => fmtPct(r.c4, r.total, 1) },
        { key: 'c5', label: '5xx', className: 'w-16 text-right tabular-nums', render: (r) => <span className={r.total > 0 && r.c5 / r.total >= 0.01 ? 'text-danger' : ''}>{fmtPct(r.c5, r.total, 2)}</span> },
        { key: 'bytes', label: t('la.col.bytes'), className: 'w-20 text-right tabular-nums text-muted', render: (r) => fmtBytes(r.bytes) }
      ]}
    />
  )
}

/** Bảng "Theo file" của error log. */
export function ErrorSourcesTable({ sources }: { readonly sources: readonly ErrorSource[] }) {
  const t = useT()
  return (
    <MiniTable
      rows={[...sources]}
      empty={t('la.empty')}
      columns={[
        { key: 'file', label: t('la.col.file'), render: (r) => <SourceName path={r.path} /> },
        { key: 'crit', label: t('la.level.crit'), className: 'w-24 text-right tabular-nums', render: (r) => (r.found === 0 ? <span className="text-warning">{t('la.src.notFound')}</span> : <span className={r.crit > 0 ? 'text-danger' : ''}>{fmtN(r.crit)}</span>) },
        { key: 'error', label: t('la.level.error'), className: 'w-16 text-right tabular-nums', render: (r) => (r.found === 0 ? '' : fmtN(r.error)) },
        { key: 'warn', label: t('la.level.warn'), className: 'w-16 text-right tabular-nums', render: (r) => (r.found === 0 ? '' : fmtN(r.warn)) },
        { key: 'prev', label: t('la.col.prevBad'), className: 'w-24 text-right tabular-nums text-muted', render: (r) => (r.found === 0 ? '' : fmtN(r.prevBad)) }
      ]}
    />
  )
}
