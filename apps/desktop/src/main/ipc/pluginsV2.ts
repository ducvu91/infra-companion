import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { app, clipboard, dialog, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron'
import {
  AiService,
  PluginBroker,
  PluginCallError,
  applyConsent,
  brokerPluginsFrom,
  buildConsentRequest,
  buildPluginsV2Overview,
  classifySshError,
  consentStatus,
  discoverPluginsV2,
  execStream,
  grantPluginHost,
  isCompatibleWithApp,
  parsePluginsState,
  pluginFilePath,
  scrubHostnames,
  serializePluginsState,
  setPluginConsent,
  setPluginEnabled,
  setPluginFavorite,
  syncDiscovered,
  type AiProvider,
  type BrokerHost,
  type DiscoverV2Result,
  type DiscoveredPluginV2,
  type PluginBrokerAdapters,
  type PluginsV2State,
  type StreamHandle
} from '@infra/core'
import {
  IPC,
  hostTagViews,
  redactOutput,
  type McpApprovalQuestion,
  type PluginV2ActionError,
  type PluginV2ActionResult,
  type PluginV2ConsentRequestDto,
  type PluginV2FrameCheck,
  type PluginV2NotifyDto,
  type PluginV2OpenChatDto,
  type PluginV2ResultMessage,
  type PluginsV2OverviewDto
} from '@infra/shared'
import { guardPluginFrames, isFromMainFrame, pluginSchemeHandled, servePluginScheme, verifyPluginFrame } from '../plugins/v2Scheme'
import { uiLanguage } from '../tray'
import { makeHostKeyVerifier, prepareConnection } from './connection'
import { askRenderer } from './prompts'
import type { TerminalBridge } from './terminal'
import { getVault, touchActivity } from './vault'

/**
 * Plugin v2 ở main (docs/PLUGIN-V2.md): quét thư mục plugins, giữ `state-v2.json`, phục vụ scheme
 * `infra-plugin`, và nối `PluginBroker` (core, có test) vào vault / SSH / AI / hộp thoại.
 *
 * Mọi quyết định (quyền, đồng ý, lệnh nào chạy luôn, lệnh nào phải hỏi) nằm trong core. Ở đây chỉ
 * có dây nối và những kiểm tra phải làm ở main: lời gọi đến từ đúng trang app, vault mở hay khoá,
 * lỗi SSH chỉ chuyển MÃ cho plugin (câu lỗi thô có thể chứa địa chỉ host).
 *
 * Lời gọi của plugin KHÔNG gọi `touchActivity()`: plugin chạy nền gọi liên tục sẽ giữ vault mở mãi,
 * vô hiệu hoá auto-lock. Chỉ thao tác của người dùng trên Plugin Center mới tính là hoạt động.
 */

const PLUGIN_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const isPluginId = (v: unknown): v is string => typeof v === 'string' && v.length <= 64 && PLUGIN_ID_RE.test(v)

/** Mã lỗi kết nối cho plugin — không bao giờ là câu lỗi thô. */
function execErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string') {
    return (error as { code: string }).code
  }
  const message = error instanceof Error ? error.message : String(error)
  if (/Vault đang khoá/.test(message)) return 'vault-locked'
  if (/not found|không tìm thấy/i.test(message)) return 'host-not-found'
  return classifySshError(error instanceof Error ? error : new Error(message))
}

/** Tên file gợi ý từ plugin → chỉ giữ ký tự an toàn, không đường dẫn. */
function safeFileName(name: string, ext: string): string {
  const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim().slice(0, 100) || 'plugin-export'
  return base.toLowerCase().endsWith(`.${ext}`) ? base : `${base}.${ext}`
}

const SAVE_FILTERS: Record<string, { name: string; extensions: string[] }> = {
  md: { name: 'Markdown', extensions: ['md'] },
  html: { name: 'HTML', extensions: ['html'] },
  txt: { name: 'Text', extensions: ['txt'] },
  json: { name: 'JSON', extensions: ['json'] },
  csv: { name: 'CSV', extensions: ['csv'] }
}

export interface PluginsV2Handle {
  /** Gắn rào + nghe cửa sổ chính (gọi sau mỗi lần tạo cửa sổ). */
  attachWindow(win: BrowserWindow): void
  dispose(): void
}

export function registerPluginsV2Ipc(getWin: () => BrowserWindow | null, terminal: TerminalBridge): PluginsV2Handle {
  const pluginsDir = join(app.getPath('userData'), 'plugins')
  const statePath = join(pluginsDir, 'state-v2.json')
  try {
    mkdirSync(pluginsDir, { recursive: true })
  } catch {
    /* không tạo được — quét sẽ ra rỗng, không chặn app */
  }

  const ai = new AiService()
  let scan: DiscoverV2Result = { valid: [], invalid: [] }
  let state: PluginsV2State = (() => {
    try {
      return parsePluginsState(readFileSync(statePath, 'utf8'))
    } catch {
      return parsePluginsState(null)
    }
  })()
  /** Plugin có iframe đã qua kiểm "tiến trình riêng". Chưa qua thì main không nhận lời gọi nào của nó. */
  const verified = new Set<string>()

  const send = (channel: string, payload: unknown): void => {
    const win = getWin()
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(channel, payload)
  }

  /** Ghi qua file tạm rồi rename: mất điện giữa lúc ghi không để lại file nửa vời. */
  const saveState = (next: PluginsV2State): void => {
    if (next === state) return
    state = next
    try {
      const tmp = `${statePath}.tmp`
      writeFileSync(tmp, serializePluginsState(state))
      renameSync(tmp, statePath)
    } catch (e) {
      console.error('[plugins-v2] cannot write state', e instanceof Error ? e.message : e)
    }
  }

  const find = (id: string): DiscoveredPluginV2 | undefined => scan.valid.find((d) => d.id === id)
  const overview = (): PluginsV2OverviewDto => buildPluginsV2Overview(scan, state, app.getVersion(), Date.now())
  const syncBroker = (): void => broker.setPlugins(brokerPluginsFrom(scan, state))
  const notifyChanged = (): void => send(IPC.PLUGINS_V2_CHANGED, overview())

  const rescan = (): void => {
    scan = discoverPluginsV2(pluginsDir)
    saveState(syncDiscovered(state, scan.valid.map((d) => ({ id: d.id, name: d.manifest.name, version: d.manifest.version })), Date.now()))
    syncBroker()
  }

  /** Đọc file trong gói, chặn symlink trỏ ra ngoài thư mục plugin. */
  const readPackageFile = (d: DiscoveredPluginV2, rel: string): string => {
    const full = pluginFilePath(d.dir, rel)
    if (!full) throw new Error('path')
    const base = realpathSync(d.dir)
    const real = realpathSync(full)
    if (!real.startsWith(base + sep)) throw new Error('path')
    return readFileSync(real, 'utf8')
  }

  const requireUnlocked = (): void => {
    if (getVault().state() !== 'unlocked') throw new PluginCallError('vault-locked', 'Infra Companion đang khoá')
  }

  const listHosts = (): BrokerHost[] => {
    requireUnlocked()
    const vault = getVault()
    const groups = vault.listGroups()
    return vault.listHosts().map((h) => ({ id: h.id, label: h.label, tags: hostTagViews(h, groups).map((t) => t.label) }))
  }

  const mainSender = (): WebContents | null => {
    const win = getWin()
    return win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win.webContents : null
  }

  const adapters: PluginBrokerAdapters = {
    appVersion: app.getVersion(),
    locale: () => uiLanguage(),
    listHosts,
    pickHost: async (req) => {
      const sender = mainSender()
      if (!sender) return null
      const answer = await askRenderer<string | null>(sender, IPC.PLUGINS_V2_PICK_HOST, {
        pluginId: req.pluginId,
        pluginName: req.pluginName,
        title: req.title,
        suggestedHostId: req.suggestedHostId
      })
      return typeof answer === 'string' ? answer : null
    },
    execStream: (hostId, command, cb) => {
      let handle: StreamHandle | null = null
      let stopped = false
      let closed = false
      const close = (info: { exitCode: number | null; errorCode?: string }): void => {
        if (closed) return
        closed = true
        cb.onClose(info)
      }
      const sender = mainSender()
      if (!sender) {
        queueMicrotask(() => close({ exitCode: null, errorCode: 'other' }))
        return { stop: () => undefined }
      }
      prepareConnection(sender, hostId)
        .then((prepared) => {
          if (stopped) {
            close({ exitCode: null })
            return
          }
          handle = execStream(prepared.chain, command, makeHostKeyVerifier(sender), {
            loginSteps: prepared.loginSteps,
            closeStdin: true,
            onLines: (lines, source) => {
              if (!closed) cb.onLines(lines, source)
            },
            onClose: (info) => close({ exitCode: info.code, ...(info.error ? { errorCode: execErrorCode(new Error(info.error)) } : {}) })
          })
        })
        .catch((error: unknown) => close({ exitCode: null, errorCode: execErrorCode(error) }))
      return {
        stop: () => {
          stopped = true
          handle?.stop()
        }
      }
    },
    askApproval: async (req) => {
      const sender = mainSender()
      if (!sender) return false
      // Dùng chung hộp duyệt lệnh với MCP: cùng câu chữ, cùng hết giờ 120 giây = từ chối
      const question: Omit<McpApprovalQuestion, 'requestId'> = {
        client: `${req.pluginName} (plugin)`,
        hostId: req.hostId,
        hostLabel: req.hostLabel,
        command: req.command,
        reason: req.reason
      }
      return (await askRenderer<boolean>(sender, IPC.PROMPT_MCP_APPROVAL, question)) === true
    },
    readPluginFile: (pluginId, path) => {
      const d = find(pluginId)
      if (!d) throw new Error('not-found')
      return readPackageFile(d, path)
    },
    aiAsk: async (req) => {
      requireUnlocked()
      const vault = getVault()
      const cfg = vault.getAiConfig()
      if (!cfg) throw new PluginCallError('failed', 'Chưa cấu hình AI (Cài đặt → AI)')
      // Che bí mật + địa chỉ host đã lưu trước khi gửi ra nhà cung cấp AI, như khung chat AI
      const hostnames = vault.listHosts().map((h) => h.hostname)
      const clean = (text: string): string => scrubHostnames(redactOutput(text).text, hostnames)
      const res = await ai.askPlugin(
        { provider: cfg.provider as AiProvider, model: cfg.model, baseUrl: cfg.baseUrl || undefined, apiKey: vault.getAiApiKey() },
        { system: clean(req.system), input: clean(req.input), maxTokens: req.maxTokens }
      )
      // Rỗng không phải exception → nói rõ thay vì để plugin nhận chuỗi rỗng mà không biết vì sao
      if (!res.text.trim()) throw new PluginCallError('failed', `AI trả về câu rỗng${res.finish ? ` (${res.finish})` : ''}`)
      return { text: res.text, truncated: res.truncated }
    },
    aiOpenChat: (req) => {
      const payload: PluginV2OpenChatDto = { ...req }
      send(IPC.PLUGINS_V2_OPEN_CHAT, payload)
    },
    storageGet: (pluginId, key) => {
      requireUnlocked()
      return getVault().pluginDataGet(pluginId, key)
    },
    storageSet: (pluginId, key, value) => {
      requireUnlocked()
      try {
        getVault().pluginDataSet(pluginId, key, value)
      } catch (e) {
        if (e instanceof Error && e.name === 'PluginStorageQuotaError') throw new PluginCallError('failed', e.message)
        throw e
      }
    },
    storageDelete: (pluginId, key) => {
      requireUnlocked()
      getVault().pluginDataDelete(pluginId, key)
    },
    storageKeys: (pluginId, prefix) => {
      requireUnlocked()
      return getVault().pluginDataKeys(pluginId, prefix)
    },
    saveFile: async (req) => {
      const win = getWin()
      const options = { defaultPath: safeFileName(req.suggestedName, req.format), filters: [SAVE_FILTERS[req.format]!] }
      const picked = win && !win.isDestroyed() ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
      if (picked.canceled || !picked.filePath) return { ok: false, reason: 'canceled' }
      try {
        await writeFile(picked.filePath, req.content, 'utf8')
        return { ok: true, path: picked.filePath }
      } catch {
        return { ok: false, reason: 'io' }
      }
    },
    notify: (req) => {
      const payload: PluginV2NotifyDto = { ...req }
      send(IPC.PLUGINS_V2_NOTIFY, payload)
    },
    copy: (text) => clipboard.writeText(text),
    terminalInsert: (text) => {
      const sessionId = terminal.getActiveSessionId()
      if (!sessionId) return false
      terminal.write(sessionId, text)
      return true
    },
    persistConsent: (pluginId, consent) => {
      let next = state
      for (const hostId of consent.hosts) next = grantPluginHost(next, pluginId, hostId)
      saveState(next)
      notifyChanged()
    },
    emit: (pluginId, event) => send(IPC.PLUGINS_V2_EVENT, { pluginId, event }),
    log: (pluginId, line) => console.warn(`[plugin:${pluginId}] ${line}`)
  }

  const broker = new PluginBroker(adapters)
  rescan()

  // Phục vụ file cho plugin đã quét thấy và hợp lệ (cả lúc tắt: Plugin Center cần icon)
  servePluginScheme(pluginsDir, (id) => find(id) !== undefined)
  if (!pluginSchemeHandled()) console.error('[plugins-v2] infra-plugin scheme is not handled: plugin pages will not load')

  const offTerminal = terminal.onSession({
    data: (sessionId, data) => {
      if (broker.hasTerminalSubscribers()) broker.onTerminalData(sessionId, data)
    }
  })

  const result = (error: PluginV2ActionError | null): PluginV2ActionResult =>
    error ? { ok: false, error, overview: overview() } : { ok: true, overview: overview() }

  const fromApp = (event: IpcMainInvokeEvent): boolean => isFromMainFrame(getWin(), event.senderFrame)

  ipcMain.handle(IPC.PLUGINS_V2_OVERVIEW, (): PluginsV2OverviewDto => overview())

  ipcMain.handle(IPC.PLUGINS_V2_RESCAN, (): PluginsV2OverviewDto => {
    touchActivity()
    rescan()
    return overview()
  })

  ipcMain.handle(IPC.PLUGINS_V2_SET_ENABLED, (_e, id: unknown, enabled: unknown): PluginV2ActionResult => {
    touchActivity()
    if (!isPluginId(id) || typeof enabled !== 'boolean') return result('not-found')
    rescan()
    const d = find(id)
    if (!d) return result('not-found')
    if (enabled) {
      if (!isCompatibleWithApp(d.manifest, app.getVersion())) return result('incompatible')
      if (consentStatus(d.manifest, d.scriptDigests, state.plugins[id]?.consent ?? null).state !== 'ok') return result('needs-consent')
    }
    saveState(setPluginEnabled(state, id, enabled, d.manifest.name, Date.now()))
    syncBroker()
    return result(null)
  })

  ipcMain.handle(IPC.PLUGINS_V2_SET_FAVORITE, (_e, id: unknown, favorite: unknown): PluginV2ActionResult => {
    if (!isPluginId(id) || typeof favorite !== 'boolean') return result('not-found')
    if (!find(id)) return result('not-found')
    saveState(setPluginFavorite(state, id, favorite))
    return result(null)
  })

  ipcMain.handle(IPC.PLUGINS_V2_CONSENT_REQUEST, (_e, id: unknown): PluginV2ConsentRequestDto | null => {
    touchActivity()
    if (!isPluginId(id)) return null
    rescan()
    const d = find(id)
    if (!d) return null
    try {
      return buildConsentRequest(d, state.plugins[id]?.consent ?? null, (file) => readPackageFile(d, file))
    } catch (e) {
      console.error(`[plugins-v2] consent request for ${id} failed`, e instanceof Error ? e.message : e)
      return null
    }
  })

  ipcMain.handle(IPC.PLUGINS_V2_GRANT_CONSENT, (_e, id: unknown, token: unknown): PluginV2ActionResult => {
    touchActivity()
    if (!isPluginId(id) || typeof token !== 'string') return result('not-found')
    // Quét lại ngay lúc bấm: digest phải là của gói trên đĩa BÂY GIỜ, không phải lúc mở hộp
    rescan()
    const d = find(id)
    if (!d) return result('not-found')
    if (!isCompatibleWithApp(d.manifest, app.getVersion())) return result('incompatible')
    const applied = applyConsent(d, state.plugins[id]?.consent ?? null, token)
    if (!applied.ok) return result('stale')
    const now = Date.now()
    saveState(setPluginEnabled(setPluginConsent(state, id, applied.consent, d.manifest.name, now), id, true, d.manifest.name, now))
    syncBroker()
    return result(null)
  })

  ipcMain.handle(IPC.PLUGINS_V2_REMOVE, (_e, id: unknown): PluginV2ActionResult => {
    touchActivity()
    if (!isPluginId(id)) return result('not-found')
    const dir = resolve(pluginsDir, id)
    if (!dir.startsWith(resolve(pluginsDir) + sep)) return result('not-found')
    if (!find(id) && !scan.invalid.some((i) => i.id === id)) return result('not-found')
    verified.delete(id)
    broker.stopPlugin(id)
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      return result('io')
    }
    try {
      getVault().pluginDataClear(id)
    } catch {
      // Vault khoá: dữ liệu (đã mã hoá) còn lại trong vault, cài lại plugin cùng id sẽ thấy lại
      console.warn(`[plugins-v2] ${id}: vault locked, plugin data kept`)
    }
    rescan()
    return result(null)
  })

  ipcMain.on(IPC.PLUGINS_V2_OPEN_FOLDER, (_e, id?: unknown) => {
    const target = isPluginId(id) && find(id) ? join(pluginsDir, id) : pluginsDir
    void shell.openPath(target)
  })

  ipcMain.handle(IPC.PLUGINS_V2_CALL, async (event, pluginId: unknown, raw: unknown, focused: unknown): Promise<PluginV2ResultMessage> => {
    if (!fromApp(event) || !isPluginId(pluginId) || !verified.has(pluginId)) {
      return { v: 2, kind: 'result', id: null, ok: false, error: { code: 'unavailable', message: 'Lời gọi không hợp lệ' } }
    }
    return broker.handleMessage(pluginId, raw, { focused: focused === true })
  })

  ipcMain.handle(IPC.PLUGINS_V2_VERIFY_FRAME, async (event, pluginId: unknown): Promise<PluginV2FrameCheck> => {
    if (!fromApp(event) || !isPluginId(pluginId)) return { ok: false, reason: 'not-found' }
    const check = await verifyPluginFrame(getWin(), pluginId)
    if (check.ok) verified.add(pluginId)
    else {
      verified.delete(pluginId)
      broker.stopPlugin(pluginId)
      console.error(`[plugins-v2] ${pluginId}: frame check failed (${check.reason})`)
    }
    return check
  })

  ipcMain.on(IPC.PLUGINS_V2_FRAME_GONE, (event, pluginId: unknown) => {
    if (!isFromMainFrame(getWin(), event.senderFrame) || !isPluginId(pluginId)) return
    verified.delete(pluginId)
    broker.stopPlugin(pluginId)
  })

  return {
    attachWindow(win) {
      guardPluginFrames(win)
      // Trang app nạp lại / sập: mọi iframe plugin đã mất → dừng lệnh của chúng
      win.webContents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && !details.isSameDocument) {
          verified.clear()
          broker.disposeAll()
        }
      })
      win.webContents.on('render-process-gone', () => {
        verified.clear()
        broker.disposeAll()
      })
    },
    dispose() {
      offTerminal()
      broker.disposeAll()
    }
  }
}
