import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * Định danh thô của máy, chỉ để băm thành mã máy (`machineCodeFromRaw` ở core) — không hiện, không
 * ghi, không gửi đi đâu. null = không đọc được (mã kích hoạt gắn máy sẽ không dùng được, Marketplace
 * nói rõ thay vì hiện một mã máy sai).
 *
 * - Windows: `MachineGuid` (tạo lúc cài Windows; cài lại Windows thì đổi). `/reg:64` để không bị
 *   chuyển hướng sang WOW6432Node nếu tiến trình là 32-bit.
 * - macOS: IOPlatformUUID. Linux: machine-id của systemd / dbus.
 */
export async function readRawMachineId(): Promise<string | null> {
  try {
    if (process.platform === 'win32') {
      const { stdout } = await execFileAsync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'], {
        windowsHide: true,
        timeout: 5000
      })
      return /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]{36})/.exec(stdout)?.[1] ?? null
    }
    if (process.platform === 'darwin') {
      const { stdout } = await execFileAsync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { timeout: 5000 })
      return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(stdout)?.[1] ?? null
    }
    for (const path of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
      try {
        const id = (await readFile(path, 'utf8')).trim()
        if (/^[0-9a-f]{32}$/i.test(id)) return id
      } catch {
        /* thử file tiếp theo */
      }
    }
    return null
  } catch {
    return null
  }
}
