import { join } from 'node:path'
import { app, ipcMain, type WebContents } from 'electron'
import { CONN_SCAN_COMMAND, CONN_SCAN_MAX_BYTES, InfraMapStore, execOnce, parseConnScan } from '@infra/core'
import { IPC, type HostScanDto, type InfraMapConfigDto, type InfraMapListDto, type InfraMapScanProgressDto } from '@infra/shared'
import { makeHostKeyVerifier, prepareConnection } from './connection'
import { getVault, touchActivity } from './vault'

/**
 * Sơ đồ hạ tầng — phần main: chạy `CONN_SCAN_COMMAND` (chỉ ĐỌC) trên từng host qua kênh exec riêng
 * (xuyên jump + login script, không đụng phiên terminal), parse thành bảng đã gộp, lưu
 * `infra-map.json`. Dựng đồ thị là việc của renderer (`buildInfraGraph` ở shared).
 *
 * Giới hạn để không làm nặng server (docs/infra-map.md mục 5): tối đa 4 host cùng lúc, mỗi lệnh 30
 * giây, trần 1,5 MB output, và một host không bao giờ bị quét chồng hai lượt.
 */
const CONCURRENCY = 4
const EXEC_TIMEOUT_MS = 30_000
const MAX_HOSTS_PER_SCAN = 300

let store: InfraMapStore | null = null
function getStore(): InfraMapStore {
  store ??= new InfraMapStore(join(app.getPath('userData'), 'infra-map.json'))
  return store
}

/** Host đang được quét — lượt mới bỏ qua host này thay vì mở thêm một kết nối song song. */
const inFlight = new Set<string>()

async function scanOne(sender: WebContents, hostId: string): Promise<HostScanDto> {
  try {
    const prepared = await prepareConnection(sender, hostId)
    const res = await execOnce(prepared.chain, CONN_SCAN_COMMAND, makeHostKeyVerifier(sender), {
      loginSteps: prepared.loginSteps,
      timeoutMs: EXEC_TIMEOUT_MS,
      maxOutputBytes: CONN_SCAN_MAX_BYTES
    })
    if (!res.stdout.includes('@@ss')) {
      const error = res.error ?? (res.stderr.trim().slice(0, 300) || 'Không chạy được lệnh quét')
      return getStore().record(hostId, { ok: false, error })
    }
    const scan = parseConnScan(res.stdout)
    if (res.truncated) scan.truncated = true
    return getStore().record(hostId, { ok: true, scan })
  } catch (error) {
    return getStore().record(hostId, { ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}

function knownSshHosts(): Set<string> {
  return new Set(
    getVault()
      .listHosts()
      .filter((h) => h.protocol === 'ssh')
      .map((h) => h.id)
  )
}

export function registerInfraMapIpc(): void {
  ipcMain.handle(IPC.INFRAMAP_LIST, (): InfraMapListDto => {
    const s = getStore()
    let scans = s.list()
    // Host đã xoá khỏi vault thì không trả về nữa (kho không biết lúc host bị xoá)
    if (getVault().state() === 'unlocked') {
      const ids = new Set(getVault().listHosts().map((h) => h.id))
      scans = scans.filter((r) => ids.has(r.hostId))
    }
    return { scans, config: s.getConfig() }
  })

  ipcMain.handle(IPC.INFRAMAP_SCAN, async (event, hostIds: unknown): Promise<HostScanDto[]> => {
    touchActivity()
    const known = knownSshHosts()
    const ids = (Array.isArray(hostIds) ? hostIds : [])
      .filter((x): x is string => typeof x === 'string' && known.has(x) && !inFlight.has(x))
      .slice(0, MAX_HOSTS_PER_SCAN)
    for (const id of ids) inFlight.add(id)
    const results: HostScanDto[] = []
    const queue = [...ids]
    let done = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        const hostId = queue.shift()
        if (hostId === undefined) return
        try {
          results.push(await scanOne(event.sender, hostId))
        } finally {
          inFlight.delete(hostId)
        }
        done += 1
        const progress: InfraMapScanProgressDto = { hostId, done, total: ids.length }
        if (!event.sender.isDestroyed()) event.sender.send(IPC.INFRAMAP_PROGRESS, progress)
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, ids.length) }, worker))
    } finally {
      if (ids.length > 0) getStore().flush()
    }
    return results
  })

  ipcMain.handle(IPC.INFRAMAP_SAVE_CONFIG, (_e, config: unknown): InfraMapConfigDto => getStore().saveConfig(config))
}
