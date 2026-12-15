/**
 * F06 — Trình duyệt Docker: toàn bộ phần DỰNG LỆNH, PARSE và PHÂN LOẠI nằm ở đây dưới dạng hàm
 * thuần (test ở `packages/core/src/docker/docker.test.ts`). Main chỉ việc chạy lệnh qua kênh exec
 * sẵn có rồi đưa output vào; renderer chỉ vẽ.
 *
 * Mọi lệnh ở đây chạy qua cả host có login script, nên KHÔNG dùng `$(...)`, `$?` hay heredoc —
 * mỗi hop bọc thêm một lớp quote và bóc mất (CLAUDE.md mục 4).
 */

export type DockerState = 'running' | 'restarting' | 'paused' | 'exited' | 'created' | 'dead' | 'removing' | 'unknown'
export type DockerHealth = 'healthy' | 'unhealthy' | 'starting' | null

export interface DockerContainerDto {
  /** ID đầy đủ (64 hex) — `docker ps --no-trunc`. */
  id: string
  name: string
  image: string
  state: DockerState
  /** Nguyên văn cột STATUS: "Up 3 hours (healthy)", "Exited (137) 2 days ago"… */
  status: string
  health: DockerHealth
  /** Mã thoát khi `state = exited`; null khi không đọc được hoặc đang chạy. */
  exitCode: number | null
  /** Nguyên văn cột PORTS. */
  ports: string
  /** `com.docker.compose.project` — null nếu container không thuộc compose nào. */
  project: string | null
  /** `com.docker.compose.service`. */
  service: string | null
  /** Từ `docker stats` — null với container không chạy, hoặc khi stats không đọc được. */
  cpuPct: number | null
  memPct: number | null
  /** "12.3MiB / 1.9GiB" nguyên văn. */
  memUsage: string | null
  /** Hai vế của `memUsage` đổi ra byte. Trần = RAM cả máy khi container không đặt giới hạn. */
  memBytes: number | null
  memLimitBytes: number | null
  /** "1.2kB / 648B" nguyên văn từ `docker stats` (mạng / đĩa), số tiến trình trong container. */
  netIO: string | null
  blockIO: string | null
  pids: number | null
  /** "2024-05-01 10:00:00 +0700 +07" nguyên văn (`CreatedAt`). */
  createdAt: string
  /** Volume có tên / đường dẫn bind đang gắn vào (`Mounts`). */
  mounts: string[]
  /** Network container đang nối vào (`Networks`). */
  networks: string[]
  /** `com.docker.compose.project.working_dir` — thư mục chứa file compose trên server. */
  workingDir: string | null
  /** `com.docker.compose.project.config_files` — có thể nhiều file. */
  configFiles: string[]
  /** Tên các service mà service này chờ (`com.docker.compose.depends_on`, Compose ≥ 2.20). */
  dependsOn: string[]
}

/** Thông tin máy chạy Docker — để quy CPU/RAM của container ra phần trăm của cả máy. */
export interface DockerInfoDto {
  ncpu: number | null
  memTotalBytes: number | null
  serverVersion: string
}

export interface DockerVolumeDto {
  name: string
  driver: string
  mountpoint: string
  scope: string
  /** Volume do compose tạo (`com.docker.compose.project`). */
  project: string | null
}

export interface DockerNetworkDto {
  id: string
  name: string
  driver: string
  scope: string
  internal: boolean
  project: string | null
}

/** Mức cần để ý, dùng cho màu và ô đếm. */
export type DockerTone = 'problem' | 'running' | 'paused' | 'stopped'

export type DockerErrorCode = 'not-installed' | 'permission' | 'daemon-down' | 'sudo-password' | 'other'

export interface DockerListResultDto {
  ok: boolean
  containers: DockerContainerDto[]
  /** Bản main cũ (trước 0.11.1) không gửi các phần dưới — nơi nhận phải chịu được thiếu. */
  info?: DockerInfoDto | null
  images?: DockerImageDto[]
  volumes?: DockerVolumeDto[]
  networks?: DockerNetworkDto[]
  error?: string
  errorCode?: DockerErrorCode
}

export type DockerActionDto = 'start' | 'stop' | 'restart'

/** Một lần bấm trên nhiều container (cả compose project, hoặc các dòng đã tích) tối đa chừng này. */
export const DOCKER_BULK_MAX = 100

/** Dòng ngăn giữa các phần output trong cùng một lượt exec. Mỗi dấu đứng một mình trên một dòng. */
export const DOCKER_STATS_MARK = '__IC_DOCKER_STATS__'
export const DOCKER_INFO_MARK = '__IC_DOCKER_INFO__'
export const DOCKER_VOLUMES_MARK = '__IC_DOCKER_VOLUMES__'
export const DOCKER_NETWORKS_MARK = '__IC_DOCKER_NETWORKS__'

const STATES: readonly DockerState[] = ['running', 'restarting', 'paused', 'exited', 'created', 'dead', 'removing']

/** `sudo -n`: không bao giờ hỏi mật khẩu — cần mật khẩu thì lỗi ngay thay vì treo kênh exec. */
function docker(sudo: boolean): string {
  return sudo ? 'sudo -n docker' : 'docker'
}

/**
 * Tên hoặc ID container hợp lệ theo luật đặt tên của Docker. Mọi lệnh có tham số container đều
 * phải qua hàm này: tên đi THẲNG vào lệnh shell, không có cách parameterize.
 */
export function isDockerRef(ref: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(ref)
}

/**
 * Một lượt exec lấy cả danh sách, tài nguyên, thông tin máy, image, volume và network. `2>&1` ở
 * `ps` để lỗi (không có quyền, daemon tắt…) về cùng stdout và phân loại được; các phần sau bỏ
 * stderr — thiếu phần nào chỉ mất phần đó.
 *
 * `--size=false`: với `--format '{{json .}}'` Docker CLI thấy template "có dùng" trường Size nên tự
 * bật tính dung lượng từng container — phải đi duyệt lớp ghi của từng cái, chậm hẳn trên máy có
 * container lớn. Trang này không dùng Size, mà lại quét lặp lại khi tự làm mới.
 */
export function dockerListCommand(sudo: boolean): string {
  const d = docker(sudo)
  return [
    `${d} ps -a --no-trunc --size=false --format '{{json .}}' 2>&1`,
    `echo ${DOCKER_STATS_MARK}`,
    `${d} stats --no-stream --no-trunc --format '{{json .}}' 2>/dev/null`,
    `echo ${DOCKER_INFO_MARK}`,
    `${d} info --format '{{.NCPU}}|{{.MemTotal}}|{{.ServerVersion}}' 2>/dev/null`,
    `echo ${DOCKER_IMAGES_MARK}`,
    `${d} images --format '{{json .}}' 2>/dev/null`,
    `echo ${DOCKER_VOLUMES_MARK}`,
    `${d} volume ls --format '{{json .}}' 2>/dev/null`,
    `echo ${DOCKER_NETWORKS_MARK}`,
    `${d} network ls --format '{{json .}}' 2>/dev/null`
  ].join('; ')
}

/**
 * start/stop/restart cho một hoặc nhiều container (`docker stop a b c` — Docker tự làm song song).
 * Mọi tên đều phải qua `isDockerRef`; một tên hỏng là từ chối cả lệnh.
 */
export function dockerActionCommand(refs: string | readonly string[], action: DockerActionDto, sudo: boolean): string | null {
  const list = typeof refs === 'string' ? [refs] : [...refs]
  if (list.length === 0 || list.length > DOCKER_BULK_MAX || !list.every((r) => typeof r === 'string' && isDockerRef(r))) return null
  if (action !== 'start' && action !== 'stop' && action !== 'restart') return null
  return `${docker(sudo)} ${action} ${list.join(' ')}`
}

/** Số dòng log lấy về — kẹp để một giá trị lạ từ renderer không thành `--tail 99999999`. */
export function clampLogTail(n: number): number {
  if (!Number.isFinite(n)) return 200
  return Math.min(1000, Math.max(10, Math.round(n)))
}

export function dockerLogsCommand(ref: string, tail: number, sudo: boolean): string | null {
  if (!isDockerRef(ref)) return null
  return `${docker(sudo)} logs --tail ${clampLogTail(tail)} --timestamps ${ref} 2>&1`
}

/**
 * `docker logs -f`: chạy mãi cho tới khi kênh exec bị đóng, nên CHỈ dùng qua đường stream (có nút
 * dừng và tự dọn khi đóng cửa sổ) — không bao giờ qua `execOnce`, ở đó nó chỉ dừng khi hết giờ.
 */
export function dockerFollowCommand(ref: string, tail: number, sudo: boolean): string | null {
  if (!isDockerRef(ref)) return null
  return `${docker(sudo)} logs -f --tail ${clampLogTail(tail)} --timestamps ${ref} 2>&1`
}

/** Khung theo dõi log giữ tối đa chừng này dòng — container ồn ào không được ăn hết RAM của app. */
export const DOCKER_FOLLOW_MAX_LINES = 2000

/** Nối dòng mới vào khung log, bỏ bớt dòng CŨ NHẤT khi vượt trần. Trả mảng mới (không sửa đầu vào). */
export function appendLogLines(current: readonly string[], incoming: readonly string[], max = DOCKER_FOLLOW_MAX_LINES): string[] {
  const all = current.concat(incoming)
  return all.length > max ? all.slice(all.length - max) : all
}

/**
 * Lệnh vào shell của container — để user DÁN vào terminal, app không tự chạy. Ở đây là `sudo`
 * thường (không `-n`): trong terminal có người ngồi gõ mật khẩu được.
 */
export function dockerShellCommand(ref: string, sudo: boolean): string | null {
  if (!isDockerRef(ref)) return null
  return `${sudo ? 'sudo ' : ''}docker exec -it ${ref} sh`
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function percent(value: unknown): number | null {
  const m = text(value).match(/^\s*([\d.]+)\s*%/)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) ? n : null
}

/**
 * Cột Labels là "k=v,k=v" nối bằng dấu phẩy — mà GIÁ TRỊ cũng có thể chứa dấu phẩy (compose nhiều
 * file: `config_files=/a.yml,/b.yml`; `depends_on=db:service_started:false,cache:…`). Mảnh nào không
 * mở đầu bằng một khoá nhãn hợp lệ thì là phần đuôi của giá trị trước.
 */
export function parseDockerLabels(labels: string): Map<string, string> {
  const out = new Map<string, string>()
  let last: string | null = null
  for (const part of labels.split(',')) {
    const eq = part.indexOf('=')
    const key = eq > 0 ? part.slice(0, eq) : ''
    if (key && /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/.test(key)) {
      out.set(key, part.slice(eq + 1))
      last = key
    } else if (last !== null) {
      out.set(last, `${out.get(last) ?? ''},${part}`)
    }
  }
  return out
}

function list(value: unknown): string[] {
  return text(value)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** Dòng nào trùng đúng một dấu ngăn thì mở phần mới; phần trước dấu đầu tiên có khoá ''. */
function splitSections(stdout: string, marks: readonly string[]): Map<string, string> {
  const parts = new Map<string, string[]>([['', []]])
  let current = ''
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (marks.includes(trimmed)) {
      current = trimmed
      if (!parts.has(current)) parts.set(current, [])
      continue
    }
    parts.get(current)!.push(line)
  }
  return new Map([...parts].map(([k, v]) => [k, v.join('\n')]))
}

/** "60.12MiB / 15.36GiB" → [dùng, trần] tính bằng byte. */
function memPair(usage: string): [number | null, number | null] {
  const [used, limit] = usage.split('/')
  return [used ? parseDockerSize(used) : null, limit ? parseDockerSize(limit) : null]
}

/**
 * Trạng thái + sức khoẻ + mã thoát đọc từ cột STATUS. Docker cũ (trước 20.10) không có trường
 * `State` trong `--format json`, nên cột STATUS mới là nguồn luôn có; `State` chỉ dùng khi hợp lệ.
 */
export function readDockerStatus(status: string, rawState = ''): Pick<DockerContainerDto, 'state' | 'health' | 'exitCode'> {
  const s = status.trim()
  const given = rawState.trim().toLowerCase() as DockerState
  let state: DockerState = 'unknown'
  if (STATES.includes(given)) state = given
  else if (/^up\b/i.test(s)) state = 'running'
  else if (/^restarting\b/i.test(s)) state = 'restarting'
  else if (/^exited\b/i.test(s)) state = 'exited'
  else if (/^created\b/i.test(s)) state = 'created'
  else if (/^dead\b/i.test(s)) state = 'dead'
  else if (/^removal\b/i.test(s)) state = 'removing'
  // "Up 3 hours (Paused)" — bản cũ báo State = running cho container đang paused
  if (state === 'running' && /\(paused\)/i.test(s)) state = 'paused'

  let health: DockerHealth = null
  if (/\(unhealthy\)/i.test(s)) health = 'unhealthy'
  else if (/\(healthy\)/i.test(s)) health = 'healthy'
  else if (/health:\s*starting/i.test(s)) health = 'starting'

  const exit = s.match(/^exited\s*\((-?\d+)\)/i)
  return { state, health, exitCode: exit ? Number(exit[1]) : null }
}

function parseJsonLines(block: string): { rows: Array<Record<string, unknown>>; other: string[] } {
  const rows: Array<Record<string, unknown>> = []
  const other: string[] = []
  for (const raw of block.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    if (line.startsWith('{')) {
      try {
        const value: unknown = JSON.parse(line)
        if (value && typeof value === 'object') {
          rows.push(value as Record<string, unknown>)
          continue
        }
      } catch {
        /* dòng không phải JSON — coi như thông báo của shell/docker */
      }
    }
    other.push(line)
  }
  return { rows, other }
}

export interface DockerListParsed {
  containers: DockerContainerDto[]
  message: string
  info: DockerInfoDto | null
  images: DockerImageDto[]
  volumes: DockerVolumeDto[]
  networks: DockerNetworkDto[]
}

/**
 * Parse output của `dockerListCommand`. `message` là những dòng KHÔNG phải JSON ở phần `ps` —
 * thông báo lỗi của docker/sudo/shell — để nơi gọi phân loại bằng `classifyDockerError`.
 */
export function parseDockerList(stdout: string): DockerListParsed {
  const sec = splitSections(stdout, [DOCKER_STATS_MARK, DOCKER_INFO_MARK, DOCKER_IMAGES_MARK, DOCKER_VOLUMES_MARK, DOCKER_NETWORKS_MARK])
  const ps = parseJsonLines(sec.get('') ?? '')
  const containers: DockerContainerDto[] = []
  for (const row of ps.rows) {
    const id = text(row.ID)
    // `Names` có thể là "a,b" khi container được link — tên đầu là tên chính
    const name = text(row.Names).split(',')[0]?.trim() ?? ''
    if (!id || !name) continue
    const status = text(row.Status)
    const labels = parseDockerLabels(text(row.Labels))
    containers.push({
      id,
      name,
      image: text(row.Image),
      ...readDockerStatus(status, text(row.State)),
      status,
      ports: text(row.Ports),
      project: labels.get('com.docker.compose.project') || null,
      service: labels.get('com.docker.compose.service') || null,
      cpuPct: null,
      memPct: null,
      memUsage: null,
      memBytes: null,
      memLimitBytes: null,
      netIO: null,
      blockIO: null,
      pids: null,
      createdAt: text(row.CreatedAt),
      mounts: list(row.Mounts),
      networks: list(row.Networks),
      workingDir: labels.get('com.docker.compose.project.working_dir') || null,
      configFiles: (labels.get('com.docker.compose.project.config_files') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      dependsOn: [
        ...new Set(
          (labels.get('com.docker.compose.depends_on') ?? '')
            .split(',')
            .map((s) => s.split(':')[0]!.trim())
            .filter(Boolean)
        )
      ]
    })
  }

  for (const row of parseJsonLines(sec.get(DOCKER_STATS_MARK) ?? '').rows) {
    const id = text(row.ID) || text(row.Container)
    const name = text(row.Name)
    // stats cắt ID còn 12 ký tự ở bản cũ (bỏ qua --no-trunc) → khớp theo tiền tố, rồi mới tới tên
    const target = containers.find((c) => (id.length >= 12 && c.id.startsWith(id)) || (name !== '' && c.name === name))
    if (!target) continue
    target.cpuPct = percent(row.CPUPerc)
    target.memPct = percent(row.MemPerc)
    target.memUsage = text(row.MemUsage) || null
    ;[target.memBytes, target.memLimitBytes] = memPair(target.memUsage ?? '')
    target.netIO = text(row.NetIO) || null
    target.blockIO = text(row.BlockIO) || null
    target.pids = count(row.PIDs)
  }

  let info: DockerInfoDto | null = null
  const infoLine = (sec.get(DOCKER_INFO_MARK) ?? '').split('\n').map((l) => l.trim()).find((l) => /^\d+\|\d+\|/.test(l))
  if (infoLine) {
    const [ncpu, mem, version] = infoLine.split('|')
    info = { ncpu: count(ncpu) || null, memTotalBytes: count(mem) || null, serverVersion: (version ?? '').trim() }
  }

  const volumes: DockerVolumeDto[] = []
  for (const row of parseJsonLines(sec.get(DOCKER_VOLUMES_MARK) ?? '').rows) {
    const name = text(row.Name)
    if (!name) continue
    volumes.push({
      name,
      driver: text(row.Driver),
      mountpoint: text(row.Mountpoint),
      scope: text(row.Scope),
      project: parseDockerLabels(text(row.Labels)).get('com.docker.compose.project') || null
    })
  }

  const networks: DockerNetworkDto[] = []
  for (const row of parseJsonLines(sec.get(DOCKER_NETWORKS_MARK) ?? '').rows) {
    const name = text(row.Name)
    if (!name) continue
    networks.push({
      id: text(row.ID),
      name,
      driver: text(row.Driver),
      scope: text(row.Scope),
      internal: text(row.Internal) === 'true' || row.Internal === true,
      project: parseDockerLabels(text(row.Labels)).get('com.docker.compose.project') || null
    })
  }

  return { containers, message: ps.other.join('\n'), info, images: parseImageRows(sec.get(DOCKER_IMAGES_MARK) ?? ''), volumes, networks }
}

/** Đổi thông báo lỗi của docker/sudo/shell thành một lý do mà UI nói được bằng lời. */
export function classifyDockerError(message: string): DockerErrorCode {
  if (/a password is required|a terminal is required|no tty present|sudo: .*askpass/i.test(message)) return 'sudo-password'
  if (/permission denied/i.test(message)) return 'permission'
  if (/cannot connect to the docker daemon|is the docker daemon running/i.test(message)) return 'daemon-down'
  if (/docker: (command )?not found|docker: no such file|command not found: docker|sudo: docker: command not found/i.test(message))
    return 'not-installed'
  return 'other'
}

/**
 * Mã thoát 143 = dừng êm bằng SIGTERM (kết quả bình thường của `docker stop`) nên không tính là
 * sự cố. 137 (SIGKILL) thì CÓ: nó là dấu hiệu của OOM-kill, và từ `docker ps` không phân biệt
 * được với một lần `docker stop` phải kill cứng — thà báo thừa còn hơn giấu một lần hết RAM.
 */
export function dockerTone(c: Pick<DockerContainerDto, 'state' | 'health' | 'exitCode'>): DockerTone {
  if (c.state === 'restarting' || c.state === 'dead' || c.health === 'unhealthy') return 'problem'
  if (c.state === 'exited' && c.exitCode !== null && c.exitCode !== 0 && c.exitCode !== 143) return 'problem'
  if (c.state === 'running') return 'running'
  if (c.state === 'paused') return 'paused'
  return 'stopped'
}

export type DockerSummary = Record<DockerTone, number> & { total: number }

export function dockerSummary(containers: readonly DockerContainerDto[]): DockerSummary {
  const out: DockerSummary = { problem: 0, running: 0, paused: 0, stopped: 0, total: containers.length }
  for (const c of containers) out[dockerTone(c)] += 1
  return out
}

export interface DockerGroup {
  /** Tên compose project; null = các container chạy lẻ. */
  project: string | null
  containers: DockerContainerDto[]
}

const TONE_ORDER: Record<DockerTone, number> = { problem: 0, running: 1, paused: 2, stopped: 3 }

/**
 * Gom theo compose project: project theo tên, nhóm container lẻ đứng cuối. Trong mỗi nhóm cái có
 * sự cố nổi lên đầu, rồi tới đang chạy, rồi theo tên.
 */
export function groupDockerContainers(containers: readonly DockerContainerDto[]): DockerGroup[] {
  const map = new Map<string, DockerGroup>()
  for (const c of containers) {
    const key = c.project ?? ''
    let group = map.get(key)
    if (!group) {
      group = { project: c.project, containers: [] }
      map.set(key, group)
    }
    group.containers.push(c)
  }
  const groups = [...map.values()]
  for (const group of groups)
    group.containers.sort((a, b) => TONE_ORDER[dockerTone(a)] - TONE_ORDER[dockerTone(b)] || a.name.localeCompare(b.name))
  return groups.sort((a, b) => {
    if (a.project === null) return 1
    if (b.project === null) return -1
    return a.project.localeCompare(b.project)
  })
}

// ───────────────────────── Dung lượng đĩa ─────────────────────────

/** Dòng ngăn giữa output của `docker system df` và `docker images`. */
export const DOCKER_IMAGES_MARK = '__IC_DOCKER_IMAGES__'

export type DockerDiskKind = 'images' | 'containers' | 'volumes' | 'cache' | 'other'

export interface DockerDiskUsageDto {
  kind: DockerDiskKind
  /** Nguyên văn cột TYPE ("Images", "Local Volumes"…) — dùng khi `kind = other`. */
  label: string
  total: number | null
  active: number | null
  sizeBytes: number | null
  /** Phần Docker cho là bỏ được (không container nào đang dùng). */
  reclaimBytes: number | null
}

export interface DockerImageDto {
  /** ID rút gọn như `docker images` in ra. */
  id: string
  repository: string
  tag: string
  sizeBytes: number | null
  /** "3 weeks ago" nguyên văn. */
  created: string
  /** Image `<none>:<none>` — lớp cũ còn sót sau khi build/pull bản mới. */
  dangling: boolean
}

export interface DockerDiskResultDto {
  ok: boolean
  usage: DockerDiskUsageDto[]
  images: DockerImageDto[]
  error?: string
  errorCode?: DockerErrorCode
}

/**
 * Một lượt exec: tổng theo loại + danh sách image. `2>&1` ở `system df` để lỗi về stdout và
 * phân loại được; thiếu danh sách image thì chỉ mất bảng chi tiết.
 */
export function dockerDiskCommand(sudo: boolean): string {
  const d = docker(sudo)
  return `${d} system df --format '{{json .}}' 2>&1; echo ${DOCKER_IMAGES_MARK}; ${d} images --format '{{json .}}' 2>/dev/null`
}

const SIZE_UNITS: Record<string, number> = {
  b: 1,
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  pb: 1e15,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
  pib: 1024 ** 5
}

/**
 * "1.2GB", "133MB", "0B", "1.2GB (60%)", "12.3MiB" → byte. Docker in dung lượng đĩa theo hệ thập
 * phân (kB/MB/GB) còn RAM theo hệ nhị phân (MiB/GiB) — đọc được cả hai. Không đọc được → null,
 * KHÔNG phải 0: "không biết" và "trống" là hai chuyện khác nhau trên một màn dung lượng.
 */
export function parseDockerSize(value: string): number | null {
  const m = value.trim().match(/^([\d.]+)\s*([kmgtp]?i?b)(?![a-z])/i)
  if (!m) return null
  const n = Number(m[1])
  const unit = SIZE_UNITS[m[2]!.toLowerCase()]
  if (!Number.isFinite(n) || unit === undefined) return null
  return Math.round(n * unit)
}

/** Byte → chữ, cùng hệ thập phân với Docker để số trên màn khớp với số gõ lệnh ra. */
export function formatDockerBytes(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes)) return '—'
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB']
  let value = Math.max(0, bytes)
  let i = 0
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000
    i += 1
  }
  return `${i === 0 || value >= 100 ? Math.round(value) : value.toFixed(value >= 10 ? 1 : 2)} ${units[i]}`
}

function count(value: unknown): number | null {
  const raw = typeof value === 'number' ? String(value) : text(value)
  if (!/^\d+$/.test(raw.trim())) return null
  return Number(raw)
}

function diskKind(type: string): DockerDiskKind {
  const s = type.toLowerCase()
  if (s.includes('image')) return 'images'
  if (s.includes('container')) return 'containers'
  if (s.includes('volume')) return 'volumes'
  if (s.includes('cache')) return 'cache'
  return 'other'
}

/**
 * Parse output của `dockerDiskCommand`. `message` là các dòng không phải JSON ở phần
 * `system df` (lỗi của docker/sudo/shell). Image xếp lớn trước — thứ user cần thấy là cái nặng nhất.
 */
export function parseDockerDisk(stdout: string): { usage: DockerDiskUsageDto[]; images: DockerImageDto[]; message: string } {
  const cut = stdout.indexOf(DOCKER_IMAGES_MARK)
  const dfBlock = cut >= 0 ? stdout.slice(0, cut) : stdout
  const imagesBlock = cut >= 0 ? stdout.slice(cut + DOCKER_IMAGES_MARK.length) : ''

  const df = parseJsonLines(dfBlock)
  const usage: DockerDiskUsageDto[] = []
  for (const row of df.rows) {
    const label = text(row.Type)
    if (!label) continue
    usage.push({
      kind: diskKind(label),
      label,
      total: count(row.TotalCount),
      active: count(row.Active),
      sizeBytes: parseDockerSize(text(row.Size)),
      reclaimBytes: parseDockerSize(text(row.Reclaimable))
    })
  }

  return { usage, images: parseImageRows(imagesBlock), message: df.other.join('\n') }
}

/** Các dòng `docker images --format json`, nặng nhất trước. */
function parseImageRows(block: string): DockerImageDto[] {
  const images: DockerImageDto[] = []
  for (const row of parseJsonLines(block).rows) {
    const id = text(row.ID)
    if (!id) continue
    const repository = text(row.Repository) || '<none>'
    const tag = text(row.Tag) || '<none>'
    images.push({
      id,
      repository,
      tag,
      sizeBytes: parseDockerSize(text(row.Size)),
      created: text(row.CreatedSince),
      dangling: repository === '<none>' && tag === '<none>'
    })
  }
  images.sort((a, b) => (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1) || a.repository.localeCompare(b.repository) || a.tag.localeCompare(b.tag))
  return images
}

export interface DockerDiskTotals {
  sizeBytes: number
  reclaimBytes: number
}

/** Tổng các loại đọc được số. Loại nào không đọc được thì bỏ qua, không tính là 0 một cách âm thầm ở nơi hiển thị từng dòng. */
export function dockerDiskTotals(usage: readonly DockerDiskUsageDto[]): DockerDiskTotals {
  let sizeBytes = 0
  let reclaimBytes = 0
  for (const u of usage) {
    sizeBytes += u.sizeBytes ?? 0
    reclaimBytes += u.reclaimBytes ?? 0
  }
  return { sizeBytes, reclaimBytes }
}

export type DockerPruneKind = 'containers' | 'dangling-images' | 'unused-images' | 'cache' | 'volumes'

/** Lệnh dọn ứng với từng loại ở `docker system df`. Image có hai mức: chỉ lớp sót, hoặc mọi image không dùng. */
export const DOCKER_PRUNE_BY_KIND: Record<DockerDiskKind, readonly DockerPruneKind[]> = {
  images: ['dangling-images', 'unused-images'],
  containers: ['containers'],
  volumes: ['volumes'],
  cache: ['cache'],
  other: []
}

const PRUNE: Record<DockerPruneKind, string> = {
  containers: 'container prune',
  'dangling-images': 'image prune',
  'unused-images': 'image prune -a',
  cache: 'builder prune',
  volumes: 'volume prune'
}

/**
 * Lệnh dọn — để user DÁN vào terminal, app KHÔNG BAO GIỜ tự chạy (CLAUDE.md mục 4), và renderer
 * phải hỏi xác nhận trước khi đưa vào clipboard. Cố ý KHÔNG có `-f`: thiếu nó Docker tự hỏi lại
 * "Are you sure?" trong terminal, tức là còn một chốt nữa ngay tại máy sắp bị xoá. `sudo` thường
 * (không `-n`) vì trong terminal có người gõ mật khẩu được.
 */
export function dockerPruneCommand(kind: DockerPruneKind, sudo: boolean): string | null {
  const sub = Object.prototype.hasOwnProperty.call(PRUNE, kind) ? PRUNE[kind] : undefined
  if (!sub) return null
  return `${sudo ? 'sudo ' : ''}docker ${sub}`
}

// ───────────────────────── Trang Docker dạng thẻ / sơ đồ ─────────────────────────

const DURATION_UNIT: Record<string, number> = {
  second: 1,
  minute: 60,
  hour: 3600,
  day: 86_400,
  week: 604_800,
  month: 2_592_000,
  year: 31_536_000
}

/**
 * "Up 2 weeks (healthy)" → số giây (xấp xỉ, đúng như Docker làm tròn khi in). Container không chạy
 * ("Exited (0) 2 days ago", "Created"…) → null. Đọc đúng các câu của `units.HumanDuration`.
 */
export function parseDockerUptime(status: string): number | null {
  const m = status.trim().match(/^up\s+(.+?)(?:\s*\([^)]*\))?$/i)
  if (!m) return null
  const s = m[1]!.trim().toLowerCase()
  if (s === 'less than a second') return 0
  if (s === 'about a minute') return 60
  if (s === 'about an hour') return 3600
  const n = s.match(/^(\d+)\s+(second|minute|hour|day|week|month|year)s?$/)
  if (!n) return null
  return Number(n[1]) * DURATION_UNIT[n[2]!]!
}

/** Bỏ phần "(healthy)" / "(Paused)" cuối cột STATUS — sức khoẻ và tạm dừng đã có chỗ hiện riêng. */
export function stripDockerHealth(status: string): string {
  return status.replace(/\s*\((?:healthy|unhealthy|health:\s*starting|paused)\)\s*$/i, '').trim()
}

export interface DockerPort {
  /** '' = mọi interface (0.0.0.0 / ::). "127.0.0.1" = chỉ máy đó gọi được. */
  hostIp: string
  /** null = chỉ EXPOSE trong image, không mở ra host. */
  hostPort: string | null
  /** "80/tcp" */
  target: string
}

const ANY_IP = new Set(['0.0.0.0', '::', '[::]'])

/**
 * Cột PORTS ("0.0.0.0:8080->80/tcp, :::8080->80/tcp, 9000/tcp") → từng cổng. Cặp IPv4 + IPv6 của
 * cùng một cổng gộp làm một — hai dòng giống hệt nhau chỉ làm rối.
 */
export function parseDockerPorts(ports: string): DockerPort[] {
  const out: DockerPort[] = []
  const seen = new Set<string>()
  for (const raw of ports.split(',')) {
    const item = raw.trim()
    if (!item) continue
    let port: DockerPort
    const arrow = item.indexOf('->')
    if (arrow < 0) port = { hostIp: '', hostPort: null, target: item }
    else {
      const left = item.slice(0, arrow)
      const colon = left.lastIndexOf(':')
      const ip = colon >= 0 ? left.slice(0, colon) : ''
      port = { hostIp: ANY_IP.has(ip) ? '' : ip, hostPort: colon >= 0 ? left.slice(colon + 1) : left, target: item.slice(arrow + 2) }
    }
    const key = `${port.hostIp}|${port.hostPort ?? ''}|${port.target}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(port)
  }
  return out
}

/** ":8080" khi mở cho mọi interface, "127.0.0.1:8080" khi chỉ máy đó gọi được. */
export function dockerPortAddr(p: DockerPort): string {
  return p.hostPort === null ? '' : `${p.hostIp}:${p.hostPort}`
}

export interface DockerUsage {
  /** Cộng CPU% của các container (100 = một lõi). */
  cpuSum: number | null
  /** Phần của cả máy: `cpuSum / số lõi`. null khi không biết số lõi. */
  cpuPct: number | null
  ncpu: number | null
  memBytes: number | null
  memTotalBytes: number | null
  memPct: number | null
  /** Số container có số đo (đang chạy, `docker stats` đọc được). */
  measured: number
}

/**
 * Docker đang ăn bao nhiêu của máy. RAM cả máy lấy từ `docker info`; thiếu thì lấy trần lớn nhất mà
 * `docker stats` báo (container không đặt giới hạn thì trần = RAM cả máy).
 */
export function dockerUsage(containers: readonly DockerContainerDto[], info: DockerInfoDto | null | undefined): DockerUsage {
  let cpuSum = 0
  let cpuN = 0
  let memSum = 0
  let memN = 0
  let maxLimit = 0
  for (const c of containers) {
    if (typeof c.cpuPct === 'number') {
      cpuSum += c.cpuPct
      cpuN += 1
    }
    if (typeof c.memBytes === 'number') {
      memSum += c.memBytes
      memN += 1
    }
    if (typeof c.memLimitBytes === 'number') maxLimit = Math.max(maxLimit, c.memLimitBytes)
  }
  const ncpu = info?.ncpu ?? null
  const memTotal = info?.memTotalBytes ?? (maxLimit > 0 ? maxLimit : null)
  return {
    cpuSum: cpuN ? cpuSum : null,
    cpuPct: cpuN && ncpu ? cpuSum / ncpu : null,
    ncpu,
    memBytes: memN ? memSum : null,
    memTotalBytes: memTotal,
    memPct: memN && memTotal ? (memSum / memTotal) * 100 : null,
    measured: Math.max(cpuN, memN)
  }
}

export type ComposeState = 'problem' | 'running' | 'partial' | 'paused' | 'stopped'

export interface ComposeProject {
  /** null = các container không thuộc compose nào. */
  project: string | null
  containers: DockerContainerDto[]
  summary: DockerSummary
  state: ComposeState
  workingDir: string | null
  configFiles: string[]
  cpuPct: number | null
  memBytes: number | null
  /** Uptime ngắn nhất / dài nhất trong các container đang chạy (giây). */
  uptimeMin: number | null
  uptimeMax: number | null
}

/** Trạng thái chung của một nhóm container: có sự cố là sự cố; chạy hết / dừng hết; còn lại là "một phần". */
export function composeState(s: DockerSummary): ComposeState {
  if (s.problem > 0) return 'problem'
  if (s.total > 0 && s.running === s.total) return 'running'
  if (s.total > 0 && s.paused === s.total) return 'paused'
  if (s.stopped === s.total) return 'stopped'
  return 'partial'
}

/** Gom theo compose project (cùng thứ tự với `groupDockerContainers`) kèm số tổng của từng nhóm. */
export function composeProjects(containers: readonly DockerContainerDto[]): ComposeProject[] {
  return groupDockerContainers(containers).map((g) => {
    const summary = dockerSummary(g.containers)
    const usage = dockerUsage(g.containers, null)
    const ups = g.containers.map((c) => (c.state === 'running' ? parseDockerUptime(c.status) : null)).filter((n): n is number => n !== null)
    const first = g.containers.find((c) => c.workingDir || (c.configFiles ?? []).length > 0)
    return {
      project: g.project,
      containers: g.containers,
      summary,
      state: composeState(summary),
      workingDir: first?.workingDir ?? null,
      configFiles: first?.configFiles ?? [],
      cpuPct: usage.cpuSum,
      memBytes: usage.memBytes,
      uptimeMin: ups.length ? Math.min(...ups) : null,
      uptimeMax: ups.length ? Math.max(...ups) : null
    }
  })
}

export interface ComposeEntry {
  /** ":8081" / "127.0.0.1:8081" */
  addr: string
  target: string
  service: string
}

export interface ComposeLink {
  from: string
  to: string
}

/**
 * Sơ đồ kết nối của một project, chỉ từ thứ Docker thật sự biết: cổng nào mở ra host vào service
 * nào, và service nào chờ service nào (`depends_on`). Không đoán luồng gọi từ tên.
 */
export function composeLinks(containers: readonly DockerContainerDto[]): { entries: ComposeEntry[]; deps: ComposeLink[] } {
  const entries: ComposeEntry[] = []
  const seenEntry = new Set<string>()
  const deps: ComposeLink[] = []
  const seenDep = new Set<string>()
  for (const c of containers) {
    const service = c.service ?? c.name
    for (const p of parseDockerPorts(c.ports)) {
      if (p.hostPort === null) continue
      const addr = dockerPortAddr(p)
      const key = `${addr}|${p.target}|${service}`
      if (seenEntry.has(key)) continue
      seenEntry.add(key)
      entries.push({ addr, target: p.target, service })
    }
    for (const to of c.dependsOn ?? []) {
      const key = `${service}>${to}`
      if (to === service || seenDep.has(key)) continue
      seenDep.add(key)
      deps.push({ from: service, to })
    }
  }
  return { entries, deps }
}

/** Container đang dùng image này: theo "repo:tag", "repo" (= :latest), hoặc ID khi image đã mất tag. */
export function dockerImageUsers(image: DockerImageDto, containers: readonly DockerContainerDto[]): string[] {
  const ref = `${image.repository}:${image.tag}`
  const id = image.id.replace(/^sha256:/, '').toLowerCase()
  return containers
    .filter((c) => {
      if (!image.dangling && (c.image === ref || (image.tag === 'latest' && c.image === image.repository))) return true
      const cid = c.image.replace(/^sha256:/, '').toLowerCase()
      return id.length >= 12 && /^[0-9a-f]{12,64}$/.test(cid) && (cid.startsWith(id) || id.startsWith(cid))
    })
    .map((c) => c.name)
}

export function dockerVolumeUsers(volume: string, containers: readonly DockerContainerDto[]): string[] {
  return containers.filter((c) => (c.mounts ?? []).includes(volume)).map((c) => c.name)
}

export function dockerNetworkUsers(network: string, containers: readonly DockerContainerDto[]): string[] {
  return containers.filter((c) => (c.networks ?? []).includes(network)).map((c) => c.name)
}

/** Network Docker tự có trên mọi máy — không xoá được, không ai tạo. */
export const DOCKER_BUILTIN_NETWORKS: readonly string[] = ['bridge', 'host', 'none']

/** Đặt trong nháy đơn khi có ký tự shell hiểu khác đi. Lệnh này để DÁN vào terminal, không qua login script. */
function shq(s: string): string {
  return /^[A-Za-z0-9_./:@=,+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`
}

const CONTROL = /[\u0000-\u001f\u007f]/

export type DockerRestart = 'unless-stopped' | 'always' | 'on-failure' | 'no'
export const DOCKER_RESTARTS: readonly DockerRestart[] = ['unless-stopped', 'always', 'on-failure', 'no']

export interface DockerRunSpec {
  image: string
  name: string
  /** "8080:80", "127.0.0.1:8080:80/tcp", "9000" */
  ports: readonly string[]
  /** "KEY=value" */
  env: readonly string[]
  /** "data:/var/lib/mysql", "/srv/app:/app:ro" */
  volumes: readonly string[]
  restart: DockerRestart
  /** '' = network mặc định. */
  network: string
}

export type DockerRunField = 'image' | 'name' | 'ports' | 'env' | 'volumes' | 'restart' | 'network'

function validPort(p: string): boolean {
  const m = p.match(/^(?:(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9A-Fa-f:]+\]):)?(?:(\d{1,5}(?:-\d{1,5})?):)?(\d{1,5}(?:-\d{1,5})?)(?:\/(?:tcp|udp|sctp))?$/)
  if (!m) return false
  return [m[1], m[2]]
    .filter((x): x is string => !!x)
    .flatMap((x) => x.split('-'))
    .every((n) => Number(n) >= 1 && Number(n) <= 65535)
}

function validVolume(v: string): boolean {
  const parts = v.split(':')
  if (parts.length < 2 || parts.length > 3) return false
  const [src, dst, opts] = parts
  if (!src || !dst?.startsWith('/')) return false
  return opts === undefined || /^[a-zA-Z,]+$/.test(opts)
}

/**
 * Hộp "Tạo container" dựng lệnh `docker run -d …` để user DÁN vào terminal — app không tự chạy (cùng
 * lệ với lệnh vào shell / lệnh dọn). Sai chỗ nào thì trả tên ô sai và không có lệnh.
 */
export function dockerRunCommand(spec: DockerRunSpec, sudo: boolean): { command: string | null; invalid: DockerRunField[] } {
  const invalid: DockerRunField[] = []
  const image = spec.image.trim()
  const name = spec.name.trim()
  const network = spec.network.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._\-/:@]{0,254}$/.test(image)) invalid.push('image')
  if (name && !isDockerRef(name)) invalid.push('name')
  if (!spec.ports.every((p) => validPort(p.trim()))) invalid.push('ports')
  if (!spec.env.every((e) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(e.trim()) && !CONTROL.test(e))) invalid.push('env')
  if (!spec.volumes.every((v) => validVolume(v.trim()) && !CONTROL.test(v))) invalid.push('volumes')
  if (!DOCKER_RESTARTS.includes(spec.restart)) invalid.push('restart')
  if (network && !isDockerRef(network)) invalid.push('network')
  if (invalid.length > 0) return { command: null, invalid }
  const args = [`${sudo ? 'sudo ' : ''}docker run -d`]
  if (name) args.push(`--name ${name}`)
  if (spec.restart !== 'no') args.push(`--restart ${spec.restart}`)
  if (network) args.push(`--network ${network}`)
  for (const p of spec.ports) args.push(`-p ${p.trim()}`)
  for (const e of spec.env) args.push(`-e ${shq(e.trim())}`)
  for (const v of spec.volumes) args.push(`-v ${shq(v.trim())}`)
  args.push(image)
  return { command: args.join(' '), invalid }
}

export type ComposeCommandKind = 'logs' | 'up'

/**
 * Lệnh `docker compose` cho cả project, để DÁN vào terminal: `cd` vào thư mục compose, chỉ rõ `-p` và
 * các file `-f` lấy từ nhãn của container (file không tên mặc định vẫn đúng). Thiếu cả thư mục lẫn
 * file thì không dựng được — trả null.
 */
export function dockerComposeCommand(
  kind: ComposeCommandKind,
  p: { project: string | null; workingDir: string | null; configFiles: readonly string[] },
  sudo: boolean
): string | null {
  if (!p.project || !/^[a-z0-9][a-z0-9_-]*$/.test(p.project)) return null
  const files = p.configFiles.filter((f) => f.startsWith('/') && !CONTROL.test(f))
  const dir = p.workingDir && p.workingDir.startsWith('/') && !CONTROL.test(p.workingDir) ? p.workingDir : null
  if (!dir && files.length === 0) return null
  const dc = `${sudo ? 'sudo ' : ''}docker compose -p ${p.project}${files.map((f) => ` -f ${shq(f)}`).join('')}`
  const body = kind === 'logs' ? `${dc} logs -f --tail 200` : `${dc} pull && ${dc} up -d`
  return dir ? `cd ${shq(dir)} && ${body}` : body
}

// ───────────────────────── Quét cả fleet: nhớ host nào có Docker ─────────────────────────

/** Host nào lần quét gần nhất có / không có Docker (lưu trên máy này, không đồng bộ). */
export type DockerFleetMemo = Record<string, { docker: boolean; at: number }>

/**
 * Một lượt `docker.list` nói gì về chuyện host có Docker: `true` có (kể cả khi daemon tắt hay
 * thiếu quyền — lệnh docker vẫn nằm đó), `false` không có lệnh docker, `null` không biết (mất kết
 * nối, sudo đòi mật khẩu trước khi kịp tìm docker…). "Không biết" thì giữ nguyên điều đã nhớ.
 */
export function dockerPresence(res: { ok: boolean; errorCode?: DockerErrorCode }): boolean | null {
  if (res.ok) return true
  if (res.errorCode === 'not-installed') return false
  if (res.errorCode === 'permission' || res.errorCode === 'daemon-down') return true
  return null
}

/** Ghi nhận một kết quả. `null` = không đổi gì (trả lại đúng object cũ). Không sửa đầu vào. */
export function rememberDockerPresence(memo: DockerFleetMemo, hostId: string, presence: boolean | null, now: number): DockerFleetMemo {
  if (presence === null) return memo
  return { ...memo, [hostId]: { docker: presence, at: now } }
}

/** Đọc lại từ localStorage: bỏ mọi mục hỏng thay vì để một mục lạ làm sập trang. */
export function normalizeDockerFleetMemo(raw: unknown): DockerFleetMemo {
  const out: DockerFleetMemo = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue
    const { docker, at } = v as { docker?: unknown; at?: unknown }
    if (typeof docker === 'boolean' && typeof at === 'number' && Number.isFinite(at)) out[id] = { docker, at }
  }
  return out
}
