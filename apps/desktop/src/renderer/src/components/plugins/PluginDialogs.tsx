import { useEffect, useMemo, useRef, useState } from 'react'
import { PROMPT_ANSWER_TIMEOUT_MS, type PluginV2Permission } from '@infra/shared'
import { useT, type I18nKey } from '../../i18n'
import { useDataStore } from '../../stores/data'
import { usePluginsV2Store } from '../../stores/pluginsV2'
import { useToastsStore } from '../../stores/toasts'
import { Button, Modal } from '../ui'

export const PERMISSION_META: Record<PluginV2Permission, { icon: string; label: I18nKey; desc: I18nKey }> = {
  'hosts.exec': { icon: '🖥️', label: 'pv2.perm.hostsExec', desc: 'pv2.permDesc.hostsExec' },
  ai: { icon: '✨', label: 'pv2.perm.ai', desc: 'pv2.permDesc.ai' },
  'terminal.read': { icon: '👁️', label: 'pv2.perm.terminalRead', desc: 'pv2.permDesc.terminalRead' },
  'terminal.insert': { icon: '⌨️', label: 'pv2.perm.terminalInsert', desc: 'pv2.permDesc.terminalInsert' }
}

/**
 * Hộp "Cho phép plugin…": quyền + NỘI DUNG từng script, đọc được trước khi bấm. Bấm "Cho phép" gửi
 * kèm dấu (`token`) của đúng thứ đang hiện; gói trên đĩa đổi trong lúc hộp mở thì main từ chối và
 * hộp hiện lại bản mới.
 */
export function PluginConsentDialog() {
  const t = useT()
  const request = usePluginsV2Store((s) => s.consent)
  const busy = usePluginsV2Store((s) => s.consentBusy)
  if (!request) return null
  const close = (): void => usePluginsV2Store.getState().closeConsent()
  // Lần đầu thì mọi thứ đều "mới" — nhãn Mới / Đã đổi chỉ có nghĩa khi duyệt lại một bản cập nhật
  const isUpdate = !request.firstTime && (request.newPermissions.length > 0 || request.scripts.some((s) => s.added || s.changed))
  const fresh = new Set(request.newPermissions)

  return (
    <Modal
      title={t('pv2.consent.title', { name: request.name })}
      onClose={close}
      closeOnBackdrop={false}
      width="w-[640px] max-w-full"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button onClick={close}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={() => void usePluginsV2Store.getState().grantConsent()}>
            {busy ? t('pv2.consent.granting') : t('pv2.consent.allow')}
          </Button>
        </div>
      }
    >
      <div className="text-content space-y-4 text-sm">
        <div className="text-muted text-xs">
          {request.name} · v{request.version}
          {request.author ? ` · ${request.author}` : ''}
        </div>
        {isUpdate && <div className="border-warning/40 bg-warning/10 text-warning rounded-md border px-3 py-2 text-xs">{t('pv2.consent.updateNotice')}</div>}

        <section>
          <h3 className="text-muted mb-1.5 text-xs font-semibold tracking-wide uppercase">{t('pv2.consent.permissions')}</h3>
          {request.permissions.length === 0 ? (
            <p className="text-subtle text-xs">{t('pv2.consent.noPermissions')}</p>
          ) : (
            <ul className="space-y-1.5">
              {request.permissions.map((perm) => {
                const meta = PERMISSION_META[perm]
                return (
                  <li key={perm} className="border-edge bg-panel flex gap-2 rounded-md border px-3 py-2">
                    <span aria-hidden>{meta.icon}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 text-xs font-medium">
                        {t(meta.label)}
                        {isUpdate && fresh.has(perm) && <span className="bg-warning/20 text-warning rounded px-1.5 text-[10px]">{t('pv2.consent.new')}</span>}
                      </div>
                      <div className="text-subtle mt-0.5 text-[11px]">{t(meta.desc)}</div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        {request.scripts.length > 0 && (
          <section>
            <h3 className="text-muted mb-1 text-xs font-semibold tracking-wide uppercase">{t('pv2.consent.scripts', { n: request.scripts.length })}</h3>
            <p className="text-subtle mb-2 text-[11px]">{t('pv2.consent.scriptsHint')}</p>
            <div className="space-y-2">
              {request.scripts.map((script) => (
                <div key={script.id} className="border-edge rounded-md border">
                  <div className="border-edge bg-panel flex flex-wrap items-center gap-2 border-b px-3 py-1.5 text-xs">
                    <span className="font-mono font-medium">{script.file}</span>
                    <span className="text-subtle">{script.interpreter}</span>
                    {isUpdate && script.added && <span className="bg-warning/20 text-warning rounded px-1.5 text-[10px]">{t('pv2.consent.new')}</span>}
                    {isUpdate && script.changed && <span className="bg-warning/20 text-warning rounded px-1.5 text-[10px]">{t('pv2.consent.changed')}</span>}
                    <span className="text-subtle w-full text-[11px]">{script.description}</span>
                  </div>
                  <pre className="bg-input text-content max-h-56 overflow-auto px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre">{script.source}</pre>
                </div>
              ))}
            </div>
          </section>
        )}

        <p className="text-subtle text-[11px]">{t('pv2.consent.footnote')}</p>
      </div>
    </Modal>
  )
}

/**
 * Plugin hỏi chọn host (`hosts.pick`). Chọn tức là cho plugin dùng host đó; lệnh vẫn đi qua chính
 * sách duyệt của main. Chỉ trả về id cho plugin, không bao giờ địa chỉ hay tài khoản.
 */
export function PluginHostPickPrompt() {
  const t = useT()
  const queue = usePluginsV2Store((s) => s.pickQueue)
  const hosts = useDataStore((s) => s.hosts)
  const groups = useDataStore((s) => s.groups)
  const current = queue[0]
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // Câu mới lên đầu hàng: chọn sẵn host plugin gợi ý (nếu có), xoá ô tìm
  const requestId = current?.question.requestId ?? null
  useEffect(() => {
    setQuery('')
    const suggested = current?.question.suggestedHostId ?? null
    setSelected(suggested && hosts.some((h) => h.id === suggested && h.protocol === 'ssh') ? suggested : null)
    inputRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ khi đổi câu hỏi
  }, [requestId])

  // Main tự trả "không chọn" khi hết giờ: gỡ hộp trước lúc đó và nói cho user biết
  useEffect(() => {
    if (queue.length === 0) return
    const next = Math.min(...queue.map((p) => p.expiresAt))
    const timer = setTimeout(
      () => {
        if (usePluginsV2Store.getState().expirePicks(Date.now()) > 0) {
          useToastsStore.getState().push(t('prompts.expired', { s: Math.round(PROMPT_ANSWER_TIMEOUT_MS / 1000) }), 'info')
        }
      },
      Math.max(0, next - Date.now()) + 20
    )
    return () => clearTimeout(timer)
  }, [queue, t])

  const groupName = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups])
  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    return hosts
      .filter((h) => h.protocol === 'ssh')
      .filter((h) => !q || h.label.toLowerCase().includes(q) || (h.groupId && groupName.get(h.groupId)?.toLowerCase().includes(q)) || h.tags?.some((tag) => tag.toLowerCase().includes(q)))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [hosts, query, groupName])

  if (!current) return null
  const { question } = current
  const answer = (hostId: string | null): void => usePluginsV2Store.getState().answerPick(question.requestId, hostId)

  return (
    <Modal
      title={t('pv2.pick.title', { name: question.pluginName })}
      onClose={() => answer(null)}
      closeOnBackdrop={false}
      width="w-[480px] max-w-full"
      footer={
        <div className="flex justify-end gap-2">
          <Button onClick={() => answer(null)}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!selected} onClick={() => selected && answer(selected)}>
            {t('pv2.pick.confirm')}
          </Button>
        </div>
      }
    >
      <div className="space-y-2 text-sm">
        {/* Chữ do plugin soạn: hiện như văn bản thường, có nhãn nguồn */}
        {question.title && (
          <div className="border-edge bg-panel text-content rounded-md border px-3 py-2 text-xs">
            <span className="text-subtle">{t('pv2.pick.asks', { name: question.pluginName })} </span>
            {question.title}
          </div>
        )}
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              const pick = selected ?? (list.length === 1 ? list[0]!.id : null)
              if (pick) answer(pick)
            }
          }}
          placeholder={t('pv2.pick.search')}
          className="ui-input border-edge-strong bg-input text-content focus:border-accent w-full rounded-md border px-2.5 py-1.5 text-xs outline-none"
        />
        <div className="border-edge max-h-72 overflow-y-auto rounded-md border">
          {list.length === 0 && <p className="text-subtle px-3 py-6 text-center text-xs">{t('pv2.pick.empty')}</p>}
          {list.map((h) => (
            <button
              key={h.id}
              type="button"
              onClick={() => setSelected(h.id)}
              onDoubleClick={() => answer(h.id)}
              aria-pressed={selected === h.id}
              className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs ${selected === h.id ? 'bg-accent/20 text-content' : 'text-muted hover:bg-hover'}`}
            >
              <span className="text-content truncate font-medium">{h.label}</span>
              {h.groupId && groupName.get(h.groupId) && <span className="text-subtle truncate">{groupName.get(h.groupId)}</span>}
              {h.id === question.suggestedHostId && <span className="bg-accent/15 text-accent-fg ml-auto shrink-0 rounded px-1.5 text-[10px]">{t('pv2.pick.suggested')}</span>}
            </button>
          ))}
        </div>
        <p className="text-subtle text-[11px]">{t('pv2.pick.footnote', { name: question.pluginName })}</p>
      </div>
    </Modal>
  )
}
