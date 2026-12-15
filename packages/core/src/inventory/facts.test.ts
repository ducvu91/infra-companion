import { describe, expect, test } from 'vitest'
import {
  diffFacts,
  emptyFacts,
  factsMemUsedPct,
  filterFactsRows,
  formatMb,
  formatUptime,
  inventoryChips,
  inventoryHealth,
  inventoryRole,
  inventoryTotals,
  osFamily,
  type HostFactsDto,
  type InvLive
} from '@infra/shared'
import { FACTS_COMMAND, factsToCsv, parseFacts, splitSections } from './facts'

/** Fixture: output giả lập của một máy Ubuntu — CHỈ địa chỉ tài liệu (10.20.30.x, 203.0.113.x). */
const OUTPUT = `Welcome banner from login script
@@hostname
app-01
@@os
PRETTY_NAME="Ubuntu 22.04.4 LTS"
NAME="Ubuntu"
VERSION_ID="22.04"
@@kernel
5.15.0-105-generic
@@arch
x86_64
@@cpu
4
@@mem
MemTotal:        8123456 kB
MemFree:          612000 kB
MemAvailable:    2031864 kB
@@load
1.52 1.10 0.98 2/311 12345
@@disk
Filesystem     1024-blocks     Used Available Capacity Mounted on
/dev/sda1         40000000 18000000  20000000      47% /
@@disks
Filesystem     1024-blocks     Used Available Capacity Mounted on
/dev/sda1         40000000 18000000  20000000      47% /
tmpfs              4061728        0   4061728       0% /dev/shm
/dev/sdb1        104857600 52428800  52428800      50% /data
/dev/sdb1        104857600 52428800  52428800      50% /var/lib/docker
overlay           40000000 18000000  20000000      47% /var/lib/docker/overlay2/x/merged
/dev/loop3           65536    65536         0     100% /snap/core20/2318
@@uptime
1063412.35 4123456.00
@@ip
10.20.30.40 203.0.113.10 fe80::1
@@ports
LISTEN 0      128          0.0.0.0:22        0.0.0.0:*
LISTEN 0      511          0.0.0.0:80        0.0.0.0:*
LISTEN 0      511          0.0.0.0:443       0.0.0.0:*
LISTEN 0      80         127.0.0.1:3306      0.0.0.0:*
LISTEN 0      128             [::]:22           [::]:*
@@virt
kvm
@@reboot
yes
@@php
PHP 8.3.6 (cli) (built: Apr 15 2024 19:21:47) (NTS)
Copyright (c) The PHP Group
@@nginx
nginx version: nginx/1.24.0 (Ubuntu)
@@apache
@@mysql
mysqld  Ver 8.0.36-0ubuntu0.22.04.1 for Linux on x86_64 ((Ubuntu))
@@node
v20.11.1
@@docker
Docker version 26.1.3, build b72abbb
@@python
Python 3.10.12
@@end
`

describe('FACTS_COMMAND', () => {
  test('một dòng, không $(...) / $? / heredoc, có đánh dấu từng mục và @@end', () => {
    expect(FACTS_COMMAND).not.toMatch(/\$\(|\$\?|<</)
    expect(FACTS_COMMAND.split('\n')).toHaveLength(1)
    expect(FACTS_COMMAND).toContain('echo @@os; cat /etc/os-release')
    // không quote: mỗi hop login-script bọc thêm một lớp và bóc mất
    expect(FACTS_COMMAND).not.toMatch(/["']/)
    expect(FACTS_COMMAND.endsWith('echo @@end')).toBe(true)
  })
})

describe('splitSections / parseFacts', () => {
  test('cắt đúng mục, bỏ banner trước dấu đầu', () => {
    const sec = splitSections(OUTPUT)
    expect(sec['hostname']).toBe('app-01')
    expect(sec['apache']).toBe('')
    expect(sec['end']).toBeUndefined()
    expect(Object.keys(sec)).not.toContain('Welcome')
  })

  test('parse đủ facts của máy Ubuntu mẫu', () => {
    const f = parseFacts(OUTPUT)
    expect(f.hostname).toBe('app-01')
    expect(f.os).toBe('Ubuntu 22.04.4 LTS')
    expect(f.kernel).toBe('5.15.0-105-generic')
    expect(f.arch).toBe('x86_64')
    expect(f.cpuCount).toBe(4)
    expect(f.memTotalMb).toBe(7933)
    expect(f.memAvailMb).toBe(1984)
    expect(f.load1).toBe(1.52)
    expect(f.diskRootPct).toBe(47)
    // /dev/sda1 + /dev/sdb1 một lần (bind mount lặp lại), bỏ tmpfs, overlay, /dev/loop
    expect(f.diskTotalMb).toBe(Math.round((40_000_000 + 104_857_600) / 1024))
    expect(f.uptimeSec).toBe(1_063_412)
    expect(f.ipv4).toEqual(['10.20.30.40', '203.0.113.10'])
    expect(f.listenPorts).toEqual([22, 80, 443, 3306])
    expect(f.virt).toBe('kvm')
    expect(f.rebootRequired).toBe(true)
    expect(f.versions).toEqual({ php: '8.3.6', nginx: '1.24.0', mysql: '8.0.36-0ubuntu0.22.04.1', node: '20.11.1', docker: '26.1.3', python: '3.10.12' })
  })

  test('thiếu lệnh → null/rỗng, không ném; "command not found" bị coi là không có', () => {
    const f = parseFacts('@@hostname\n@@os\nNAME="Alpine Linux"\nVERSION_ID=3.19.1\n@@virt\nnone\n@@php\nsh: php: not found\n@@ports\ntcp 0 0 0.0.0.0:22 0.0.0.0:* LISTEN\n@@end')
    expect(f.hostname).toBeNull()
    expect(f.os).toBe('Alpine Linux 3.19.1')
    expect(f.virt).toBeNull()
    expect(f.versions['php']).toBeUndefined()
    expect(f.listenPorts).toEqual([22]) // netstat format
    expect(f.rebootRequired).toBe(false)
    expect(f.memAvailMb).toBeNull()
    expect(f.load1).toBeNull()
    expect(f.diskTotalMb).toBeNull()
  })

  test('MariaDB qua client mysql: lấy Distrib, không lấy "Ver 15.1" của client', () => {
    const f = parseFacts('@@mysql\nmysql  Ver 15.1 Distrib 10.11.6-MariaDB, for debian-linux-gnu (x86_64)\n@@end')
    expect(f.versions['mysql']).toBe('10.11.6-MariaDB')
  })

  test('output rỗng → emptyFacts', () => {
    expect(parseFacts('')).toEqual(emptyFacts())
  })
})

describe('diffFacts / filterFactsRows / factsToCsv / formatUptime', () => {
  const base = parseFacts(OUTPUT)

  test('diff: chỉ trường đổi, uptime/RAM trống/load bỏ qua, version thêm/mất đều ra', () => {
    const next = { ...base, kernel: '5.15.0-110-generic', uptimeSec: 5, memAvailMb: 10, load1: 9, versions: { ...base.versions, php: '8.3.8', docker: undefined as unknown as string } }
    delete (next.versions as Record<string, string>)['docker']
    const changes = diffFacts(base, next)
    expect(changes.map((c) => c.field)).toEqual(['kernel', 'versions.docker', 'versions.php'])
    expect(changes[2]).toEqual({ field: 'versions.php', before: '8.3.6', after: '8.3.8' })
    expect(changes[1]).toEqual({ field: 'versions.docker', before: '26.1.3', after: '' })
    expect(diffFacts(null, base)).toEqual([])
  })

  test('lọc AND theo từ, không phân biệt hoa thường, cổng gõ dạng :3306', () => {
    const rows = [
      { label: 'app-01', facts: base },
      { label: 'db-01', facts: { ...base, versions: { mysql: '10.11.6-MariaDB' }, listenPorts: [22, 3306] } }
    ]
    expect(filterFactsRows(rows, 'php 8.3').map((r) => r.label)).toEqual(['app-01'])
    expect(filterFactsRows(rows, 'MariaDB').map((r) => r.label)).toEqual(['db-01'])
    expect(filterFactsRows(rows, ':3306').map((r) => r.label)).toEqual(['app-01', 'db-01'])
    expect(filterFactsRows(rows, 'ubuntu kvm reboot')).toHaveLength(2)
    expect(filterFactsRows(rows, '')).toHaveLength(2)
    expect(filterFactsRows(rows, 'windows')).toEqual([])
  })

  test('CSV: header cố định + cột phiên bản, escape dấu phẩy/nháy', () => {
    const csv = factsToCsv([{ label: 'app, "one"', hostId: 'h1', collectedAt: 0, facts: base }])
    const [header, row] = csv.trimEnd().split('\n')
    // cột mới (disk_total_mb) nằm CUỐI: script đọc theo vị trí cột cũ không lệch
    expect(header).toBe('label,hostname,os,kernel,arch,cpu,mem_mb,disk_root_pct,uptime_sec,ipv4,listen_ports,virt,reboot_required,php,nginx,apache,mysql,node,docker,python,collected_at,disk_total_mb')
    expect(row).toContain('"app, ""one""",app-01,Ubuntu 22.04.4 LTS,5.15.0-105-generic,x86_64,4,7933,47,1063412,10.20.30.40 203.0.113.10,22 80 443 3306,kvm,yes,8.3.6,1.24.0,,8.0.36-0ubuntu0.22.04.1,20.11.1,26.1.3,3.10.12,1970-01-01T00:00:00.000Z,141463')
  })

  test('formatUptime', () => {
    expect(formatUptime(null)).toBe('')
    expect(formatUptime(1_063_412)).toBe('12d 7h')
    expect(formatUptime(12_000)).toBe('3h 20m')
  })
})

describe('thẻ Inventory: chip, vai trò, trạng thái, tổng', () => {
  const f = (over: Partial<HostFactsDto>): HostFactsDto => ({ ...emptyFacts(), ...over })
  const keys = (x: HostFactsDto): string[] => inventoryChips(x).map((c) => c.key)

  test('chip: phiên bản + cổng chắc chắn; MySQL theo CỔNG (máy chỉ có client không tính), python bỏ', () => {
    const web = parseFacts(OUTPUT)
    expect(keys(web)).toEqual(['nginx', 'php', 'node', 'docker', 'mysql'])
    expect(inventoryChips(web).find((c) => c.key === 'mysql')?.version).toBe('8.0.36-0ubuntu0.22.04.1')
    expect(keys(f({ versions: { mysql: '10.11.6-MariaDB' }, listenPorts: [22] }))).toEqual([])
    expect(keys(f({ listenPorts: [22, 6379, 11211, 8009, 5672] }))).toEqual(['tomcat', 'rabbitmq', 'redis', 'memcached'])
    expect(keys(f({ listenPorts: [80, 443, 8080] }))).toEqual([])
  })

  test('vai trò: runtime app > web > db > cache > php > chung', () => {
    const role = (x: HostFactsDto): string => inventoryRole(inventoryChips(x))
    expect(role(f({ versions: { nginx: '1.24' }, listenPorts: [8009, 3306] }))).toBe('app')
    expect(role(f({ versions: { nginx: '1.24', php: '8.3' }, listenPorts: [3306] }))).toBe('web')
    expect(role(f({ listenPorts: [3306] }))).toBe('db')
    expect(role(f({ listenPorts: [6379, 11211] }))).toBe('cache')
    expect(role(f({ versions: { php: '8.3' } }))).toBe('app')
    expect(role(f({ versions: { python: '3.10' } }))).toBe('generic')
  })

  test('% RAM dùng = (tổng − còn dùng được) / tổng; thiếu số → null', () => {
    expect(factsMemUsedPct(f({ memTotalMb: 8000, memAvailMb: 2000 }))).toBe(75)
    expect(factsMemUsedPct(f({ memTotalMb: 8000 }))).toBeNull()
    expect(factsMemUsedPct(f({ memTotalMb: 0, memAvailMb: 0 }))).toBeNull()
  })

  const NOW = 1_000_000_000
  const ok = f({ cpuCount: 4, load1: 1, memTotalMb: 8000, memAvailMb: 4000, diskRootPct: 40 })
  const live = (over: Partial<InvLive>): InvLive => ({ ok: true, ts: NOW - 5_000, cpuPct: 20, load1: 1, cpuCount: 4, memUsedPct: 30, diskUsedPct: 41, ...over })

  test('trạng thái: vừa thu → online, thu cũ → stale, chưa thu → none, thu lỗi → offline', () => {
    expect(inventoryHealth({ facts: ok, collectedAt: NOW - 60_000, failed: false, live: null, now: NOW }).status).toBe('online')
    expect(inventoryHealth({ facts: ok, collectedAt: NOW - 3_600_000, failed: false, live: null, now: NOW }).status).toBe('stale')
    expect(inventoryHealth({ facts: null, collectedAt: null, failed: false, live: null, now: NOW }).status).toBe('none')
    expect(inventoryHealth({ facts: ok, collectedAt: NOW - 3_600_000, failed: true, live: null, now: NOW }).status).toBe('offline')
  })

  test('số đo sống thắng số của lần thu; Monitoring báo mất → offline; số sống quá cũ thì bỏ', () => {
    const h = inventoryHealth({ facts: ok, collectedAt: NOW - 3_600_000, failed: false, live: live({}), now: NOW })
    expect(h).toMatchObject({ status: 'online', live: true, cpu: 20, cpuKind: 'cpu', mem: 30, disk: 41 })
    expect(inventoryHealth({ facts: ok, collectedAt: NOW, failed: false, live: live({ ok: false }), now: NOW }).status).toBe('offline')
    // Monitoring đang chạy tốt thì lỗi thu cũ trong phiên không kéo máy về offline
    expect(inventoryHealth({ facts: ok, collectedAt: NOW, failed: true, live: live({}), now: NOW }).status).toBe('online')
    const old = inventoryHealth({ facts: ok, collectedAt: NOW - 3_600_000, failed: false, live: live({ ts: NOW - 10 * 60_000 }), now: NOW })
    expect(old).toMatchObject({ status: 'stale', live: false, cpu: 25, cpuKind: 'load', mem: 50, disk: 40 })
    // lần poll đầu chưa có CPU thật → load/số lõi
    expect(inventoryHealth({ facts: ok, collectedAt: NOW, failed: false, live: live({ cpuPct: null, load1: 6 }), now: NOW })).toMatchObject({ cpu: 150, cpuKind: 'load' })
  })

  test('cảnh báo: CPU/load, RAM, đĩa, cần reboot — kể cả khi chỉ có số cũ', () => {
    const h = inventoryHealth({ facts: { ...ok, load1: 5, memAvailMb: 400, diskRootPct: 91, rebootRequired: true }, collectedAt: NOW - 3_600_000, failed: false, live: null, now: NOW })
    expect(h.status).toBe('warning')
    expect(h.warns).toEqual(['cpu', 'mem', 'disk', 'reboot'])
    expect(inventoryHealth({ facts: ok, collectedAt: NOW, failed: false, live: live({ cpuPct: 89.9 }), now: NOW }).warns).toEqual([])
    expect(inventoryHealth({ facts: ok, collectedAt: NOW, failed: false, live: live({ cpuPct: 95 }), now: NOW }).warns).toEqual(['cpu'])
  })

  test('họ hệ điều hành và tổng của fleet', () => {
    expect(osFamily('AlmaLinux 9.3 (Shamrock Pink)')).toBe('AlmaLinux 9')
    expect(osFamily('Ubuntu 22.04.4 LTS')).toBe('Ubuntu 22')
    expect(osFamily('CentOS Linux 7 (Core)')).toBe('CentOS Linux 7')
    expect(osFamily('Debian GNU/Linux 12 (bookworm)')).toBe('Debian GNU/Linux 12')
    expect(osFamily('Arch Linux')).toBe('Arch Linux')
    expect(osFamily(null)).toBeNull()
    const t = inventoryTotals([
      f({ os: 'Ubuntu 22.04.4 LTS', cpuCount: 4, memTotalMb: 8192, diskTotalMb: 40_000 }),
      f({ os: 'Ubuntu 22.04.3 LTS', cpuCount: 8, memTotalMb: 16_384, diskTotalMb: 100_000 }),
      f({ os: 'AlmaLinux 9.3', cpuCount: 2, memTotalMb: 4096 })
    ])
    expect(t).toEqual({ collected: 3, cpu: 14, memMb: 28_672, diskMb: 140_000, diskMissing: 1, topOs: { name: 'Ubuntu 22', n: 2 } })
    expect(inventoryTotals([]).topOs).toBeNull()
  })

  test('formatMb và tìm theo tên phần mềm đoán từ cổng', () => {
    expect(formatMb(null)).toBe('')
    expect(formatMb(980)).toBe('980 MB')
    expect(formatMb(8123)).toBe('7.9 GB')
    expect(formatMb(200 * 1024)).toBe('200 GB')
    expect(formatMb(2.1 * 1024 * 1024)).toBe('2.1 TB')
    const rows = [{ label: 'cache-01', facts: f({ listenPorts: [6379] }) }, { label: 'web-01', facts: f({ versions: { nginx: '1.24' } }) }]
    expect(filterFactsRows(rows, 'redis').map((r) => r.label)).toEqual(['cache-01'])
  })
})
