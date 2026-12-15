import { describe, expect, it } from 'vitest'
import {
  PROCESS_MAX,
  buildProcessTree,
  hostCpuPct,
  isValidPid,
  kernelThreadRoot,
  parseCpuStatLine,
  parseEtime,
  parseProcessDetail,
  parseProcessScan,
  parseProcesses,
  processDetailCommand,
  processListCommand,
  processScanCommand,
  processStateCounts,
  sortProcesses,
  systemdUnitFromCgroup,
  usageByUser,
  type ProcessInfoDto
} from '@infra/shared'

function proc(pid: number, ppid: number, command: string, over: Partial<ProcessInfoDto> = {}): ProcessInfoDto {
  return { pid, ppid, user: 'deploy', state: 'S', cpuPct: 0, memPct: 0, rssKb: 1024, elapsed: '01:00', command, ...over }
}

/** `pid(depth)` cho từng dòng — đủ để đọc cả hình dạng cây trong một dòng assert. */
function shape(rows: ReturnType<typeof buildProcessTree>): string[] {
  return rows.map((r) => `${r.proc.pid}@${r.depth}`)
}

describe('processListCommand', () => {
  it('lấy cả máy kèm PID cha, không cắt và không sắp xếp trên server', () => {
    const cmd = processListCommand()
    expect(cmd).toBe('ps -eo pid=,ppid=,user=,stat=,pcpu=,pmem=,rss=,etime=,comm=')
    // `| head` làm tổng theo user và cây cha–con sai mà không ai biết
    expect(cmd).not.toMatch(/head|--sort/)
    // Chạy qua host có login script: không $(), $? hay heredoc
    expect(cmd).not.toMatch(/\$\(|\$\?|<</)
  })

  it('trần số tiến trình đủ rộng cho máy thật', () => {
    expect(PROCESS_MAX).toBeGreaterThanOrEqual(2000)
  })
})

describe('parseProcesses', () => {
  it('đọc được PID cha, trạng thái và lệnh có khoảng trắng', () => {
    const out = parseProcesses(
      [
        '      1       0 root     Ss    0.0  0.1  11234 12-03:04:05 systemd',
        '    812       1 deploy   Rl+  12.5  3.4 204800    02:11:09 node',
        '   9001     812 www-data S<    0.3  0.0   2048       00:42 Web Content',
        ''
      ].join('\n')
    )
    expect(out).toEqual([
      { pid: 1, ppid: 0, user: 'root', state: 'Ss', cpuPct: 0, memPct: 0.1, rssKb: 11234, elapsed: '12-03:04:05', command: 'systemd' },
      { pid: 812, ppid: 1, user: 'deploy', state: 'Rl+', cpuPct: 12.5, memPct: 3.4, rssKb: 204800, elapsed: '02:11:09', command: 'node' },
      { pid: 9001, ppid: 812, user: 'www-data', state: 'S<', cpuPct: 0.3, memPct: 0, rssKb: 2048, elapsed: '00:42', command: 'Web Content' }
    ])
  })

  it('bỏ qua dòng không đúng dạng (banner của login script, lỗi của ps)', () => {
    const out = parseProcesses(['Last login: Mon', 'ps: unknown option', '  7   1 root I 0.0 0.0 0 00:01 kworker/0:1'].join('\n'))
    expect(out.map((p) => p.pid)).toEqual([7])
  })

  it('dòng thiếu cột (output kiểu cũ) không được đọc lệch cột', () => {
    // thiếu STAT: nếu parse nhầm thì STAT thành "12.5" và RSS thành thời gian
    expect(parseProcesses('  812   1 deploy 12.5 3.4 204800 02:11:09 node')).toEqual([])
    // 7 cột thay vì 8: nếu parse nhầm thì user sẽ thành "0.0" và cpu thành rss
    expect(parseProcesses('  812 deploy 12.5 3.4 204800 02:11:09 node')).toEqual([])
  })
})

describe('sortProcesses', () => {
  const list = [proc(10, 1, 'a', { cpuPct: 1, memPct: 9 }), proc(11, 1, 'b', { cpuPct: 5, memPct: 2 }), proc(12, 1, 'c', { cpuPct: 5, memPct: 4 }), proc(9, 1, 'd', { cpuPct: 1, memPct: 9 })]

  it('nặng nhất trước, hoà thì theo cột còn lại rồi tới PID', () => {
    expect(sortProcesses(list, 'cpu').map((p) => p.pid)).toEqual([12, 11, 9, 10])
    expect(sortProcesses(list, 'mem').map((p) => p.pid)).toEqual([9, 10, 12, 11])
  })

  it('không sửa mảng đầu vào, và số hỏng coi như 0', () => {
    const before = list.map((p) => p.pid)
    sortProcesses(list, 'cpu')
    expect(list.map((p) => p.pid)).toEqual(before)
    const odd = [proc(1, 0, 'x', { cpuPct: Number.NaN }), proc(2, 0, 'y', { cpuPct: 0.1 })]
    expect(sortProcesses(odd, 'cpu').map((p) => p.pid)).toEqual([2, 1])
  })
})

describe('buildProcessTree', () => {
  const fleet = [
    proc(1, 0, 'systemd', { cpuPct: 0.1, memPct: 0.2 }),
    proc(2, 0, 'kthreadd'),
    proc(20, 2, 'kworker/0:1'),
    proc(100, 1, 'sshd', { cpuPct: 0.1, memPct: 0.1 }),
    proc(200, 1, 'php-fpm', { cpuPct: 0.5, memPct: 1 }),
    proc(201, 200, 'php-fpm', { cpuPct: 20, memPct: 3 }),
    proc(202, 200, 'php-fpm', { cpuPct: 30, memPct: 3 }),
    proc(300, 1, 'mysqld', { cpuPct: 25, memPct: 40 }),
    proc(101, 100, 'sshd', { cpuPct: 0.2, memPct: 0.1 }),
    proc(102, 101, 'bash', { cpuPct: 0, memPct: 0.1 })
  ]

  it('cha trước, con ngay sau, thụt theo cấp', () => {
    const rows = buildProcessTree(fleet, { sortBy: 'cpu' })
    expect(shape(rows)).toEqual(['1@0', '200@1', '202@2', '201@2', '300@1', '100@1', '101@2', '102@3', '2@0', '20@1'])
    // Không tiến trình nào bị mất hay lặp
    expect(rows.map((r) => r.proc.pid).sort((a, b) => a - b)).toEqual(fleet.map((p) => p.pid).sort((a, b) => a - b))
  })

  it('anh em xếp theo TỔNG cả nhánh: master nhẹ với worker nặng đứng trên một tiến trình đơn', () => {
    const rows = buildProcessTree(fleet, { sortBy: 'cpu' })
    const fpm = rows.find((r) => r.proc.pid === 200)!
    // 0.5 + 20 + 30 — master chỉ dùng 0.5% nhưng cả nhánh dùng nhiều hơn mysqld (25%)
    expect(fpm).toMatchObject({ cpuTotal: 50.5, memTotal: 7, descendants: 2 })
    expect(rows.findIndex((r) => r.proc.pid === 200)).toBeLessThan(rows.findIndex((r) => r.proc.pid === 300))
    // Theo RAM thì thứ tự đảo lại
    const byMem = buildProcessTree(fleet, { sortBy: 'mem' })
    expect(byMem.findIndex((r) => r.proc.pid === 300)).toBeLessThan(byMem.findIndex((r) => r.proc.pid === 200))
  })

  it('tổng của gốc gồm mọi cấp con cháu, làm tròn một chữ số', () => {
    const root = buildProcessTree(fleet, { sortBy: 'cpu' })[0]!
    expect(root.proc.pid).toBe(1)
    expect(root.descendants).toBe(7)
    // 0.1 (systemd) + 0.1 + 0.2 + 0 (nhánh sshd) + 50.5 (nhánh php-fpm) + 25 (mysqld)
    expect(root.cpuTotal).toBe(75.9)
    expect(root.memTotal).toBe(47.5)
    // Lá: tổng = chính nó
    const leaf = buildProcessTree(fleet, { sortBy: 'cpu' }).find((r) => r.proc.pid === 300)!
    expect(leaf).toMatchObject({ cpuTotal: 25, descendants: 0, collapsed: false })
  })

  it('thu gọn thì ẩn con cháu nhưng vẫn giữ tổng của nhánh', () => {
    const rows = buildProcessTree(fleet, { sortBy: 'cpu', collapsed: new Set([200, 2]) })
    expect(shape(rows)).toEqual(['1@0', '200@1', '300@1', '100@1', '101@2', '102@3', '2@0'])
    expect(rows.find((r) => r.proc.pid === 200)).toMatchObject({ collapsed: true, cpuTotal: 50.5, descendants: 2 })
    expect(rows.find((r) => r.proc.pid === 2)).toMatchObject({ collapsed: true, descendants: 1 })
    // Thu gọn một lá không có nghĩa gì — không được đánh dấu collapsed
    const leaf = buildProcessTree(fleet, { sortBy: 'cpu', collapsed: new Set([300]) }).find((r) => r.proc.pid === 300)!
    expect(leaf.collapsed).toBe(false)
  })

  it('lọc giữ tiến trình khớp cùng tổ tiên của nó, và mở cả nhánh đang thu gọn', () => {
    const rows = buildProcessTree(fleet, { sortBy: 'cpu', collapsed: new Set([1, 100]), match: (p) => p.command === 'bash' })
    expect(shape(rows)).toEqual(['1@0', '100@1', '101@2', '102@3'])
    expect(rows.every((r) => !r.collapsed)).toBe(true)
  })

  it('lọc không khớp gì thì bảng rỗng', () => {
    expect(buildProcessTree(fleet, { sortBy: 'cpu', match: () => false })).toEqual([])
  })

  it('cha không có trong ảnh chụp (vừa thoát) thì con thành gốc', () => {
    const rows = buildProcessTree([proc(1, 0, 'systemd'), proc(500, 499, 'orphan', { cpuPct: 3 })], { sortBy: 'cpu' })
    expect(shape(rows)).toEqual(['500@0', '1@0'])
  })

  it('vòng lặp PPID không treo và không làm mất tiến trình nào', () => {
    const loop = [proc(1, 0, 'systemd'), proc(10, 11, 'a', { cpuPct: 1 }), proc(11, 10, 'b', { cpuPct: 2 }), proc(12, 11, 'c')]
    const rows = buildProcessTree(loop, { sortBy: 'cpu' })
    expect(rows.map((r) => r.proc.pid).sort((a, b) => a - b)).toEqual([1, 10, 11, 12])
    expect(new Set(rows.map((r) => r.proc.pid)).size).toBe(4)
  })

  it('tiến trình tự nhận mình là cha thì là gốc', () => {
    expect(shape(buildProcessTree([proc(5, 5, 'weird')], { sortBy: 'cpu' }))).toEqual(['5@0'])
  })

  it('PID trùng trong đầu vào chỉ lấy dòng đầu', () => {
    const rows = buildProcessTree([proc(1, 0, 'systemd'), proc(7, 1, 'first'), proc(7, 1, 'second')], { sortBy: 'cpu' })
    expect(rows.map((r) => r.proc.command)).toEqual(['systemd', 'first'])
  })

  it('cây sâu không tràn stack', () => {
    const deep = Array.from({ length: 6000 }, (_, i) => proc(i + 1, i, `p${i + 1}`, { cpuPct: 0.1 }))
    const rows = buildProcessTree(deep, { sortBy: 'cpu' })
    expect(rows).toHaveLength(6000)
    expect(rows[5999]).toMatchObject({ depth: 5999, descendants: 0 })
    expect(rows[0]?.descendants).toBe(5999)
  })

  it('không có tiến trình thì không có dòng nào', () => {
    expect(buildProcessTree([], { sortBy: 'cpu' })).toEqual([])
  })
})

describe('kernelThreadRoot', () => {
  it('nhận ra kthreadd bằng cả PID, PPID và tên', () => {
    expect(kernelThreadRoot([proc(1, 0, 'systemd'), proc(2, 0, 'kthreadd')])).toBe(2)
  })

  it('trong container PID 2 là tiến trình thường — không được coi là luồng nhân', () => {
    expect(kernelThreadRoot([proc(1, 0, 'node'), proc(2, 1, 'sh')])).toBeNull()
    expect(kernelThreadRoot([proc(1, 0, 'tini'), proc(2, 0, 'nginx')])).toBeNull()
    expect(kernelThreadRoot([])).toBeNull()
  })
})

// ───────────────────────── Trang Tiến trình: quét cả máy + chi tiết ─────────────────────────

const SCAN_OUT = [
  'Last login: Mon Dec 14 08:00:01 2026 from 10.20.30.40',
  '@@PS',
  '      1       0 root     Ss    0.0  0.1  11234 12-03:04:05 systemd',
  '    812       1 deploy   Rl   12.5  3.4 204800    02:11:09 java',
  '    813       1 deploy   D     0.1  0.2   4096       05:00 rsync',
  '    900       1 root     Z     0.0  0.0      0       01:00 defunct',
  '@@OS',
  'PRETTY_NAME="AlmaLinux 9.3 (Shamrock Pink)"',
  '@@UP',
  '3628800.55 7000000.12',
  '1.52 1.10 0.98 2/345 12345',
  '@@CPU',
  '8',
  '@@STAT',
  'cpu  4705 356 584 3699176 23060 0 277 0 0 0',
  '@@MEM',
  'MemTotal:       16303428 kB',
  'MemAvailable:    8151714 kB',
  '@@DISK',
  '/dev/mapper/almalinux-root 104806400 52403200 52403200 50% /',
  ''
].join('\n')

describe('processScanCommand / parseProcessScan', () => {
  it('một lệnh, chạy được qua login script, ps đứng đầu và giữ stderr', () => {
    const cmd = processScanCommand()
    expect(cmd).not.toMatch(/\$\(|\$\?|<</)
    expect(cmd).not.toMatch(/["']/)
    expect(cmd.startsWith(`echo @@PS; ${processListCommand()};`)).toBe(true)
  })

  it('đọc tiến trình và thông tin máy, bỏ banner của login script', () => {
    const { processes, host } = parseProcessScan(SCAN_OUT)
    expect(processes.map((p) => `${p.pid}:${p.state}`)).toEqual(['1:Ss', '812:Rl', '813:D', '900:Z'])
    expect(host).toEqual({
      os: 'AlmaLinux 9.3 (Shamrock Pink)',
      uptimeSec: 3628800,
      load1: 1.52,
      cpuCount: 8,
      cpuStat: [4705 + 356 + 584 + 3699176 + 23060 + 0 + 277 + 0, 3699176 + 23060],
      memTotalKb: 16303428,
      memAvailKb: 8151714,
      diskTotalKb: 104806400,
      diskUsedKb: 52403200
    })
  })

  it('server trả kiểu cũ (chỉ có ps) vẫn đọc được tiến trình', () => {
    const { processes, host } = parseProcessScan('  812   1 deploy Rl 12.5 3.4 204800 02:11:09 java\n')
    expect(processes.map((p) => p.pid)).toEqual([812])
    expect(host).toBeNull()
  })

  it('khúc thiếu (container không có df, /proc/stat lạ) thành null, không làm hỏng cả lượt', () => {
    const { host } = parseProcessScan('@@PS\n  2   0 root S 0 0 0 01:00 kthreadd\n@@STAT\nintr 123\n@@DISK\n')
    expect(host).toMatchObject({ cpuStat: null, diskTotalKb: null, diskUsedKb: null, os: null, memTotalKb: null })
  })
})

describe('parseCpuStatLine / hostCpuPct', () => {
  it('CPU% là phần không nhàn giữa hai lần đọc; iowait tính là nhàn', () => {
    const a = parseCpuStatLine('cpu  100 0 100 700 100 0 0 0 0 0')!
    const b = parseCpuStatLine('cpu  200 0 200 1300 300 0 0 0 0 0')!
    expect(a).toEqual([1000, 800])
    // tổng +1000, nhàn +800 → 20%
    expect(hostCpuPct(a, b)).toBe(20)
  })

  it('không đủ hai lần đọc hoặc bộ đếm quay lại thì không đoán', () => {
    expect(hostCpuPct(null, [10, 5])).toBeNull()
    expect(hostCpuPct([1000, 800], [500, 400])).toBeNull()
    expect(hostCpuPct([1000, 800], [1000, 800])).toBeNull()
    expect(parseCpuStatLine('cpu0 1 2 3 4')).toBeNull()
  })
})

describe('processStateCounts / usageByUser', () => {
  it('đếm theo chữ đầu của STAT; I (luồng nhân nhàn) là đang ngủ', () => {
    const list = ['R', 'Rl', 'S', 'Ss', 'I<', 'D', 'T', 't', 'Z'].map((state, i) => proc(i + 2, 1, 'x', { state }))
    expect(processStateCounts(list)).toEqual({ total: 9, running: 2, sleeping: 3, blocked: 1, stopped: 2, zombie: 1 })
  })

  it('cộng CPU / RAM / RSS theo user, xếp theo cột đang chọn', () => {
    const list = [
      proc(10, 1, 'java', { user: 'deploy', cpuPct: 4.1, memPct: 30, rssKb: 3_000_000 }),
      proc(11, 1, 'java', { user: 'deploy', cpuPct: 0.7, memPct: 5.4, rssKb: 500_000 }),
      proc(12, 1, 'sshd', { user: 'root', cpuPct: 9.7, memPct: 1, rssKb: 10_000 })
    ]
    expect(usageByUser(list, 'cpu')).toEqual([
      { user: 'root', count: 1, cpuPct: 9.7, memPct: 1, rssKb: 10_000 },
      { user: 'deploy', count: 2, cpuPct: 4.8, memPct: 35.4, rssKb: 3_500_000 }
    ])
    expect(usageByUser(list, 'mem').map((u) => u.user)).toEqual(['deploy', 'root'])
  })
})

describe('parseEtime / isValidPid', () => {
  it('etime của ps ra giây', () => {
    expect(parseEtime('00:42')).toBe(42)
    expect(parseEtime('02:11:09')).toBe(2 * 3600 + 11 * 60 + 9)
    expect(parseEtime('12-03:04:05')).toBe(12 * 86400 + 3 * 3600 + 4 * 60 + 5)
    expect(parseEtime('abc')).toBeNull()
  })

  it('PID đi thẳng vào dòng lệnh nên chỉ nhận số nguyên hợp lệ', () => {
    expect(isValidPid(812)).toBe(true)
    for (const bad of [0, 1, -5, 1.5, Number.NaN, '812', '812; rm -rf /', 5_000_000]) expect(isValidPid(bad)).toBe(false)
    expect(processDetailCommand(1)).toBeNull()
    expect(processDetailCommand('812; reboot' as unknown as number)).toBeNull()
  })
})

describe('processDetailCommand / parseProcessDetail', () => {
  it('chỉ đọc, chạy được qua login script, không đọc biến môi trường', () => {
    const cmd = processDetailCommand(812)!
    expect(cmd).not.toMatch(/\$\(|\$\?|<</)
    expect(cmd).not.toMatch(/["']/)
    expect(cmd).not.toMatch(/environ/)
    expect(cmd).not.toMatch(/\bkill\b|\brm\b/)
    expect(cmd).toContain('-p 812')
  })

  const DETAIL = [
    '@@INFO',
    '  812     1 deploy   Sl    48   0  4.8 35.4 1468000 9800000 26:55 /usr/bin/java -Xmx4g -jar /opt/app/app.jar --port 8080',
    '@@CG',
    '11:cpuset:/',
    '1:name=systemd:/system.slice/app.service',
    '@@THR',
    '  812  0.0 Sl   java',
    '  830  3.9 Rl   http-nio-8080-e',
    '  831  0.4 Sl   GC Thread#0',
    '@@FDN',
    '57',
    '@@FD',
    'total 0',
    'lr-x------ 1 deploy deploy 64 Dec 14 08:00 0 -> /dev/null',
    'l-wx------ 1 deploy deploy 64 Dec 14 08:00 1 -> /var/log/app/out.log',
    'lrwx------ 1 deploy deploy 64 Dec 14 08:00 5 -> socket:[123456]',
    'lr-x------ 1 deploy deploy 64 Dec 14 08:00 6 -> pipe:[777]',
    'lrwx------ 1 deploy deploy 64 Dec 14 08:00 7 -> anon_inode:[eventpoll]',
    ''
  ].join('\n')

  it('đọc thông tin, dòng lệnh đầy đủ, service, luồng nặng nhất trước và file đang mở', () => {
    const d = parseProcessDetail(DETAIL)!
    expect(d).toMatchObject({
      pid: 812,
      ppid: 1,
      user: 'deploy',
      state: 'Sl',
      threads: 48,
      nice: '0',
      cpuPct: 4.8,
      memPct: 35.4,
      rssKb: 1468000,
      vszKb: 9800000,
      elapsed: '26:55',
      args: '/usr/bin/java -Xmx4g -jar /opt/app/app.jar --port 8080',
      unit: 'app.service',
      fdCount: 57,
      fdDenied: false
    })
    expect(d.threadList.map((x) => x.name)).toEqual(['http-nio-8080-e', 'GC Thread#0', 'java'])
    expect(d.fds.map((f) => `${f.fd}:${f.kind}`)).toEqual(['0:device', '1:file', '5:socket', '6:pipe', '7:other'])
  })

  it('thiếu quyền đọc /proc/PID/fd thì báo thiếu quyền, không phải "0 file"', () => {
    const d = parseProcessDetail(
      ['@@INFO', '  900  1 admin S 1 0 0.0 0.1 2048 9000 01:00 sleep 100', '@@FDN', '0', '@@FD', "ls: cannot open directory '/proc/900/fd': Permission denied"].join('\n')
    )!
    expect(d.fdDenied).toBe(true)
    expect(d.fdCount).toBeNull()
    expect(d.fds).toEqual([])
    expect(d.unit).toBeNull()
  })

  it('tiến trình đã thoát (ps không in gì) thì null', () => {
    expect(parseProcessDetail('@@INFO\n@@CG\n@@THR\n@@FDN\n0\n@@FD\n')).toBeNull()
  })
})

describe('systemdUnitFromCgroup', () => {
  it('cgroup v1 và v2', () => {
    expect(systemdUnitFromCgroup('12:memory:/system.slice/nginx.service\n1:name=systemd:/system.slice/nginx.service')).toBe('nginx.service')
    expect(systemdUnitFromCgroup('0::/system.slice/php-fpm.service')).toBe('php-fpm.service')
  })

  it('phiên đăng nhập, container hay không có systemd thì không có service để khởi động lại', () => {
    expect(systemdUnitFromCgroup('0::/user.slice/user-1000.slice/user@1000.service/app.slice/x.service')).toBeNull()
    expect(systemdUnitFromCgroup('1:name=systemd:/user.slice/user-1000.slice/session-3.scope')).toBeNull()
    expect(systemdUnitFromCgroup('0::/system.slice/docker-0123abcd.scope')).toBeNull()
    expect(systemdUnitFromCgroup('0::/')).toBeNull()
    expect(systemdUnitFromCgroup('')).toBeNull()
  })
})
