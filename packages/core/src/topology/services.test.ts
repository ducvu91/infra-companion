import { describe, expect, it } from 'vitest'
import {
  SERVICE_TREND_MAX_POINTS,
  SERVICE_TREND_WINDOW_MS,
  appendServiceTrend,
  countServiceCategories,
  countServiceTones,
  parseServiceScan,
  parseServices,
  serviceActionCommand,
  serviceCategory,
  serviceHealthPct,
  serviceLogsCommand,
  serviceScanCommand,
  splitTrendRuns,
  trendPointFrom,
  type ServiceTrendPointDto
} from '@infra/shared'

// Output dựng tay theo đúng dạng systemd 219 (CentOS 7) và 252 (AlmaLinux 9). Tên máy là mẫu.
const SCAN = [
  'Last login: Mon Dec 14 09:00:00 2026 from gate-01', // banner login script trước khúc đầu
  '@@SYS',
  'degraded',
  '@@OS',
  'PRETTY_NAME="AlmaLinux 9.3 (Shamrock Pink)"',
  '@@UP',
  '1036800.52 4100000.11',
  '1.50 1.20 0.90 2/345 6789',
  '@@CPU',
  '4',
  '@@MEM',
  'MemTotal:       16000000 kB',
  'MemAvailable:    4000000 kB',
  '@@DISK',
  '/dev/mapper/almalinux-root  52403200 12345678 40057522  24% /',
  '@@FILES',
  'nginx.service                 enabled         disabled',
  'certbot-renew.service         disabled        disabled',
  'getty@.service                enabled         enabled',
  'cups.service                  disabled',
  '@@UNITS',
  'nginx.service          loaded active   running Nginx web server',
  '● certbot-renew.service loaded failed   failed  Certbot renewal',
  'getty@tty1.service     loaded active   running Getty on tty1',
  'kdump.service          loaded active   exited  Crash recovery kernel arming',
  'cups.service           loaded inactive dead    CUPS Scheduler',
  'mystery.service        not-found inactive dead mystery.service'
].join('\r\n')

describe('serviceScanCommand', () => {
  it('chỉ dùng cú pháp đi được qua login script', () => {
    const cmd = serviceScanCommand()
    expect(cmd).not.toContain('$(')
    expect(cmd).not.toContain('$?')
    expect(cmd).not.toContain('<<')
    expect(cmd).not.toContain('`')
    expect(cmd).toContain('echo @@UNITS')
    // lệnh cuối không nuốt stderr: server không có systemd phải hiện lỗi thật
    expect(cmd.endsWith('--no-pager')).toBe(true)
  })
})

describe('parseServiceScan', () => {
  const r = parseServiceScan(SCAN)

  it('đọc thông tin máy, bỏ qua banner trước khúc đầu', () => {
    expect(r.host).toEqual({
      systemState: 'degraded',
      os: 'AlmaLinux 9.3 (Shamrock Pink)',
      uptimeSec: 1036800,
      load1: 1.5,
      cpuCount: 4,
      memUsedPct: 75,
      diskUsedPct: 24
    })
  })

  it('đọc service kèm trạng thái unit file, instance lấy của template', () => {
    expect(r.services.map((s) => [s.unit, s.active, s.sub, s.enabled])).toEqual([
      ['nginx.service', 'active', 'running', 'enabled'],
      ['certbot-renew.service', 'failed', 'failed', 'disabled'],
      ['getty@tty1.service', 'active', 'running', 'enabled'],
      ['kdump.service', 'active', 'exited', null],
      ['cups.service', 'inactive', 'dead', 'disabled'],
      ['mystery.service', 'inactive', 'dead', null]
    ])
    expect(r.services[0]!.description).toBe('Nginx web server')
  })

  it('output kiểu cũ (không có dòng @@) vẫn đọc được danh sách service', () => {
    const old = parseServiceScan('nginx.service loaded active running Nginx\ncups.service loaded inactive dead CUPS')
    expect(old.services.map((s) => s.unit)).toEqual(['nginx.service', 'cups.service'])
    expect(old.host.systemState).toBeNull()
    expect(old.host.cpuCount).toBeNull()
  })

  it('khúc thiếu hoặc rác thì để null, không đoán', () => {
    const p = parseServiceScan('@@SYS\nbash: systemctl: command not found\n@@DISK\nfoo\n@@MEM\nMemTotal: 0 kB\n@@UNITS\n')
    expect(p.host.systemState).toBeNull()
    expect(p.host.diskUsedPct).toBeNull()
    expect(p.host.memUsedPct).toBeNull()
    expect(p.services).toEqual([])
  })

  it('parseServices giữ nguyên hành vi cũ với dấu ● đầu dòng', () => {
    expect(parseServices('● a.service loaded failed failed A\n  b.service loaded active running B b')).toEqual([
      { unit: 'a.service', active: 'failed', sub: 'failed', description: 'A' },
      { unit: 'b.service', active: 'active', sub: 'running', description: 'B b' }
    ])
  })
})

describe('serviceActionCommand', () => {
  it('chỉ dựng lệnh trong danh sách cố định', () => {
    expect(serviceActionCommand('restart', 'nginx.service')).toBe('systemctl restart nginx.service')
    expect(serviceActionCommand('enable', 'nginx.service')).toBe('systemctl enable nginx.service')
    expect(serviceActionCommand('disable', 'cups.service')).toBe('systemctl disable cups.service')
    expect(serviceActionCommand('daemon-reload', null)).toBe('systemctl daemon-reload')
    expect(serviceActionCommand('mask' as never, 'nginx.service')).toBeNull()
  })

  it('từ chối tên unit có thể chèn lệnh', () => {
    for (const bad of ['nginx; rm -rf /', 'a b', '$(id)', "x'y", 'a|b', '', 'a\nb']) {
      expect(serviceActionCommand('restart', bad)).toBeNull()
      expect(serviceLogsCommand(bad)).toBeNull()
    }
    expect(serviceActionCommand('restart', undefined)).toBeNull()
  })

  it('tên có `\\x2d` được bọc nháy để shell không nuốt dấu `\\`', () => {
    expect(serviceActionCommand('start', 'systemd-fsck@dev-disk-by\\x2duuid.service')).toBe(
      "systemctl start 'systemd-fsck@dev-disk-by\\x2duuid.service'"
    )
    expect(serviceLogsCommand('nginx.service')).toBe('journalctl -u nginx.service -n 120 --no-pager 2>&1 | tail -n 120')
  })
})

describe('đếm & sức khoẻ', () => {
  it('đếm theo 4 nhóm', () => {
    expect(countServiceTones(parseServiceScan(SCAN).services)).toEqual({ running: 2, active: 1, stopped: 2, failed: 1 })
  })

  it('% khoẻ không tính service dừng và làm tròn xuống', () => {
    expect(serviceHealthPct({ running: 29, active: 29, stopped: 60, failed: 1 })).toBe(98)
    // 1 lỗi trong 300: làm tròn thường ra 100%, làm tròn xuống ra 99%
    expect(serviceHealthPct({ running: 299, active: 0, stopped: 0, failed: 1 })).toBe(99)
    expect(serviceHealthPct({ running: 10, active: 0, stopped: 5, failed: 0 })).toBe(100)
    expect(serviceHealthPct({ running: 0, active: 0, stopped: 7, failed: 0 })).toBeNull()
  })
})

describe('serviceCategory', () => {
  it.each([
    ['nginx.service', 'web'],
    ['httpd.service', 'web'],
    ['php8.1-fpm.service', 'web'],
    ['php-fpm.service', 'web'],
    ['tomcat.service', 'web'],
    ['mysqld.service', 'database'],
    ['mariadb.service', 'database'],
    ['mysql@replica.service', 'database'],
    ['postgresql-15.service', 'database'],
    ['redis.service', 'database'],
    ['docker.service', 'container'],
    ['containerd.service', 'container'],
    ['node_exporter.service', 'monitoring'],
    ['mysqld_exporter.service', 'monitoring'],
    ['zabbix-agent2.service', 'monitoring'],
    ['firewalld.service', 'security'],
    ['auditd.service', 'security'],
    ['certbot-renew.service', 'security'],
    ['sshd.service', 'network'],
    ['NetworkManager.service', 'network'],
    ['systemd-resolved.service', 'network'],
    ['postfix.service', 'network'],
    ['crond.service', 'system'],
    ['chronyd.service', 'system'],
    ['systemd-journald.service', 'system'],
    ['getty@tty1.service', 'system'],
    ['dbus-broker.service', 'system'],
    ['tuned.service', 'system'],
    ['myapp-worker.service', 'other']
  ])('%s → %s', (unit, cat) => {
    expect(serviceCategory(unit)).toBe(cat)
  })

  it('đếm đủ mọi nhóm, kể cả nhóm 0', () => {
    const c = countServiceCategories([{ unit: 'nginx.service' }, { unit: 'crond.service' }, { unit: 'x.service' }])
    expect(c).toEqual({ web: 1, database: 0, container: 0, monitoring: 0, security: 0, network: 0, system: 1, other: 1 })
  })
})

describe('xu hướng 24 giờ', () => {
  const counts = { running: 3, active: 1, stopped: 2, failed: 0 }
  const pt = (ts: number, failed = 0): ServiceTrendPointDto => ({ ...trendPointFrom(ts, { ...counts, failed }, null) })

  it('tính load % theo số nhân', () => {
    const p = trendPointFrom(1, counts, { ...parseServiceScan(SCAN).host })
    expect(p.loadPct).toBe(37.5)
    expect(p.memPct).toBe(75)
    expect(trendPointFrom(1, counts, null).loadPct).toBeNull()
  })

  it('bỏ điểm ngoài 24 giờ và điểm tương lai, gộp điểm quá sát', () => {
    const t0 = 10 * SERVICE_TREND_WINDOW_MS
    let s: ServiceTrendPointDto[] = []
    s = appendServiceTrend(s, pt(t0 - SERVICE_TREND_WINDOW_MS - 1))
    s = appendServiceTrend(s, pt(t0 - 120_000))
    s = appendServiceTrend(s, pt(t0 - 60_000))
    s = appendServiceTrend(s, pt(t0 + 999_999)) // đồng hồ bị chỉnh tới…
    s = appendServiceTrend(s, pt(t0, 1)) // …rồi chỉnh lùi: điểm "tương lai" bị bỏ
    expect(s.map((p) => p.ts)).toEqual([t0 - 120_000, t0 - 60_000, t0])
    s = appendServiceTrend(s, pt(t0 + 20_000, 2)) // bấm làm mới ngay: thay điểm cuối
    expect(s.map((p) => [p.ts, p.failed])).toEqual([
      [t0 - 120_000, 0],
      [t0 - 60_000, 0],
      [t0 + 20_000, 2]
    ])
  })

  it('có trần số điểm', () => {
    let s: ServiceTrendPointDto[] = []
    for (let i = 0; i < SERVICE_TREND_MAX_POINTS + 20; i++) s = appendServiceTrend(s, pt(i * 55_000))
    expect(s).toHaveLength(SERVICE_TREND_MAX_POINTS)
    expect(s[s.length - 1]!.ts).toBe((SERVICE_TREND_MAX_POINTS + 19) * 55_000)
  })

  it('ngắt đoạn ở khoảng trống dài', () => {
    const runs = splitTrendRuns([{ ts: 0 }, { ts: 60_000 }, { ts: 120_000 }, { ts: 3_600_000 }, { ts: 3_660_000 }])
    expect(runs.map((r) => r.length)).toEqual([3, 2])
    expect(splitTrendRuns([])).toEqual([])
  })
})
