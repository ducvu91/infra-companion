/**
 * Trang Services (systemd): lệnh quét, parse, đếm, phân loại, xu hướng. Toàn bộ là hàm thuần để có
 * test (`packages/core/src/topology/services.test.ts`); main và renderer chỉ gọi lại.
 *
 * Một lượt quét = MỘT lệnh exec trả về nhiều khúc, mỗi khúc mở bằng một dòng `@@TÊN`. Đọc OS, uptime,
 * load, RAM, ổ đĩa ngay trong lượt đó để trang này tự đủ thông tin, không bắt người dùng bật
 * Monitoring hay chạy Kiểm kê trước.
 */
import type { ServiceActionDto, ServiceHostInfoDto, ServiceInfoDto, ServiceTrendPointDto } from './types'
import { serviceTone, type ServiceTone } from './charts'

/**
 * Tên unit hợp lệ. Main kiểm lại trước mọi lệnh ghi, để IPC này không thành "chạy lệnh bất kỳ".
 * Có dấu `\` vì systemd mã hoá ký tự đặc biệt kiểu `\x2d` trong tên unit.
 */
export const SERVICE_UNIT_PATTERN = /^[A-Za-z0-9@._:\\-]+$/

const SECTIONS = ['SYS', 'OS', 'UP', 'CPU', 'MEM', 'DISK', 'FILES', 'UNITS'] as const
type Section = (typeof SECTIONS)[number]

/**
 * Lệnh quét. Chỉ dùng `;`, `|` và `2>/dev/null`: không `$(...)`, `$?`, heredoc, vì host đi qua
 * login script bọc thêm một lớp quote ở mỗi hop. Lệnh cuối không nuốt stderr, để server không có
 * systemd vẫn hiện lỗi thật của nó.
 */
export function serviceScanCommand(): string {
  return [
    'echo @@SYS',
    'systemctl is-system-running 2>/dev/null',
    'echo @@OS',
    'grep -m1 ^PRETTY_NAME= /etc/os-release 2>/dev/null',
    'echo @@UP',
    'cat /proc/uptime /proc/loadavg 2>/dev/null',
    'echo @@CPU',
    'nproc 2>/dev/null',
    'echo @@MEM',
    'grep -e ^MemTotal: -e ^MemAvailable: /proc/meminfo 2>/dev/null',
    'echo @@DISK',
    'df -P / 2>/dev/null | tail -n 1',
    'echo @@FILES',
    'systemctl list-unit-files --type=service --no-legend --no-pager 2>/dev/null',
    'echo @@UNITS',
    'systemctl list-units --type=service --all --plain --no-legend --no-pager'
  ].join('; ')
}

/** Parse output `systemctl list-units --type=service --all --plain --no-legend`. */
export function parseServices(stdout: string): ServiceInfoDto[] {
  const out: ServiceInfoDto[] = []
  for (const line of stdout.split('\n')) {
    // Cột: UNIT LOAD ACTIVE SUB DESCRIPTION… (● đầu dòng ở unit failed — --plain vẫn giữ)
    const m = line
      .replace(/^[●○*]\s*/, '')
      .trim()
      .match(/^(\S+\.service)\s+(\S+)\s+(\S+)\s+(\S+)\s*(.*)$/)
    if (!m) continue
    out.push({ unit: m[1]!, active: m[3]!, sub: m[4]!, description: m[5] ?? '' })
  }
  return out
}

/** `unit-file STATE [PRESET]` → map tên → trạng thái. systemd cũ (CentOS 7) chỉ có 2 cột. */
export function parseUnitFiles(stdout: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const line of stdout.split('\n')) {
    const m = line.trim().match(/^(\S+\.service)\s+(\S+)/)
    if (m) map.set(m[1]!, m[2]!)
  }
  return map
}

const SYSTEM_STATES = new Set(['initializing', 'starting', 'running', 'degraded', 'maintenance', 'stopping', 'offline', 'unknown'])

function num(s: string | undefined): number | null {
  if (s === undefined) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

export interface ServiceScanParsed {
  host: ServiceHostInfoDto
  services: ServiceInfoDto[]
}

/**
 * Tách output của `serviceScanCommand()` theo các dòng `@@TÊN`. Dòng rác trước khúc đầu (banner của
 * login script) bị bỏ qua. Không thấy dòng `@@UNITS` thì coi cả output là `list-units`, để server trả
 * output kiểu cũ vẫn đọc được.
 */
export function parseServiceScan(stdout: string): ServiceScanParsed {
  const parts = new Map<Section, string[]>()
  let cur: Section | null = null
  for (const raw of stdout.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const mark = /^@@([A-Z]+)$/.exec(line.trim())
    if (mark && (SECTIONS as readonly string[]).includes(mark[1]!)) {
      cur = mark[1] as Section
      parts.set(cur, [])
      continue
    }
    if (cur) parts.get(cur)!.push(line)
  }
  const text = (s: Section): string[] => (parts.get(s) ?? []).map((l) => l.trim()).filter(Boolean)

  const state = text('SYS')[0] ?? null
  const osLine = text('OS')[0]
  const os = osLine ? osLine.replace(/^PRETTY_NAME=/, '').replace(/^["']|["']$/g, '').trim() || null : null
  const up = text('UP')
  const uptimeSec = num(up[0]?.split(/\s+/)[0])
  const load1 = num(up[1]?.split(/\s+/)[0])
  const cpu = num(text('CPU')[0])
  const mem = new Map<string, number>()
  for (const l of text('MEM')) {
    const m = l.match(/^(MemTotal|MemAvailable):\s+(\d+)/)
    if (m) mem.set(m[1]!, Number(m[2]))
  }
  const memTotal = mem.get('MemTotal')
  const memAvail = mem.get('MemAvailable')
  const memUsedPct = memTotal && memAvail !== undefined ? Math.round((1 - memAvail / memTotal) * 1000) / 10 : null
  const diskCol = text('DISK')[0]?.split(/\s+/)[4]
  const diskUsedPct = diskCol && /^\d+%$/.test(diskCol) ? Number(diskCol.slice(0, -1)) : null

  const files = parseUnitFiles((parts.get('FILES') ?? []).join('\n'))
  const services = parseServices(parts.has('UNITS') ? parts.get('UNITS')!.join('\n') : stdout).map((s) => {
    // Unit kiểu `getty@tty1.service` không có dòng riêng trong list-unit-files: dùng của template.
    const at = s.unit.indexOf('@')
    const enabled = files.get(s.unit) ?? (at > 0 ? files.get(`${s.unit.slice(0, at)}@.service`) : undefined) ?? null
    return { ...s, enabled }
  })

  return {
    host: {
      systemState: state && SYSTEM_STATES.has(state) ? state : null,
      os,
      uptimeSec: uptimeSec === null ? null : Math.floor(uptimeSec),
      load1,
      cpuCount: cpu !== null && cpu > 0 ? Math.floor(cpu) : null,
      memUsedPct,
      diskUsedPct
    },
    services
  }
}

/** Tên unit trên dòng lệnh: có `\` thì bọc nháy đơn, nếu không shell nuốt mất dấu đó. */
function unitArg(unit: string): string {
  return unit.includes('\\') ? `'${unit}'` : unit
}

const UNIT_ACTIONS: readonly ServiceActionDto[] = ['start', 'stop', 'restart', 'enable', 'disable']

/**
 * Lệnh systemctl cho một thao tác, hoặc null khi thao tác hay tên unit không hợp lệ. Danh sách thao
 * tác là cố định: IPC này không bao giờ chạy chuỗi người dùng tự gõ.
 */
export function serviceActionCommand(action: ServiceActionDto, unit: string | null | undefined): string | null {
  if (action === 'daemon-reload') return 'systemctl daemon-reload'
  if (!UNIT_ACTIONS.includes(action)) return null
  if (!unit || !SERVICE_UNIT_PATTERN.test(unit)) return null
  return `systemctl ${action} ${unitArg(unit)}`
}

export function serviceLogsCommand(unit: string): string | null {
  if (!SERVICE_UNIT_PATTERN.test(unit)) return null
  return `journalctl -u ${unitArg(unit)} -n 120 --no-pager 2>&1 | tail -n 120`
}

// ───────────────────────── Đếm & sức khoẻ ─────────────────────────

export type ServiceToneCounts = Record<ServiceTone, number>

export function countServiceTones(services: readonly Pick<ServiceInfoDto, 'active' | 'sub'>[]): ServiceToneCounts {
  const c: ServiceToneCounts = { running: 0, active: 0, stopped: 0, failed: 0 }
  for (const s of services) c[serviceTone(s)] += 1
  return c
}

/**
 * % khoẻ: trong các service đang được dùng (đang chạy, đã xong/đang chờ, lỗi), bao nhiêu phần không
 * lỗi. Service dừng không tính: máy nào cũng có hàng chục unit cài sẵn mà không bật.
 * Làm tròn XUỐNG, để còn một service lỗi thì không bao giờ hiện 100%.
 */
export function serviceHealthPct(c: ServiceToneCounts): number | null {
  const inUse = c.running + c.active + c.failed
  if (inUse === 0) return null
  return Math.floor(((c.running + c.active) / inUse) * 100)
}

// ───────────────────────── Phân loại ─────────────────────────

export const SERVICE_CATEGORIES = ['web', 'database', 'container', 'monitoring', 'security', 'network', 'system', 'other'] as const
export type ServiceCategory = (typeof SERVICE_CATEGORIES)[number]

/** Thứ tự quan trọng: luật đầu tiên khớp thắng (vd `systemd-resolved` là mạng trước khi là hệ thống). */
const CATEGORY_RULES: readonly [ServiceCategory, RegExp][] = [
  ['container', /^(docker|containerd|podman.*|crio|cri-o|cri-docker.*|kubelet|k3s.*|rke2.*|lxc.*|lxd.*|buildkit)$/],
  [
    'database',
    /^(mysqld?|mysql@|mariadb.*|postgresql.*|postgres.*|redis.*|valkey.*|keydb.*|mongod|mongodb|memcached|elasticsearch|opensearch|clickhouse.*|cassandra|influxdb|etcd|couchdb|neo4j|rabbitmq-server|kafka|zookeeper|pgbouncer|proxysql)$/
  ],
  [
    'web',
    /^(httpd|apache2|nginx|openresty|caddy|lighttpd|haproxy|varnish.*|traefik|envoy|tomcat.*|jetty.*|wildfly|jboss.*|php.*-fpm|php-fpm.*|uwsgi.*|gunicorn.*|puma.*|pm2-.*)$/
  ],
  [
    'monitoring',
    /^(zabbix.*|prometheus.*|.*[_-]exporter|grafana.*|telegraf|collectd|netdata|datadog-agent.*|newrelic.*|snmpd|snmptrapd|nrpe|nagios.*|munin.*|filebeat|metricbeat|fluentd|fluent-bit|td-agent.*|promtail|elastic-agent|amazon-cloudwatch-agent)$/
  ],
  [
    'security',
    /^(firewalld|iptables|ip6tables|nftables|ufw|fail2ban|sshguard|auditd|setroubleshootd|apparmor|sssd|clamd.*|clamav.*|freshclam|ossec.*|wazuh.*|aide.*|certbot.*|falcon-sensor|crowdstrike.*)$/
  ],
  [
    'network',
    /^(sshd?|network|networkmanager.*|networkd-dispatcher|systemd-networkd.*|systemd-resolved|wpa_supplicant|dhcpcd|dhclient.*|named|bind9|unbound|dnsmasq|openvpn.*|wg-quick.*|strongswan.*|ipsec|xinetd|avahi-daemon|nfs.*|rpcbind|smb|nmb|smbd|nmbd|vsftpd|proftpd|squid|keepalived|postfix|sendmail|exim4?|dovecot|nscd|nslcd)$/
  ],
  [
    'system',
    /^(systemd-.*|dbus.*|udev|crond?|cronie|atd|anacron|rsyslog|syslog.*|getty|serial-getty|autovt|console-.*|kmod.*|lvm2-.*|dm-event|mdmonitor|multipathd|irqbalance|tuned|chronyd|ntpd?|rngd|sysstat|psacct|acct|kdump|abrt.*|smartd|lm_sensors|microcode|cpupower|qemu-guest-agent|vmtoolsd|open-vm-tools|vgauthd|waagent|cloud-.*|hv_.*|hypervkvpd|plymouth.*|rc-local|user|user-runtime-dir|polkit|accounts-daemon|rtkit-daemon|upower|udisks2|logrotate|man-db|mlocate.*|blk-availability|dracut.*|selinux-.*|import-state|loadmodules|emergency|rescue|initrd-.*|getty-.*|sshd-keygen|snapd.*|unattended-upgrades|apt-.*|dnf-.*|yum-.*|packagekit|fwupd.*|iscsi.*|ldconfig|kexec.*|e2scrub.*|fstrim|firewalld-.*)$/
  ]
]

/** Tên gốc để so luật: bỏ `.service`, bỏ phần sau `@` của unit kiểu instance, viết thường. */
export function serviceBaseName(unit: string): string {
  const name = unit.replace(/\.service$/, '')
  const at = name.indexOf('@')
  return (at > 0 ? name.slice(0, at) : name).toLowerCase()
}

export function serviceCategory(unit: string): ServiceCategory {
  const base = serviceBaseName(unit)
  // `mysql@instance` giữ lại `@` để luật DB khớp được cả bản nhiều instance
  const withAt = unit.includes('@') ? `${base}@` : base
  for (const [cat, re] of CATEGORY_RULES) if (re.test(base) || re.test(withAt)) return cat
  return 'other'
}

export function countServiceCategories(services: readonly Pick<ServiceInfoDto, 'unit'>[]): Record<ServiceCategory, number> {
  const c = Object.fromEntries(SERVICE_CATEGORIES.map((k) => [k, 0])) as Record<ServiceCategory, number>
  for (const s of services) c[serviceCategory(s.unit)] += 1
  return c
}

// ───────────────────────── Xu hướng 24 giờ ─────────────────────────

export const SERVICE_TREND_WINDOW_MS = 24 * 60 * 60_000
/** Hai lần quét sát nhau (bấm làm mới liên tục) chỉ giữ điểm mới nhất. */
export const SERVICE_TREND_MERGE_MS = 50_000
export const SERVICE_TREND_MAX_POINTS = 1500
/** Hai điểm cách nhau quá khoảng này thì biểu đồ ngắt nét: lúc đó không ai quét, không nối liền như thể có số đo. */
export const SERVICE_TREND_GAP_MS = 5 * 60_000

export function trendPointFrom(ts: number, counts: ServiceToneCounts, host: ServiceHostInfoDto | null): ServiceTrendPointDto {
  const loadPct =
    host && host.load1 !== null && host.cpuCount ? Math.round((host.load1 / host.cpuCount) * 1000) / 10 : null
  return { ts, ...counts, loadPct, memPct: host?.memUsedPct ?? null }
}

/** Thêm một điểm: bỏ điểm ngoài 24 giờ, bỏ điểm "tương lai" (đồng hồ máy bị chỉnh lùi), gộp điểm quá sát. */
export function appendServiceTrend(points: readonly ServiceTrendPointDto[], p: ServiceTrendPointDto): ServiceTrendPointDto[] {
  const kept = points.filter((x) => x.ts >= p.ts - SERVICE_TREND_WINDOW_MS && x.ts < p.ts)
  const last = kept[kept.length - 1]
  if (last && p.ts - last.ts < SERVICE_TREND_MERGE_MS) kept.pop()
  kept.push(p)
  return kept.slice(-SERVICE_TREND_MAX_POINTS)
}

/** Cắt chuỗi điểm thành các đoạn liền: khoảng trống > `gapMs` là chỗ ngắt. */
export function splitTrendRuns<T extends { ts: number }>(points: readonly T[], gapMs = SERVICE_TREND_GAP_MS): T[][] {
  const runs: T[][] = []
  for (const p of points) {
    const run = runs[runs.length - 1]
    const prev = run?.[run.length - 1]
    if (run && prev && p.ts - prev.ts <= gapMs) run.push(p)
    else runs.push([p])
  }
  return runs
}
