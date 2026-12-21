import { useEffect, useRef, useState } from 'react'
import {
  SEVERITY_LEVELS,
  fleetRisk,
  keyPackages,
  patchTone,
  summarizeFleet,
  summarizeUpdates,
  type CveInfoDto,
  type HostUpdatesDto,
  type PackageUpdateDto,
  type PatchSeverityDto,
  type PatchTone,
  type UpdateGroup
} from '@infra/shared'
import { Button, ModalOrPanel } from './ui'
import { OpenInTabButton } from './OpenInTabButton'
import { useDataStore } from '../stores/data'
import { useT, type I18nKey } from '../i18n'

/** Quét mấy host cùng lúc. Quá nhiều kết nối song song thì gate/bastion nghẹt. */
const CONCURRENCY = 4

type TFunc = ReturnType<typeof useT>

/** Bảng tra tường minh thay vì ghép chuỗi khoá: ghép thì đổi tên nhóm là mất dịch mà build vẫn xanh. */
const GROUP_KEY: Record<UpdateGroup, I18nKey> = {
  kernel: 'pkg.group.kernel',
  core: 'pkg.group.core',
  web: 'pkg.group.web',
  db: 'pkg.group.db',
  runtime: 'pkg.group.runtime',
  other: 'pkg.group.other'
}

/** Nhóm nào đáng lo thì tô theo mức đó — mắt tìm màu trước khi đọc chữ. */
const GROUP_TINT: Record<UpdateGroup, string> = {
  kernel: 'border-danger/40 bg-danger/10 text-danger',
  core: 'border-warning/40 bg-warning/10 text-warning',
  web: 'border-edge bg-hover text-content',
  db: 'border-edge bg-hover text-content',
  runtime: 'border-edge bg-hover text-content',
  other: 'border-edge bg-hover text-subtle'
}

type SeverityLevel = PatchSeverityDto | 'unknown'

const SEVERITY_KEY: Record<SeverityLevel, I18nKey> = {
  critical: 'pkg.sev.critical',
  important: 'pkg.sev.important',
  moderate: 'pkg.sev.moderate',
  low: 'pkg.sev.low',
  unknown: 'pkg.sev.unknown'
}

/** Mức độ đi kèm CHỮ (không chỉ màu): Critical đặc đỏ, Important viền đỏ, Moderate vàng, Low/chưa rõ xám. */
const SEVERITY_TINT: Record<SeverityLevel, string> = {
  critical: 'border-danger bg-danger text-white font-semibold',
  important: 'border-danger/50 bg-danger/10 text-danger',
  moderate: 'border-warning/50 bg-warning/10 text-warning',
  low: 'border-edge bg-hover text-muted',
  unknown: 'border-edge bg-hover text-subtle'
}

/** Hiện tối đa bấy nhiêu mã CVE trên một dòng gói; phần còn lại gói vào "+n CVE" (tooltip có đủ). */
const CVES_INLINE = 6

/** Một dòng gói bảo mật: tên, bản mới, các mã CVE. Tooltip trên tên có mã advisory. */
function SecurityRow({ u, t }: { u: PackageUpdateDto; t: TFunc }) {
  const cves = u.cves ?? []
  const shown = cves.slice(0, CVES_INLINE)
  return (
    <div className="flex gap-2 py-px font-mono text-[10px] leading-relaxed" data-pkg={u.name}>
      <span className="text-content w-44 shrink-0 truncate" title={[u.name, u.candidate, ...(u.advisories ?? [])].join('\n')}>
        {u.name}
      </span>
      <span className="text-subtle min-w-0 flex-1 break-all" title={cves.length > CVES_INLINE ? cves.join(' ') : undefined}>
        {shown.join('  ')}
        {cves.length > CVES_INLINE && <span className="text-muted">{'  '}{t('pkg.moreCves', { n: cves.length - CVES_INLINE })}</span>}
        {cves.length === 0 && (u.advisories ?? []).join('  ')}
      </span>
    </div>
  )
}

/** Ô đếm của "Tóm tắt rủi ro": nhẹ hơn nhãn mức độ vì chữ số to đã đủ nổi. */
const RISK_BOX: Record<SeverityLevel, string> = {
  critical: 'border-danger bg-danger/15 text-danger',
  important: 'border-danger/50 bg-danger/5 text-danger',
  moderate: 'border-warning/50 bg-warning/5 text-warning',
  low: 'border-edge bg-hover text-muted',
  unknown: 'border-edge bg-hover text-subtle'
}

/** Bản vá của dnf có epoch (`1:3.0.7-27.el9`), bản đang cài của `rpm -qa` thì không — bỏ cho dễ so. */
const noEpoch = (v: string): string => v.replace(/^\d+:/, '')

/** Bảng lỗ hổng mặc định hiện bấy nhiêu dòng; phần còn lại sau nút "Xem tất cả". */
const VULNS_INLINE = 5

function SeverityBadge({ level, t }: { level: SeverityLevel; t: TFunc }) {
  return <span className={`inline-block rounded border px-1.5 py-px text-[10px] whitespace-nowrap ${SEVERITY_TINT[level]}`}>{t(SEVERITY_KEY[level])}</span>
}

/**
 * Gói cốt lõi đang có lỗ hổng: tên · bản đang cài (đỏ) → bản vá (xanh). Đây là câu "máy này
 * đang chạy cái gì dễ bị tấn công" — bản đang cài chỉ có khi máy cho biết (`rpm -qa` / apt).
 */
function KeyPackageChip({ u, t }: { u: PackageUpdateDto; t: TFunc }) {
  return (
    <span
      className="border-edge bg-hover inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px]"
      title={[u.name, u.current ? `${u.current} (${t('pkg.vulnerable')})` : null, `→ ${noEpoch(u.candidate)}`, ...(u.cves ?? [])].filter(Boolean).join('\n')}
      data-key-pkg={u.name}
    >
      <span className="text-content font-sans font-medium">{u.name}</span>
      {u.current && <span className="text-danger truncate">{u.current}</span>}
      <span className="text-subtle">→</span>
      <span className="text-success truncate">{noEpoch(u.candidate)}</span>
    </span>
  )
}

/**
 * Bảng lỗ hổng của một máy, mỗi dòng một mã CVE: mức độ, gói, bản đang cài, bản vá, mô tả.
 *
 * Mô tả đọc RIÊNG (`updateinfo info`, dài vài KB mỗi advisory) và chỉ khi được yêu cầu — quét
 * cả fleet mà kéo theo thì chậm. Quét một máy thì tự đọc luôn (`autoLoad`). Mã CVE mở NVD trong
 * trình duyệt (main chặn cửa sổ mới, chuyển link ra trình duyệt mặc định).
 */
function VulnTable({ row, t, autoLoad }: { row: HostUpdatesDto; t: TFunc; autoLoad: boolean }) {
  const vulns = row.vulns ?? []
  const [all, setAll] = useState(false)
  const [info, setInfo] = useState<CveInfoDto | null>(null)
  const [loading, setLoading] = useState(false)
  const current = new Map(row.updates.map((u) => [u.name, u.current]))

  const load = async (): Promise<void> => {
    if (loading || info) return
    setLoading(true)
    try {
      // Preload cũ (pnpm dev chưa khởi động lại) chưa có hàm này — báo rõ thay vì ném lỗi trắng
      if (typeof window.infra.diag.cveInfo !== 'function') throw new Error('restart the app to load the new preload')
      setInfo(await window.infra.diag.cveInfo(row.hostId, row.manager))
    } catch (err) {
      setInfo({ descriptions: {}, error: err instanceof Error ? err.message : String(err) })
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    if (autoLoad) void load()
    // Chỉ một lần lúc hiện bảng; `load` tự chặn lặp
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLoad])

  if (vulns.length === 0) return null
  const shown = all ? vulns : vulns.slice(0, VULNS_INLINE)
  const cell = 'overflow-hidden px-1.5 py-1 text-ellipsis whitespace-nowrap'
  return (
    <div className="border-edge mt-2 rounded border" data-vuln-table>
      <div className="border-edge flex flex-wrap items-center gap-2 border-b px-2 py-1.5">
        <span className="text-content text-[11px] font-semibold">{t('pkg.vulnTitle', { n: vulns.length })}</span>
        <span className="flex-1" />
        {loading ? (
          <span className="text-subtle animate-pulse text-[10px]">{t('pkg.loadingDesc')}</span>
        ) : info?.error ? (
          <span className="text-danger max-w-72 truncate text-[10px]" title={info.error}>
            {t('pkg.descError', { msg: info.error })}
          </span>
        ) : info?.truncated ? (
          <span className="text-warning text-[10px]">{t('pkg.descTruncated')}</span>
        ) : (
          !info && (
            <button type="button" className="text-accent hover:text-content text-[10px]" title={t('pkg.descHint')} onClick={() => void load()}>
              {t('pkg.loadDesc')}
            </button>
          )
        )}
      </div>
      <table className="w-full table-fixed text-[10px]">
        <colgroup>
          <col className="w-[15%]" />
          <col className="w-[11%]" />
          <col className="w-[13%]" />
          <col className="w-[12%]" />
          <col className="w-[12%]" />
          <col />
        </colgroup>
        <thead>
          <tr className="text-subtle text-left">
            <th className={`${cell} font-medium`}>{t('pkg.col.cve')}</th>
            <th className={`${cell} font-medium`}>{t('pkg.col.severity')}</th>
            <th className={`${cell} font-medium`}>{t('pkg.col.package')}</th>
            <th className={`${cell} font-medium`}>{t('pkg.col.current')}</th>
            <th className={`${cell} font-medium`}>{t('pkg.col.fixed')}</th>
            <th className={`${cell} font-medium`}>{t('pkg.col.desc')}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((v) => {
            const first = v.packages[0]
            const cur = first ? current.get(first.name) : null
            const desc = info?.descriptions[v.id]
            return (
              <tr key={v.id} className="border-edge border-t" data-cve={v.id}>
                <td className={cell}>
                  <a
                    href={`https://nvd.nist.gov/vuln/detail/${encodeURIComponent(v.id)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-accent font-mono hover:underline"
                    title={t('pkg.openCve', { id: v.id })}
                  >
                    {v.id} ↗
                  </a>
                </td>
                <td className={cell}>
                  <SeverityBadge level={v.severity ?? 'unknown'} t={t} />
                </td>
                <td className={`${cell} text-content font-mono`} title={v.packages.map((p) => p.name).join('\n')}>
                  {first?.name ?? '—'}
                  {v.packages.length > 1 && <span className="text-subtle"> +{v.packages.length - 1}</span>}
                </td>
                <td className={`${cell} text-danger font-mono`} title={cur ?? undefined}>
                  {cur ?? '—'}
                </td>
                <td className={`${cell} text-success font-mono`} title={first?.fixed}>
                  {first?.fixed ?? '—'}
                </td>
                <td className={`${cell} text-muted`} title={desc}>
                  {desc ?? (loading ? '…' : '—')}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {vulns.length > VULNS_INLINE && (
        <button type="button" className="text-accent hover:text-content border-edge w-full border-t px-2 py-1 text-left text-[10px]" onClick={() => setAll((x) => !x)}>
          {all ? t('pkg.fewerCves') : t('pkg.viewAllCves', { n: vulns.length })}
        </button>
      )}
    </div>
  )
}

/** Ô của một máy trên lưới fleet: màu đi theo mức đáng lo, cùng thang với thẻ chi tiết. */
const TILE_CLASS: Record<PatchTone, string> = {
  error: 'border-danger/70 border-dashed bg-danger/5',
  security: 'border-danger bg-danger/15',
  reboot: 'border-warning/70 bg-warning/10',
  pending: 'border-edge-strong bg-hover',
  clean: 'border-success/50 bg-success/10'
}
const TILE_NUMBER: Record<PatchTone, string> = {
  error: 'text-danger',
  security: 'text-danger',
  reboot: 'text-warning',
  pending: 'text-content',
  clean: 'text-success'
}

/**
 * Một máy trong kết quả quét, trả lời theo thứ tự: *có gấp không*, *có phải khởi động lại
 * không*, *đợt này đụng vào cái gì* — rồi mới tới danh sách tên gói, và danh sách đó **mặc
 * định gấp lại**.
 *
 * Trước đây thẻ này in thẳng 12 tên gói đầu tiên rồi "+423". Với một máy 435 gói thì đó là một
 * bức tường tên không trả lời được câu hỏi nào cả — người đọc vẫn phải tự SSH vào để hiểu.
 */
function HostResultCard({
  row,
  label,
  t,
  focused,
  cardRef,
  autoLoadInfo
}: {
  row: HostUpdatesDto
  label: string
  t: TFunc
  focused: boolean
  cardRef: (el: HTMLDivElement | null) => void
  /** Quét đúng một máy → tự đọc mô tả CVE (một lượt SSH); nhiều máy thì để người dùng bấm. */
  autoLoadInfo: boolean
}) {
  const [open, setOpen] = useState(false)
  const s = summarizeUpdates(row.updates)
  const securityUpdates = row.updates.filter((u) => u.security)
  const security = securityUpdates.map((u) => u.name)
  // Có mức độ / CVE thật (dnf/yum) hay máy chỉ nói "gói bảo mật" (apt)
  const rated = securityUpdates.some((u) => u.severity || (u.cves?.length ?? 0) > 0 || (u.advisories?.length ?? 0) > 0)
  const levels = SEVERITY_LEVELS.filter((l) => s.bySeverity[l] > 0)
  const keys = keyPackages(row.updates)

  return (
    <div ref={cardRef} className={`bg-input mb-1.5 rounded border px-3 py-2 ${focused ? 'border-accent' : 'border-edge'}`} data-host-card>
      <div className="flex items-center gap-2">
        <span className="text-content min-w-0 flex-1 truncate text-xs font-medium">{label}</span>
        {row.os && (
          <span className="border-edge bg-hover text-muted max-w-48 shrink-0 truncate rounded border px-1.5 py-0.5 text-[10px]" title={row.os}>
            {row.os}
          </span>
        )}
        <span className="text-subtle shrink-0 font-mono text-[10px]">{row.manager}</span>
        {s.security > 0 && (
          <span className="border-danger/50 bg-danger/10 text-danger shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium">
            {t('pkg.security', { n: s.security })}
          </span>
        )}
        {s.cves > 0 && <span className="text-subtle shrink-0 text-[10px]">{t('pkg.cves', { n: s.cves })}</span>}
        <span className="text-subtle shrink-0 text-[11px]">{t('pkg.count', { n: s.total })}</span>
      </div>

      {row.error ? (
        <div className="text-danger mt-1 text-[11px] leading-relaxed">{row.error}</div>
      ) : s.total === 0 ? (
        <div className="text-success mt-1 text-[11px]">{t('pkg.upToDate')}</div>
      ) : (
        <>
          {/* Câu kết luận bằng lời — thứ duy nhất phải đọc nếu chỉ có hai giây */}
          <div className={`mt-1 text-[11px] leading-relaxed ${s.security > 0 ? 'text-danger' : 'text-muted'}`}>
            {s.bySeverity.critical > 0 ? (
              <span className="font-semibold">{t('pkg.verdictCritical', { n: s.bySeverity.critical, total: s.security })}</span>
            ) : s.security > 0 ? (
              t('pkg.verdictSecurity', { n: s.security })
            ) : (
              t('pkg.verdictNormal')
            )}
          </div>
          {/* Gói bảo mật theo mức độ của nhà phân phối — câu hỏi "gấp tới đâu" trước câu "đụng vào gì" */}
          {s.security > 0 &&
            (rated ? (
              <div className="mt-1.5 flex flex-wrap gap-1" data-severity-row>
                {levels.map((l) => (
                  <span key={l} className={`rounded border px-1.5 py-0.5 text-[10px] ${SEVERITY_TINT[l]}`}>
                    {t(SEVERITY_KEY[l])} {s.bySeverity[l]}
                  </span>
                ))}
              </div>
            ) : (
              <div className="text-subtle mt-0.5 text-[10px] leading-relaxed">{t('pkg.noSeverity')}</div>
            ))}
          {s.needsReboot && <div className="text-warning mt-0.5 text-[11px] leading-relaxed">⚠ {t('pkg.rebootWhy')}</div>}

          {/* Gói cốt lõi (kernel, glibc, openssl…) đang có lỗ hổng: bản đang chạy → bản vá */}
          {keys.length > 0 && (
            <div className="mt-1.5" data-key-pkgs>
              <div className="text-subtle mb-0.5 flex items-center gap-2 text-[10px]">
                <span className="text-muted font-medium">{t('pkg.keyPkgs')}</span>
                <span className="text-danger">● {t('pkg.vulnerable')}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {keys.map((u) => (
                  <KeyPackageChip key={u.name} u={u} t={t} />
                ))}
              </div>
            </div>
          )}

          {/* "Đợt này đụng vào cái gì" — sáu con số thay cho 435 cái tên */}
          <div className="mt-1.5 flex flex-wrap gap-1">
            {s.groups.map((g) => (
              <span key={g.group} className={`rounded border px-1.5 py-0.5 text-[10px] ${GROUP_TINT[g.group]}`}>
                {t(GROUP_KEY[g.group])} {g.names.length}
              </span>
            ))}
          </div>

          <VulnTable row={row} t={t} autoLoad={autoLoadInfo} />

          <button
            type="button"
            className="text-accent hover:text-content mt-1.5 text-[11px]"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? t('pkg.hideDetails') : t('pkg.showDetails', { n: s.total })}
          </button>

          {open && (
            <div className="border-edge mt-1.5 space-y-1.5 border-t pt-1.5">
              {/* Gói bảo mật tách riêng lên đầu: đó là danh sách người ta thật sự cần chép ra */}
              {security.length > 0 &&
                (rated ? (
                  // Có mức độ / CVE: chia theo mức, mỗi gói một dòng kèm mã CVE (main đã xếp Critical trước)
                  <div className="space-y-1">
                    {levels.map((l) => {
                      const rows = securityUpdates.filter((u) => (u.severity ?? 'unknown') === l)
                      return (
                        <div key={l}>
                          <div className="mb-0.5 flex items-center gap-1.5 text-[10px] font-medium">
                            <span className={`rounded border px-1.5 py-px ${SEVERITY_TINT[l]}`}>{t(SEVERITY_KEY[l])}</span>
                            <span className="text-muted">
                              {t('pkg.securityGroup')} ({rows.length})
                            </span>
                          </div>
                          {rows.map((u) => (
                            <SecurityRow key={u.name} u={u} t={t} />
                          ))}
                        </div>
                      )
                    })}
                    <p className="text-subtle text-[10px] leading-relaxed">{t('pkg.cveNote')}</p>
                  </div>
                ) : (
                  <div>
                    <div className="text-danger text-[10px] font-medium">
                      {t('pkg.securityGroup')} ({security.length})
                    </div>
                    <div className="text-danger/90 font-mono text-[10px] leading-relaxed break-all">{security.join('  ')}</div>
                  </div>
                ))}
              {s.groups.map((g) => (
                <div key={g.group}>
                  <div className="text-muted text-[10px] font-medium">
                    {t(GROUP_KEY[g.group])} ({g.names.length})
                  </div>
                  <div className="text-subtle font-mono text-[10px] leading-relaxed break-all">{g.names.join('  ')}</div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/**
 * F37 — "máy nào cần vá gì", quét cả fleet.
 *
 * Câu hỏi này hiện phải SSH vào từng máy gõ tay nên với vài chục host thì thực tế không ai
 * hỏi. Ở đây tick host rồi quét một lượt, ra bảng đọc được.
 *
 * ⚠️ CHỈ ĐỌC — cố ý không có nút "vá tất cả": vá là việc phải có mặt mà xem, và một nút chạy
 * `apt upgrade` trên cả fleet là thứ chỉ cần bấm nhầm một lần.
 */
export function PackageUpdatesModal({ onClose, embedded }: { onClose?: () => void; embedded?: boolean }) {
  const t = useT()
  const hosts = useDataStore((s) => s.hosts).filter((h) => h.protocol === 'ssh')
  /**
   * Bắt đầu bằng KHÔNG chọn máy nào. Tick sẵn cả fleet nghĩa là một cú bấm vô ý mở kết nối SSH
   * tới mọi máy trong danh sách — đọc thì vô hại, nhưng vẫn là hàng chục phiên đăng nhập không
   * ai yêu cầu, và trên fleet lớn thì mất vài phút mới dừng lại được.
   */
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [results, setResults] = useState<HostUpdatesDto[]>([])
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(0)
  /** Máy vừa bấm trên lưới ô — thẻ chi tiết của nó được viền nổi. */
  const [focusId, setFocusId] = useState<string | null>(null)
  const cards = useRef(new Map<string, HTMLDivElement>())

  const toggle = (id: string): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const scan = async (): Promise<void> => {
    const ids = hosts.filter((h) => selected.has(h.id)).map((h) => h.id)
    if (ids.length === 0) return
    setBusy(true)
    setResults([])
    setDone(0)
    const collected: HostUpdatesDto[] = []
    // Chạy theo lô thay vì Promise.all cả loạt: một fleet 30 máy mở 30 kết nối cùng lúc
    // qua cùng một gate là cách chắc chắn để bị nghẽn hoặc bị chặn
    for (let i = 0; i < ids.length; i += CONCURRENCY) {
      const batch = await Promise.all(
        ids.slice(i, i + CONCURRENCY).map(async (hostId) => {
          try {
            const r = await window.infra.diag.updates(hostId)
            // Main cũ (pnpm dev HMR) chưa gửi giờ quét → lấy giờ nhận
            return { ...r, scannedAt: r.scannedAt ?? Date.now() }
          } catch (err) {
            return {
              hostId,
              manager: 'unknown' as const,
              updates: [],
              error: err instanceof Error ? err.message : String(err)
            }
          }
        })
      )
      collected.push(...batch)
      setResults([...collected])
      setDone(collected.length)
    }
    setBusy(false)
  }

  const labelOf = (hostId: string): string => hosts.find((h) => h.id === hostId)?.label ?? hostId
  // Máy có bản vá bảo mật lên đầu, rồi tới máy nhiều bản cập nhật nhất
  const critOf = (r: HostUpdatesDto): number => r.updates.filter((u) => u.security && u.severity === 'critical').length
  const ordered = [...results].sort((a, b) => {
    const secA = a.updates.filter((u) => u.security).length
    const secB = b.updates.filter((u) => u.security).length
    return critOf(b) - critOf(a) || secB - secA || b.updates.length - a.updates.length || labelOf(a.hostId).localeCompare(labelOf(b.hostId))
  })
  const fleet = summarizeFleet(results)
  const risk = fleetRisk(results)
  // "Chưa rõ mức" chỉ thêm cột khi thật sự có — apt luôn rơi vào đây
  const riskLevels = SEVERITY_LEVELS.filter((l) => l !== 'unknown' || risk.bySeverity.unknown > 0)
  const lastScan = results.reduce((m, r) => Math.max(m, r.scannedAt ?? 0), 0)
  const scannedIds = new Set(results.map((r) => r.hostId))
  const waiting = hosts.filter((h) => selected.has(h.id) && !scannedIds.has(h.id))
  const pickTile = (hostId: string): void => {
    setFocusId(hostId)
    cards.current.get(hostId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }

  return (
    <ModalOrPanel
      embedded={embedded}
      title={t('pkg.title')}
      onClose={onClose}
      headerExtra={embedded ? undefined : <OpenInTabButton kind="pkg-updates" onDone={onClose} />}
    >
      {/* Quét cả fleet mất vài phút — trong tab thì dùng hết chiều rộng cho danh sách kết quả */}
      <div className={embedded ? 'w-full' : 'w-[880px] max-w-full'}>
        <p className="text-muted mb-2 text-xs leading-relaxed">{t('pkg.desc')}</p>

        {results.length === 0 ? (
          <>
            <div className="ui-well border-edge bg-input mb-2 max-h-64 overflow-y-auto rounded border p-2">
              {hosts.map((h) => (
                <label key={h.id} className="hover:bg-hover flex items-center gap-2 rounded px-2 py-1 text-xs select-none">
                  <input type="checkbox" checked={selected.has(h.id)} onChange={() => toggle(h.id)} />
                  <span className="text-content truncate">{h.label}</span>
                  <span className="text-subtle truncate font-mono text-[10px]">{h.hostname}</span>
                </label>
              ))}
              {hosts.length === 0 && <p className="text-subtle py-4 text-center text-xs">{t('pkg.noHosts')}</p>}
            </div>
            <div className="flex items-center justify-between gap-2">
              {/* Chọn cả fleet vẫn làm được, nhưng phải là một hành động CÓ Ý */}
              <div className="flex gap-2">
                <Button
                  type="button"
                  className="!px-2 !py-1 !text-xs"
                  disabled={busy || hosts.length === 0}
                  onClick={() => setSelected(new Set(hosts.map((h) => h.id)))}
                >
                  {t('pkg.selectAll', { n: hosts.length })}
                </Button>
                <Button
                  type="button"
                  className="!px-2 !py-1 !text-xs"
                  disabled={busy || selected.size === 0}
                  onClick={() => setSelected(new Set())}
                >
                  {t('pkg.selectNone')}
                </Button>
              </div>
              <Button variant="primary" disabled={busy || selected.size === 0} onClick={() => void scan()}>
                {busy
                  ? t('pkg.scanning', { done, total: selected.size })
                  : selected.size === 0
                    ? t('pkg.pickHosts')
                    : t('pkg.scan', { n: selected.size })}
              </Button>
            </div>
          </>
        ) : (
          <>
            {/* Tình hình cả fleet ĐẶT TRƯỚC danh sách máy: câu hỏi đầu tiên là "có gấp không",
                câu "máy nào" chỉ đến sau đó */}
            <div className="border-edge bg-hover mb-2 rounded border px-3 py-2" data-fleet-band>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <div className="text-content min-w-0 flex-1 text-xs font-medium">
                  {t('pkg.fleetLine', { scanned: fleet.scanned, need: fleet.needPatch, clean: fleet.clean })}
                  {fleet.failed > 0 && <span className="text-danger"> · {t('pkg.fleetFailed', { n: fleet.failed })}</span>}
                </div>
                {risk.basis === 'cve' && risk.total > 0 && (
                  <span className="border-danger/50 bg-danger/10 text-danger shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium">
                    {t('pkg.cves', { n: risk.total })}
                  </span>
                )}
                {fleet.securityPackages > 0 && (
                  <span className="border-edge bg-input text-content shrink-0 rounded border px-1.5 py-0.5 text-[10px]">
                    {t('pkg.security', { n: fleet.securityPackages })}
                  </span>
                )}
                {lastScan > 0 && <span className="text-subtle shrink-0 text-[10px]">{t('pkg.lastScan', { time: new Date(lastScan).toLocaleString() })}</span>}
              </div>
              {fleet.criticalHosts > 0 && (
                <div className="text-danger mt-1 text-[11px] leading-relaxed font-semibold">{t('pkg.fleetCritical', { n: fleet.criticalHosts })}</div>
              )}
              {fleet.securityHosts > 0 && (
                <div className="text-danger mt-1 text-[11px] leading-relaxed">
                  {t('pkg.fleetSecurity', { hosts: fleet.securityHosts, pkgs: fleet.securityPackages })}
                </div>
              )}
              {fleet.rebootHosts > 0 && (
                <div className="text-warning mt-0.5 text-[11px] leading-relaxed">
                  {t('pkg.fleetReboot', { n: fleet.rebootHosts })}
                </div>
              )}
              {fleet.securityHosts === 0 && fleet.needPatch > 0 && (
                <div className="text-muted mt-1 text-[11px] leading-relaxed">{t('pkg.fleetNoSecurity')}</div>
              )}
            </div>

            {/* Hai con số đầu tiên phải nhìn: bao nhiêu gói phải vá, và các lỗ hổng gấp tới đâu */}
            {fleet.scanned > fleet.failed && (
              <div className="mb-2 grid grid-cols-[minmax(130px,1fr)_3fr] gap-2" data-risk-row>
                <div className="border-edge bg-input rounded border px-3 py-2">
                  <div className="text-muted text-[11px] font-medium">{t('pkg.needTile')}</div>
                  <div className={`text-2xl leading-8 font-semibold tabular-nums ${fleet.packages > 0 ? 'text-content' : 'text-success'}`}>
                    {fleet.packages}
                  </div>
                  <div className="text-subtle text-[10px]">{t('pkg.packagesOn', { hosts: fleet.needPatch })}</div>
                </div>
                <div className="border-edge bg-input rounded border px-3 py-2">
                  <div className="text-muted mb-1 text-[11px] font-medium">{t('pkg.riskTitle')}</div>
                  <div className={`grid gap-1.5 ${riskLevels.length === 5 ? 'grid-cols-5' : 'grid-cols-4'}`}>
                    {riskLevels.map((l) => (
                      <div key={l} className={`rounded border px-2 py-1 ${RISK_BOX[l]}`} data-risk={l}>
                        <div className="text-lg leading-6 font-semibold tabular-nums">{risk.bySeverity[l]}</div>
                        <div className="truncate text-[10px]">{t(SEVERITY_KEY[l])}</div>
                      </div>
                    ))}
                  </div>
                  <div className="text-subtle mt-1 text-[10px] leading-relaxed">{t(risk.basis === 'cve' ? 'pkg.riskByCve' : 'pkg.riskByPkg')}</div>
                </div>
              </div>
            )}

            {/* Cả fleet trong một cái nhìn: mỗi máy một ô, màu = mức đáng lo. Bấm ô để tới thẻ chi tiết.
                Quét đúng một máy thì lưới này chỉ lặp lại thẻ bên dưới → ẩn. */}
            <div className={`mb-2 grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-1.5 ${ordered.length === 1 && !busy ? 'hidden' : ''}`}>
              {ordered.map((row) => {
                const tone = patchTone(row)
                const security = row.updates.filter((u) => u.security).length
                return (
                  <button
                    key={row.hostId}
                    type="button"
                    title={row.error ?? t('pkg.gridHint')}
                    onClick={() => pickTile(row.hostId)}
                    className={`cursor-pointer rounded-md border px-2 py-1.5 text-left hover:brightness-110 ${TILE_CLASS[tone]} ${
                      focusId === row.hostId ? 'ring-accent-fg ring-1' : ''
                    }`}
                  >
                    <div className="text-content truncate text-[11px] font-medium">{labelOf(row.hostId)}</div>
                    <div className="flex items-baseline gap-1.5">
                      <span className={`text-lg leading-6 font-semibold tabular-nums ${TILE_NUMBER[tone]}`}>
                        {tone === 'error' ? '✕' : tone === 'clean' ? '✓' : row.updates.length}
                      </span>
                      <span className={`min-w-0 truncate text-[10px] ${TILE_NUMBER[tone]}`}>
                        {tone === 'error'
                          ? t('pkg.tileError')
                          : tone === 'clean'
                            ? t('pkg.tileClean')
                            : tone === 'security'
                              ? critOf(row) > 0
                                ? `${t('pkg.sev.critical')} ${critOf(row)}`
                                : t('pkg.security', { n: security })
                              : tone === 'reboot'
                                ? t('pkg.tileReboot')
                                : t('pkg.tilePending')}
                      </span>
                    </div>
                  </button>
                )
              })}
              {/* Máy đã chọn mà chưa tới lượt quét: vẫn có ô, để biết còn bao nhiêu máy nữa */}
              {busy &&
                waiting.map((h) => (
                  <div key={h.id} className="border-edge animate-pulse rounded-md border border-dashed px-2 py-1.5">
                    <div className="text-muted truncate text-[11px] font-medium">{h.label}</div>
                    <div className="text-subtle text-[10px] leading-6">{t('pkg.tileWaiting')}</div>
                  </div>
                ))}
            </div>

            <div className={`mb-2 ${embedded ? '' : 'max-h-[60vh] overflow-y-auto'}`}>
              {ordered.map((row) => (
                <HostResultCard
                  key={row.hostId}
                  row={row}
                  label={labelOf(row.hostId)}
                  t={t}
                  focused={focusId === row.hostId}
                  autoLoadInfo={ordered.length === 1 && !busy}
                  cardRef={(el) => {
                    if (el) cards.current.set(row.hostId, el)
                    else cards.current.delete(row.hostId)
                  }}
                />
              ))}
            </div>
            <div className="flex justify-between">
              <Button type="button" onClick={() => setResults([])}>
                {t('pkg.back')}
              </Button>
              <Button variant="primary" disabled={busy} onClick={() => void scan()}>
                {busy ? t('pkg.scanning', { done, total: selected.size }) : t('pkg.rescan')}
              </Button>
            </div>
          </>
        )}
      </div>
    </ModalOrPanel>
  )
}
