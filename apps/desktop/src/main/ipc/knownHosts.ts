import { ipcMain } from 'electron'
import { IPC, validateKnownHostInput, type KnownHostAddInput, type KnownHostDto } from '@infra/shared'
import { getVault, touchActivity } from './vault'

/**
 * F44 — xem / quên / thêm tay fingerprint TOFU.
 *
 * Không phải để gỡ bế tắc (prompt mismatch vẫn có nút "vẫn tin"), mà để RÀ SOÁT: trước đây
 * không có đường nào nhìn lại mình đã tin những gì, cũng không xoá được một mục sau khi dựng
 * lại server — mỗi lần nối lại phải bấm qua cảnh báo đỏ, và cảnh báo bị bấm quen thì hết tác dụng.
 *
 * "Thêm tay" là để tin TRƯỚC một fingerprint đã đối chiếu ngoài luồng (đọc từ console server bằng
 * `ssh-keygen -lf`), nên lần nối đầu không phải tin mù. Input kiểm lại ở đây bằng đúng hàm của
 * renderer — không tin dữ liệu từ renderer.
 */
export function registerKnownHostsIpc(): void {
  ipcMain.handle(IPC.KNOWN_HOSTS_LIST, (): KnownHostDto[] => {
    touchActivity()
    return getVault().listKnownHosts()
  })

  ipcMain.handle(IPC.KNOWN_HOSTS_DELETE, (_e, id: string): KnownHostDto[] => {
    touchActivity()
    getVault().deleteKnownHost(String(id))
    return getVault().listKnownHosts()
  })

  ipcMain.handle(IPC.KNOWN_HOSTS_DELETE_MANY, (_e, ids: unknown): KnownHostDto[] => {
    touchActivity()
    if (!Array.isArray(ids)) throw new Error('ids must be an array')
    getVault().deleteKnownHosts(ids.map(String))
    return getVault().listKnownHosts()
  })

  ipcMain.handle(IPC.KNOWN_HOSTS_ADD, (_e, input: KnownHostAddInput): KnownHostDto[] => {
    touchActivity()
    const v = validateKnownHostInput(input ?? ({} as KnownHostAddInput))
    if (!v.ok) throw new Error(`invalid ${v.error}`)
    getVault().storeKnownHost(v.host, v.port, v.keyType, v.fingerprint)
    return getVault().listKnownHosts()
  })
}
