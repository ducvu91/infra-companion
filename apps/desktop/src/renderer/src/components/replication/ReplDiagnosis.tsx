import { useState, type CSSProperties } from 'react'
import type { ReplCmdDto, ReplDiagnosisDto } from '@infra/shared'
import { useToastsStore } from '../../stores/toasts'
import { useT } from '../../i18n'
import { ConfirmModal } from '../ui'
import { DIcon } from '../docker/DockerArt'

/**
 * Chẩn đoán + runbook của MỘT replica.
 *
 * App CHỈ ĐỌC trạng thái và đưa lệnh — không có nút nào chạy lệnh sửa lên server. Lệnh hiện ra
 * kèm nút copy; lệnh `destructive` phải xác nhận trước khi copy để không ai lỡ tay dán
 * `sql_slave_skip_counter` vào production lúc 3 giờ sáng.
 */
export function DiagnosisList({ diagnoses }: { diagnoses: ReplDiagnosisDto[] }) {
  const t = useT()
  if (diagnoses.length === 0) {
    return (
      <p className="text-muted flex items-center justify-center gap-2 px-2 py-4 text-xs">
        <span className="text-success">✓</span>
        {t('repl.allGood')}
      </p>
    )
  }
  return (
    <div className="grid gap-2">
      {diagnoses.map((d) => (
        <DiagnosisCard key={d.id} diagnosis={d} />
      ))}
    </div>
  )
}

const SEVERITY_TONE: Record<ReplDiagnosisDto['severity'], string> = {
  critical: 'var(--c-danger)',
  warn: 'var(--c-warning)',
  info: 'var(--c-accent)'
}

function DiagnosisCard({ diagnosis }: { diagnosis: ReplDiagnosisDto }) {
  const t = useT()
  const [open, setOpen] = useState(diagnosis.severity === 'critical')
  const total = diagnosis.checks.length + diagnosis.fixes.length
  return (
    <div className="rp-diag rounded-lg" style={{ '--tone': SEVERITY_TONE[diagnosis.severity] } as CSSProperties}>
      <button type="button" className="hover:bg-hover flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="rp-diag-icon flex size-6 shrink-0 items-center justify-center rounded-md">
          <DIcon name="alert" size={13} />
        </span>
        <span className="text-content min-w-0 flex-1 text-[13px] font-medium">{diagnosis.title}</span>
        {total > 0 && <span className="text-subtle shrink-0 text-[11px]">{t('repl.cmdCount', { n: total })}</span>}
        <span className={`text-subtle shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}>
          <DIcon name="chevron" size={12} />
        </span>
      </button>
      {open && (
        <div className="border-edge/60 border-t px-3 py-2.5">
          <p className="text-muted mb-2.5 text-xs leading-relaxed whitespace-pre-wrap">{diagnosis.why}</p>
          {diagnosis.checks.length > 0 && <CmdGroup title={t('repl.checks')} cmds={diagnosis.checks} />}
          {diagnosis.fixes.length > 0 && <CmdGroup title={t('repl.fixes')} cmds={diagnosis.fixes} />}
        </div>
      )}
    </div>
  )
}

function CmdGroup({ title, cmds }: { title: string; cmds: ReplCmdDto[] }) {
  return (
    <div className="mb-2.5 last:mb-0">
      <p className="text-subtle mb-1.5 text-[10.5px] font-semibold tracking-wide uppercase">{title}</p>
      <div className="grid gap-1.5">
        {cmds.map((cmd, i) => (
          <CmdBlock key={`${cmd.label}-${i}`} cmd={cmd} />
        ))}
      </div>
    </div>
  )
}

const DANGER_STYLE: Record<ReplCmdDto['danger'], string> = {
  safe: 'text-muted',
  caution: 'text-warning',
  destructive: 'text-danger font-semibold'
}

function CmdBlock({ cmd }: { cmd: ReplCmdDto }) {
  const t = useT()
  const [confirming, setConfirming] = useState(false)
  const copy = (): void => {
    void navigator.clipboard.writeText(cmd.text)
    useToastsStore.getState().push(t('repl.copied'), 'info')
  }
  return (
    <div className="border-edge overflow-hidden rounded-md border">
      <div className="flex items-center gap-2 px-2 py-1">
        <span className="rp-on shrink-0 rounded px-1.5 py-px text-[9.5px] font-semibold uppercase">{cmd.on === 'master' ? 'master' : 'replica'}</span>
        <span className={`min-w-0 flex-1 text-[11.5px] ${DANGER_STYLE[cmd.danger]}`}>{cmd.label}</span>
        <button
          type="button"
          className="um-icon-btn flex size-6 shrink-0 cursor-pointer items-center justify-center"
          title={t('repl.copy')}
          onClick={() => (cmd.danger === 'destructive' ? setConfirming(true) : copy())}
        >
          <DIcon name="copy" size={12} />
        </button>
      </div>
      <pre className="bg-input text-content overflow-x-auto px-2.5 py-1.5 font-mono text-[11px] leading-relaxed whitespace-pre">{cmd.text}</pre>
      {cmd.note && <p className="text-subtle px-2.5 py-1.5 text-[10.5px] leading-relaxed">{cmd.note}</p>}
      {confirming && (
        <ConfirmModal
          title={t('repl.dangerTitle')}
          message={
            <>
              <p className="mb-2">{cmd.note ?? t('repl.dangerGeneric')}</p>
              <p>{t('repl.dangerAsk')}</p>
            </>
          }
          confirmLabel={t('repl.copy')}
          onConfirm={() => {
            setConfirming(false)
            copy()
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </div>
  )
}
