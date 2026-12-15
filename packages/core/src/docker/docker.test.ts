import { describe, expect, it } from 'vitest'
import {
  DOCKER_BULK_MAX,
  DOCKER_FOLLOW_MAX_LINES,
  DOCKER_IMAGES_MARK,
  DOCKER_INFO_MARK,
  DOCKER_NETWORKS_MARK,
  DOCKER_VOLUMES_MARK,
  DOCKER_PRUNE_BY_KIND,
  DOCKER_STATS_MARK,
  appendLogLines,
  clampLogTail,
  classifyDockerError,
  composeLinks,
  composeProjects,
  composeState,
  dockerActionCommand,
  dockerComposeCommand,
  dockerImageUsers,
  dockerNetworkUsers,
  dockerPortAddr,
  dockerPresence,
  normalizeDockerFleetMemo,
  rememberDockerPresence,
  dockerRunCommand,
  dockerUsage,
  dockerVolumeUsers,
  parseDockerLabels,
  parseDockerPorts,
  parseDockerUptime,
  stripDockerHealth,
  dockerDiskCommand,
  dockerDiskTotals,
  dockerFollowCommand,
  dockerListCommand,
  dockerLogsCommand,
  dockerPruneCommand,
  dockerShellCommand,
  dockerSummary,
  dockerTone,
  formatDockerBytes,
  groupDockerContainers,
  isDockerRef,
  parseDockerDisk,
  parseDockerList,
  parseDockerSize,
  readDockerStatus,
  type DockerContainerDto,
  type DockerImageDto,
  type DockerPruneKind,
  type DockerRunSpec
} from '@infra/shared'

const ID_WEB = 'a'.repeat(64)
const ID_DB = 'b'.repeat(64)
const ID_JOB = 'c'.repeat(64)

function psLine(fields: Record<string, string>): string {
  return JSON.stringify({ Image: 'nginx:1.27', Ports: '', Labels: '', ...fields })
}

function container(over: Partial<DockerContainerDto>): DockerContainerDto {
  return {
    id: ID_WEB,
    name: 'web',
    image: 'nginx:1.27',
    state: 'running',
    status: 'Up 3 hours',
    health: null,
    exitCode: null,
    ports: '',
    project: null,
    service: null,
    cpuPct: null,
    memPct: null,
    memUsage: null,
    memBytes: null,
    memLimitBytes: null,
    netIO: null,
    blockIO: null,
    pids: null,
    createdAt: '',
    mounts: [],
    networks: [],
    workingDir: null,
    configFiles: [],
    dependsOn: [],
    ...over
  }
}

describe('isDockerRef', () => {
  it('nhận tên và ID hợp lệ', () => {
    expect(isDockerRef('web')).toBe(true)
    expect(isDockerRef('shop_web-1')).toBe(true)
    expect(isDockerRef('app.v2')).toBe(true)
    expect(isDockerRef(ID_WEB)).toBe(true)
  })

  it('từ chối mọi thứ có thể chèn lệnh', () => {
    for (const bad of ['', 'web; rm -rf /', 'web && id', 'web|cat', '$(id)', '`id`', 'web name', '-rm', '../x', "web'", 'a\nb', 'x'.repeat(129)])
      expect(isDockerRef(bad), bad).toBe(false)
  })
})

describe('dựng lệnh', () => {
  it('lệnh liệt kê không dùng $(...) / $? / heredoc — phải qua được host có login script', () => {
    for (const sudo of [false, true]) {
      const cmd = dockerListCommand(sudo)
      expect(cmd).not.toMatch(/\$\(|\$\?|<</)
      expect(cmd).toContain(DOCKER_STATS_MARK)
      expect(cmd).toContain('ps -a')
      expect(cmd).toContain('stats --no-stream')
    }
  })

  it('sudo luôn là `sudo -n` ở kênh exec: cần mật khẩu thì lỗi ngay, không treo', () => {
    expect(dockerListCommand(true)).toContain('sudo -n docker ps')
    expect(dockerListCommand(true)).toContain('sudo -n docker stats')
    expect(dockerListCommand(false)).not.toContain('sudo')
    expect(dockerActionCommand('web', 'restart', true)).toBe('sudo -n docker restart web')
  })

  it('hành động chỉ nhận start/stop/restart và tên hợp lệ', () => {
    expect(dockerActionCommand('web', 'stop', false)).toBe('docker stop web')
    expect(dockerActionCommand('web; id', 'stop', false)).toBeNull()
    expect(dockerActionCommand('web', 'rm' as never, false)).toBeNull()
    expect(dockerActionCommand('web', 'exec' as never, false)).toBeNull()
  })

  it('log: kẹp số dòng và từ chối tên lạ', () => {
    expect(dockerLogsCommand('web', 200, false)).toBe('docker logs --tail 200 --timestamps web 2>&1')
    expect(dockerLogsCommand('web', 9_999_999, false)).toContain('--tail 1000 ')
    expect(dockerLogsCommand('web', -5, false)).toContain('--tail 10 ')
    expect(dockerLogsCommand('web', Number.NaN, false)).toContain('--tail 200 ')
    expect(dockerLogsCommand('$(id)', 50, false)).toBeNull()
    expect(clampLogTail(120.6)).toBe(121)
  })

  it('lệnh vào shell là để dán vào terminal: sudo thường, không -n', () => {
    expect(dockerShellCommand('web', false)).toBe('docker exec -it web sh')
    expect(dockerShellCommand('web', true)).toBe('sudo docker exec -it web sh')
    expect(dockerShellCommand('web x', false)).toBeNull()
  })
})

describe('readDockerStatus', () => {
  it('đọc từ cột STATUS khi không có trường State (Docker cũ)', () => {
    expect(readDockerStatus('Up 3 hours')).toEqual({ state: 'running', health: null, exitCode: null })
    expect(readDockerStatus('Exited (1) 2 days ago')).toEqual({ state: 'exited', health: null, exitCode: 1 })
    expect(readDockerStatus('Restarting (127) 4 seconds ago').state).toBe('restarting')
    expect(readDockerStatus('Created').state).toBe('created')
    expect(readDockerStatus('Dead').state).toBe('dead')
    expect(readDockerStatus('Removal In Progress').state).toBe('removing')
    expect(readDockerStatus('gì đó lạ').state).toBe('unknown')
  })

  it('paused nằm trong ngoặc của một dòng Up', () => {
    expect(readDockerStatus('Up 3 hours (Paused)').state).toBe('paused')
    expect(readDockerStatus('Up 3 hours (Paused)', 'running').state).toBe('paused')
  })

  it('sức khoẻ', () => {
    expect(readDockerStatus('Up 2 minutes (healthy)').health).toBe('healthy')
    expect(readDockerStatus('Up 2 minutes (unhealthy)').health).toBe('unhealthy')
    expect(readDockerStatus('Up 5 seconds (health: starting)').health).toBe('starting')
  })

  it('trường State hợp lệ thì được tin; giá trị lạ thì rơi về STATUS', () => {
    expect(readDockerStatus('Exited (0) 1 hour ago', 'exited')).toEqual({ state: 'exited', health: null, exitCode: 0 })
    expect(readDockerStatus('Up 1 hour', 'weird').state).toBe('running')
  })
})

describe('parseDockerList', () => {
  const stdout = [
    psLine({ ID: ID_WEB, Names: 'shop-web-1', State: 'running', Status: 'Up 3 hours (healthy)', Ports: '0.0.0.0:80->80/tcp', Labels: 'com.docker.compose.project=shop,com.docker.compose.service=web,maintainer=x' }),
    psLine({ ID: ID_DB, Names: 'shop-db-1', Image: 'mysql:8', State: 'running', Status: 'Up 3 hours', Labels: 'com.docker.compose.service=db,com.docker.compose.project=shop' }),
    psLine({ ID: ID_JOB, Names: 'cleanup', Image: 'alpine', State: 'exited', Status: 'Exited (1) 5 minutes ago' }),
    DOCKER_STATS_MARK,
    JSON.stringify({ ID: ID_WEB, Name: 'shop-web-1', CPUPerc: '1.25%', MemPerc: '0.61%', MemUsage: '12.3MiB / 1.9GiB' }),
    // stats bản cũ cắt ID còn 12 ký tự
    JSON.stringify({ Container: ID_DB.slice(0, 12), Name: 'shop-db-1', CPUPerc: '12.00%', MemPerc: '30.50%', MemUsage: '600MiB / 1.9GiB' })
  ].join('\n')

  it('đọc container, nhãn compose và ghép stats', () => {
    const { containers, message } = parseDockerList(stdout)
    expect(message).toBe('')
    expect(containers.map((c) => c.name)).toEqual(['shop-web-1', 'shop-db-1', 'cleanup'])
    expect(containers[0]).toMatchObject({ project: 'shop', service: 'web', health: 'healthy', cpuPct: 1.25, memPct: 0.61, memUsage: '12.3MiB / 1.9GiB', ports: '0.0.0.0:80->80/tcp' })
    expect(containers[1]).toMatchObject({ project: 'shop', service: 'db', cpuPct: 12, memPct: 30.5 })
    expect(containers[2]).toMatchObject({ project: null, state: 'exited', exitCode: 1, cpuPct: null, memUsage: null })
  })

  it('thiếu hẳn phần stats vẫn ra danh sách', () => {
    const { containers } = parseDockerList(psLine({ ID: ID_WEB, Names: 'web', Status: 'Up 1 minute' }))
    expect(containers).toHaveLength(1)
    expect(containers[0]?.cpuPct).toBeNull()
  })

  it('dòng không phải JSON trở thành message, không làm hỏng các dòng còn lại', () => {
    const out = ['WARNING: something', psLine({ ID: ID_WEB, Names: 'web', Status: 'Up 1 minute' }), '{broken', DOCKER_STATS_MARK].join('\n')
    const { containers, message } = parseDockerList(out)
    expect(containers).toHaveLength(1)
    expect(message).toBe('WARNING: something\n{broken')
  })

  it('không có quyền: không có container nào, message giữ nguyên văn để phân loại', () => {
    const out = `permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock\n${DOCKER_STATS_MARK}\n`
    const { containers, message } = parseDockerList(out)
    expect(containers).toEqual([])
    expect(classifyDockerError(message)).toBe('permission')
  })

  it('bỏ dòng thiếu ID hoặc tên; lấy tên đầu khi Names có nhiều tên', () => {
    const out = [psLine({ ID: '', Names: 'x', Status: 'Up' }), psLine({ ID: ID_WEB, Names: 'web,db/web', Status: 'Up 1 minute' })].join('\n')
    expect(parseDockerList(out).containers.map((c) => c.name)).toEqual(['web'])
  })
})

describe('classifyDockerError', () => {
  it('phân loại các thông báo thường gặp', () => {
    expect(classifyDockerError('bash: docker: command not found')).toBe('not-installed')
    expect(classifyDockerError('sh: 1: docker: not found')).toBe('not-installed')
    expect(classifyDockerError('sudo: docker: command not found')).toBe('not-installed')
    expect(classifyDockerError('Got permission denied while trying to connect to the Docker daemon socket')).toBe('permission')
    expect(classifyDockerError('Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?')).toBe('daemon-down')
    expect(classifyDockerError('sudo: a password is required')).toBe('sudo-password')
    expect(classifyDockerError('sudo: a terminal is required to read the password')).toBe('sudo-password')
    expect(classifyDockerError('something else')).toBe('other')
    expect(classifyDockerError('')).toBe('other')
  })
})

describe('dockerTone / dockerSummary', () => {
  it('sự cố: restart lặp, dead, unhealthy, thoát với mã lỗi', () => {
    expect(dockerTone({ state: 'restarting', health: null, exitCode: null })).toBe('problem')
    expect(dockerTone({ state: 'dead', health: null, exitCode: null })).toBe('problem')
    expect(dockerTone({ state: 'running', health: 'unhealthy', exitCode: null })).toBe('problem')
    expect(dockerTone({ state: 'exited', health: null, exitCode: 1 })).toBe('problem')
    expect(dockerTone({ state: 'exited', health: null, exitCode: 137 })).toBe('problem')
  })

  it('dừng bình thường KHÔNG phải sự cố: mã 0, 143 (SIGTERM của docker stop), hoặc không đọc được mã', () => {
    expect(dockerTone({ state: 'exited', health: null, exitCode: 0 })).toBe('stopped')
    expect(dockerTone({ state: 'exited', health: null, exitCode: 143 })).toBe('stopped')
    expect(dockerTone({ state: 'exited', health: null, exitCode: null })).toBe('stopped')
    expect(dockerTone({ state: 'created', health: null, exitCode: null })).toBe('stopped')
  })

  it('đang chạy / tạm dừng', () => {
    expect(dockerTone({ state: 'running', health: 'healthy', exitCode: null })).toBe('running')
    expect(dockerTone({ state: 'running', health: 'starting', exitCode: null })).toBe('running')
    expect(dockerTone({ state: 'paused', health: null, exitCode: null })).toBe('paused')
  })

  it('đếm theo mức', () => {
    const list = [container({}), container({ name: 'b', state: 'exited', exitCode: 2 }), container({ name: 'c', state: 'exited', exitCode: 0 }), container({ name: 'd', state: 'paused' })]
    expect(dockerSummary(list)).toEqual({ problem: 1, running: 1, paused: 1, stopped: 1, total: 4 })
    expect(dockerSummary([])).toEqual({ problem: 0, running: 0, paused: 0, stopped: 0, total: 0 })
  })
})

describe('groupDockerContainers', () => {
  it('gom theo compose project, container lẻ đứng cuối, sự cố nổi lên đầu nhóm', () => {
    const groups = groupDockerContainers([
      container({ name: 'solo-b' }),
      container({ name: 'shop-web', project: 'shop' }),
      container({ name: 'blog-web', project: 'blog' }),
      container({ name: 'shop-worker', project: 'shop', state: 'restarting' }),
      container({ name: 'solo-a', state: 'exited', exitCode: 0 }),
      container({ name: 'shop-db', project: 'shop' })
    ])
    expect(groups.map((g) => g.project)).toEqual(['blog', 'shop', null])
    expect(groups[1]?.containers.map((c) => c.name)).toEqual(['shop-worker', 'shop-db', 'shop-web'])
    expect(groups[2]?.containers.map((c) => c.name)).toEqual(['solo-b', 'solo-a'])
  })

  it('không có container thì không có nhóm nào', () => {
    expect(groupDockerContainers([])).toEqual([])
  })
})

describe('theo dõi log trực tiếp', () => {
  it('dựng lệnh docker logs -f, kẹp --tail và từ chối tên lạ', () => {
    expect(dockerFollowCommand('shop-web', 200, false)).toBe('docker logs -f --tail 200 --timestamps shop-web 2>&1')
    expect(dockerFollowCommand('shop-web', 99_999_999, true)).toBe('sudo -n docker logs -f --tail 1000 --timestamps shop-web 2>&1')
    expect(dockerFollowCommand('web; rm -rf /', 200, false)).toBeNull()
    expect(dockerFollowCommand('$(id)', 200, false)).toBeNull()
    expect(dockerFollowCommand('', 200, false)).toBeNull()
  })

  it('nối dòng mới và bỏ dòng CŨ NHẤT khi vượt trần', () => {
    expect(appendLogLines(['a', 'b'], ['c'])).toEqual(['a', 'b', 'c'])
    expect(appendLogLines(['a', 'b', 'c'], ['d', 'e'], 4)).toEqual(['b', 'c', 'd', 'e'])
    // Một lượt về nhiều hơn cả trần: chỉ giữ phần đuôi
    expect(appendLogLines([], ['1', '2', '3', '4', '5'], 2)).toEqual(['4', '5'])
  })

  it('không sửa mảng đầu vào và giữ đúng trần mặc định', () => {
    const current = ['a']
    const next = appendLogLines(current, ['b'])
    expect(current).toEqual(['a'])
    expect(next).not.toBe(current)
    const many = Array.from({ length: DOCKER_FOLLOW_MAX_LINES + 50 }, (_, i) => String(i))
    const capped = appendLogLines([], many)
    expect(capped).toHaveLength(DOCKER_FOLLOW_MAX_LINES)
    expect(capped[capped.length - 1]).toBe(String(DOCKER_FOLLOW_MAX_LINES + 49))
  })
})

describe('parseDockerSize / formatDockerBytes', () => {
  it('đọc đơn vị thập phân của đĩa và nhị phân của RAM', () => {
    expect(parseDockerSize('0B')).toBe(0)
    expect(parseDockerSize('512B')).toBe(512)
    expect(parseDockerSize('1.5kB')).toBe(1500)
    expect(parseDockerSize('133MB')).toBe(133_000_000)
    expect(parseDockerSize('2.4GB')).toBe(2_400_000_000)
    expect(parseDockerSize('1TB')).toBe(1_000_000_000_000)
    expect(parseDockerSize('12.5MiB')).toBe(Math.round(12.5 * 1024 * 1024))
    expect(parseDockerSize('1GiB')).toBe(1024 ** 3)
  })

  it('đọc được cột RECLAIMABLE có kèm phần trăm', () => {
    expect(parseDockerSize('1.2GB (60%)')).toBe(1_200_000_000)
    expect(parseDockerSize('0B (0%)')).toBe(0)
    expect(parseDockerSize('  45.6MB  ')).toBe(45_600_000)
  })

  it('không đọc được thì trả null chứ không phải 0', () => {
    expect(parseDockerSize('')).toBeNull()
    expect(parseDockerSize('N/A')).toBeNull()
    expect(parseDockerSize('12')).toBeNull()
    expect(parseDockerSize('12 bananas')).toBeNull()
    expect(parseDockerSize('GB')).toBeNull()
  })

  it('in byte theo hệ thập phân như Docker', () => {
    expect(formatDockerBytes(0)).toBe('0 B')
    expect(formatDockerBytes(999)).toBe('999 B')
    expect(formatDockerBytes(1500)).toBe('1.50 kB')
    expect(formatDockerBytes(45_600_000)).toBe('45.6 MB')
    expect(formatDockerBytes(133_000_000)).toBe('133 MB')
    expect(formatDockerBytes(2_400_000_000)).toBe('2.40 GB')
    expect(formatDockerBytes(null)).toBe('—')
  })
})

describe('dung lượng đĩa', () => {
  const DF = [
    JSON.stringify({ Type: 'Images', TotalCount: '12', Active: '5', Size: '4.2GB', Reclaimable: '2.1GB (50%)' }),
    JSON.stringify({ Type: 'Containers', TotalCount: '8', Active: '6', Size: '120MB', Reclaimable: '20MB (16%)' }),
    JSON.stringify({ Type: 'Local Volumes', TotalCount: '4', Active: '3', Size: '30GB', Reclaimable: '1GB (3%)' }),
    JSON.stringify({ Type: 'Build Cache', TotalCount: '40', Active: '0', Size: '900MB', Reclaimable: '900MB' })
  ].join('\n')
  const IMAGES = [
    JSON.stringify({ ID: 'aaaaaaaaaaaa', Repository: 'nginx', Tag: '1.27', Size: '190MB', CreatedSince: '3 weeks ago' }),
    JSON.stringify({ ID: 'bbbbbbbbbbbb', Repository: 'registry.example.com/shop/api', Tag: 'v12', Size: '1.2GB', CreatedSince: '2 days ago' }),
    JSON.stringify({ ID: 'cccccccccccc', Repository: '<none>', Tag: '<none>', Size: '640MB', CreatedSince: '5 months ago' })
  ].join('\n')

  it('lệnh gộp system df và images trong một lượt exec, không dùng $() hay heredoc', () => {
    const cmd = dockerDiskCommand(false)
    expect(cmd).toBe(`docker system df --format '{{json .}}' 2>&1; echo ${DOCKER_IMAGES_MARK}; docker images --format '{{json .}}' 2>/dev/null`)
    expect(dockerDiskCommand(true)).toContain('sudo -n docker system df')
    expect(dockerDiskCommand(true)).toContain('sudo -n docker images')
    expect(cmd).not.toMatch(/\$\(|\$\?|<</)
  })

  it('parse tổng theo loại', () => {
    const { usage, message } = parseDockerDisk(`${DF}\n${DOCKER_IMAGES_MARK}\n${IMAGES}\n`)
    expect(message).toBe('')
    expect(usage.map((u) => u.kind)).toEqual(['images', 'containers', 'volumes', 'cache'])
    expect(usage[0]).toEqual({ kind: 'images', label: 'Images', total: 12, active: 5, sizeBytes: 4_200_000_000, reclaimBytes: 2_100_000_000 })
    expect(usage[2]?.label).toBe('Local Volumes')
    expect(usage[3]?.reclaimBytes).toBe(900_000_000)
    expect(dockerDiskTotals(usage)).toEqual({ sizeBytes: 4_200_000_000 + 120_000_000 + 30_000_000_000 + 900_000_000, reclaimBytes: 2_100_000_000 + 20_000_000 + 1_000_000_000 + 900_000_000 })
  })

  it('image xếp nặng trước và đánh dấu image không tên', () => {
    const { images } = parseDockerDisk(`${DF}\n${DOCKER_IMAGES_MARK}\n${IMAGES}\n`)
    expect(images.map((i) => i.id)).toEqual(['bbbbbbbbbbbb', 'cccccccccccc', 'aaaaaaaaaaaa'])
    expect(images.map((i) => i.dangling)).toEqual([false, true, false])
    expect(images[0]).toMatchObject({ repository: 'registry.example.com/shop/api', tag: 'v12', sizeBytes: 1_200_000_000, created: '2 days ago' })
  })

  it('số không đọc được thành null, loại lạ vẫn được giữ', () => {
    const odd = [
      JSON.stringify({ Type: 'Images', TotalCount: 'N/A', Active: '', Size: '??', Reclaimable: '' }),
      JSON.stringify({ Type: 'Something New', TotalCount: '1', Active: '1', Size: '5MB', Reclaimable: '0B' })
    ].join('\n')
    const { usage } = parseDockerDisk(odd)
    expect(usage[0]).toEqual({ kind: 'images', label: 'Images', total: null, active: null, sizeBytes: null, reclaimBytes: null })
    expect(usage[1]).toMatchObject({ kind: 'other', label: 'Something New', sizeBytes: 5_000_000 })
    // null không được âm thầm thành số ở tổng của loại KHÁC
    expect(dockerDiskTotals(usage)).toEqual({ sizeBytes: 5_000_000, reclaimBytes: 0 })
  })

  it('thiếu phần images (lệnh thứ hai lỗi) thì vẫn có tổng', () => {
    const { usage, images } = parseDockerDisk(`${DF}\n${DOCKER_IMAGES_MARK}\n`)
    expect(usage).toHaveLength(4)
    expect(images).toEqual([])
  })

  it('lỗi của docker về ở message để phân loại', () => {
    const denied = 'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock'
    const { usage, message } = parseDockerDisk(`${denied}\n${DOCKER_IMAGES_MARK}\n`)
    expect(usage).toEqual([])
    expect(classifyDockerError(message)).toBe('permission')
  })
})

describe('dockerPruneCommand', () => {
  it('mỗi loại một lệnh, không bao giờ có -f', () => {
    expect(dockerPruneCommand('containers', false)).toBe('docker container prune')
    expect(dockerPruneCommand('dangling-images', false)).toBe('docker image prune')
    expect(dockerPruneCommand('unused-images', false)).toBe('docker image prune -a')
    expect(dockerPruneCommand('cache', false)).toBe('docker builder prune')
    expect(dockerPruneCommand('volumes', false)).toBe('docker volume prune')
    const kinds: DockerPruneKind[] = ['containers', 'dangling-images', 'unused-images', 'cache', 'volumes']
    for (const kind of kinds) {
      // Thiếu -f thì Docker tự hỏi lại trong terminal — chốt chặn cuối cùng, không được gỡ
      expect(dockerPruneCommand(kind, true)).not.toMatch(/(^|\s)(-f|--force)(\s|$)/)
      // Lệnh để dán vào terminal: sudo thường, không phải `sudo -n`
      expect(dockerPruneCommand(kind, true)).toMatch(/^sudo docker /)
    }
  })

  it('từ chối loại lạ', () => {
    expect(dockerPruneCommand('system' as DockerPruneKind, false)).toBeNull()
    expect(dockerPruneCommand('toString' as DockerPruneKind, false)).toBeNull()
    expect(dockerPruneCommand('' as DockerPruneKind, false)).toBeNull()
  })

  it('mỗi loại ở system df có lệnh dọn tương ứng, loại lạ thì không', () => {
    expect(DOCKER_PRUNE_BY_KIND.images).toEqual(['dangling-images', 'unused-images'])
    expect(DOCKER_PRUNE_BY_KIND.volumes).toEqual(['volumes'])
    expect(DOCKER_PRUNE_BY_KIND.other).toEqual([])
  })
})

describe('lệnh liệt kê đầy đủ (trang Docker mới)', () => {
  it('có đủ các phần, mỗi dấu ngăn là một lệnh echo riêng, không tính Size của container', () => {
    const cmd = dockerListCommand(true)
    for (const mark of [DOCKER_STATS_MARK, DOCKER_INFO_MARK, DOCKER_IMAGES_MARK, DOCKER_VOLUMES_MARK, DOCKER_NETWORKS_MARK]) expect(cmd).toContain(`echo ${mark}`)
    expect(cmd).toContain('sudo -n docker ps -a --no-trunc --size=false')
    expect(cmd).toContain('sudo -n docker info')
    expect(cmd).toContain('sudo -n docker volume ls')
    expect(cmd).toContain('sudo -n docker network ls')
    expect(cmd).not.toMatch(/\$\(|\$\?|<</)
  })

  it('parse đủ các phần, kể cả khi thiếu phần nào', () => {
    const out = [
      psLine({
        ID: ID_WEB,
        Names: 'shop-web-1',
        State: 'running',
        Status: 'Up 2 weeks',
        CreatedAt: '2026-11-01 10:00:00 +0000 UTC',
        Mounts: 'shop_data,/srv/shop/conf',
        Networks: 'shop_default,proxy',
        Ports: '127.0.0.1:8081->80/tcp',
        Labels:
          'com.docker.compose.project=shop,com.docker.compose.project.config_files=/srv/shop/compose.yml,/srv/shop/compose.prod.yml,com.docker.compose.project.working_dir=/srv/shop,com.docker.compose.depends_on=app:service_started:false,cache:service_healthy:true,com.docker.compose.service=web'
      }),
      DOCKER_STATS_MARK,
      JSON.stringify({ ID: ID_WEB, Name: 'shop-web-1', CPUPerc: '2.50%', MemPerc: '0.40%', MemUsage: '60MiB / 16GiB', NetIO: '1.2kB / 648B', BlockIO: '0B / 0B', PIDs: '7' }),
      DOCKER_INFO_MARK,
      '4|17179869184|27.3.1',
      DOCKER_IMAGES_MARK,
      JSON.stringify({ ID: 'aaaaaaaaaaaa', Repository: 'nginx', Tag: '1.27', Size: '192MB', CreatedSince: '3 weeks ago' }),
      DOCKER_VOLUMES_MARK,
      JSON.stringify({ Name: 'shop_data', Driver: 'local', Mountpoint: '/var/lib/docker/volumes/shop_data/_data', Scope: 'local', Labels: 'com.docker.compose.project=shop,com.docker.compose.volume=data' }),
      DOCKER_NETWORKS_MARK,
      JSON.stringify({ ID: 'n1', Name: 'shop_default', Driver: 'bridge', Scope: 'local', Internal: 'false', Labels: 'com.docker.compose.project=shop' }),
      JSON.stringify({ ID: 'n2', Name: 'bridge', Driver: 'bridge', Scope: 'local', Internal: 'false', Labels: '' })
    ].join('\n')
    const r = parseDockerList(out)
    expect(r.containers[0]).toMatchObject({
      project: 'shop',
      service: 'web',
      createdAt: '2026-11-01 10:00:00 +0000 UTC',
      mounts: ['shop_data', '/srv/shop/conf'],
      networks: ['shop_default', 'proxy'],
      workingDir: '/srv/shop',
      configFiles: ['/srv/shop/compose.yml', '/srv/shop/compose.prod.yml'],
      dependsOn: ['app', 'cache'],
      cpuPct: 2.5,
      memBytes: 60 * 1024 ** 2,
      memLimitBytes: 16 * 1024 ** 3,
      netIO: '1.2kB / 648B',
      pids: 7
    })
    expect(r.info).toEqual({ ncpu: 4, memTotalBytes: 17179869184, serverVersion: '27.3.1' })
    expect(r.images.map((i) => `${i.repository}:${i.tag}`)).toEqual(['nginx:1.27'])
    expect(r.volumes).toEqual([{ name: 'shop_data', driver: 'local', mountpoint: '/var/lib/docker/volumes/shop_data/_data', scope: 'local', project: 'shop' }])
    expect(r.networks.map((n) => [n.name, n.project, n.internal])).toEqual([
      ['shop_default', 'shop', false],
      ['bridge', null, false]
    ])

    // Docker cũ / không có quyền gọi `info`: phần đó trống, phần khác vẫn đọc được
    const partial = parseDockerList([psLine({ ID: ID_WEB, Names: 'web', Status: 'Up 1 minute' }), DOCKER_INFO_MARK, 'Error: x', DOCKER_VOLUMES_MARK].join('\n'))
    expect(partial.containers).toHaveLength(1)
    expect(partial.info).toBeNull()
    expect(partial.volumes).toEqual([])
    expect(partial.networks).toEqual([])
  })

  it('dấu ngăn nằm TRONG một dòng JSON (tên container trùng dấu) không cắt nhầm phần', () => {
    const out = [psLine({ ID: ID_WEB, Names: DOCKER_STATS_MARK, Status: 'Up 1 minute' }), DOCKER_STATS_MARK].join('\n')
    expect(parseDockerList(out).containers.map((c) => c.name)).toEqual([DOCKER_STATS_MARK])
  })
})

describe('parseDockerLabels', () => {
  it('giá trị có dấu phẩy được nối lại vào khoá trước', () => {
    const m = parseDockerLabels('a=1,com.docker.compose.project.config_files=/x/a.yml,/x/b.yml,b=2')
    expect(m.get('a')).toBe('1')
    expect(m.get('com.docker.compose.project.config_files')).toBe('/x/a.yml,/x/b.yml')
    expect(m.get('b')).toBe('2')
  })

  it('chuỗi rỗng / mảnh rác đứng đầu không làm hỏng gì', () => {
    expect(parseDockerLabels('').size).toBe(0)
    expect([...parseDockerLabels('junk,k=v')]).toEqual([['k', 'v']])
  })
})

describe('parseDockerUptime / stripDockerHealth', () => {
  it('đọc các câu của Docker', () => {
    expect(parseDockerUptime('Up 2 weeks')).toBe(2 * 604_800)
    expect(parseDockerUptime('Up 14 minutes (healthy)')).toBe(14 * 60)
    expect(parseDockerUptime('Up About an hour')).toBe(3600)
    expect(parseDockerUptime('Up About a minute')).toBe(60)
    expect(parseDockerUptime('Up Less than a second')).toBe(0)
    expect(parseDockerUptime('Up 1 day (Paused)')).toBe(86_400)
    expect(parseDockerUptime('Up 3 seconds (health: starting)')).toBe(3)
  })

  it('container không chạy, hoặc câu lạ → null', () => {
    expect(parseDockerUptime('Exited (0) 2 days ago')).toBeNull()
    expect(parseDockerUptime('Created')).toBeNull()
    expect(parseDockerUptime('Up forever')).toBeNull()
  })

  it('bỏ phần sức khoẻ ở cuối', () => {
    expect(stripDockerHealth('Up 6 days (healthy)')).toBe('Up 6 days')
    expect(stripDockerHealth('Up 3 seconds (health: starting)')).toBe('Up 3 seconds')
    expect(stripDockerHealth('Exited (137) 2 hours ago')).toBe('Exited (137) 2 hours ago')
  })
})

describe('parseDockerPorts', () => {
  it('gộp cặp IPv4/IPv6, giữ cổng chỉ mở cho máy đó, cổng chỉ EXPOSE', () => {
    const ports = parseDockerPorts('0.0.0.0:8080->80/tcp, :::8080->80/tcp, [::]:8080->80/tcp, 127.0.0.1:8081->80/tcp, 9000/tcp')
    expect(ports).toEqual([
      { hostIp: '', hostPort: '8080', target: '80/tcp' },
      { hostIp: '127.0.0.1', hostPort: '8081', target: '80/tcp' },
      { hostIp: '', hostPort: null, target: '9000/tcp' }
    ])
    expect(ports.map(dockerPortAddr)).toEqual([':8080', '127.0.0.1:8081', ''])
    expect(parseDockerPorts('')).toEqual([])
  })
})

describe('dockerUsage', () => {
  it('quy ra phần của cả máy theo số lõi và RAM của docker info', () => {
    const cs = [
      container({ cpuPct: 4, memBytes: 1024 ** 3, memLimitBytes: 16 * 1024 ** 3 }),
      container({ id: ID_DB, cpuPct: 2, memBytes: 1024 ** 3, memLimitBytes: 16 * 1024 ** 3 }),
      container({ id: ID_JOB, state: 'exited' })
    ]
    const u = dockerUsage(cs, { ncpu: 4, memTotalBytes: 8 * 1024 ** 3, serverVersion: '' })
    expect(u).toMatchObject({ cpuSum: 6, cpuPct: 1.5, ncpu: 4, memBytes: 2 * 1024 ** 3, memTotalBytes: 8 * 1024 ** 3, memPct: 25, measured: 2 })
  })

  it('thiếu docker info: RAM cả máy lấy theo trần của stats, CPU không quy ra % máy được', () => {
    const u = dockerUsage([container({ cpuPct: 8, memBytes: 1024 ** 3, memLimitBytes: 4 * 1024 ** 3 })], null)
    expect(u.cpuPct).toBeNull()
    expect(u.cpuSum).toBe(8)
    expect(u.memPct).toBe(25)
  })

  it('không container nào có số đo → null, không phải 0', () => {
    expect(dockerUsage([container({ state: 'exited' })], null)).toMatchObject({ cpuSum: null, memBytes: null, memPct: null, measured: 0 })
  })
})

describe('composeProjects / composeState', () => {
  it('trạng thái chung', () => {
    const s = (o: Partial<Record<'problem' | 'running' | 'paused' | 'stopped', number>>) => {
      const v = { problem: 0, running: 0, paused: 0, stopped: 0, ...o }
      return { ...v, total: v.problem + v.running + v.paused + v.stopped }
    }
    expect(composeState(s({ running: 3 }))).toBe('running')
    expect(composeState(s({ running: 2, problem: 1 }))).toBe('problem')
    expect(composeState(s({ running: 2, stopped: 1 }))).toBe('partial')
    expect(composeState(s({ stopped: 2 }))).toBe('stopped')
    expect(composeState(s({ paused: 2 }))).toBe('paused')
  })

  it('gom theo project, cộng tài nguyên, uptime ngắn nhất / dài nhất', () => {
    const ps = composeProjects([
      container({ name: 'shop-web-1', project: 'shop', status: 'Up 2 weeks', cpuPct: 1, memBytes: 100, workingDir: '/srv/shop' }),
      container({ id: ID_DB, name: 'shop-db-1', project: 'shop', status: 'Up 14 minutes', cpuPct: 2, memBytes: 300 }),
      container({ id: ID_JOB, name: 'cleanup', state: 'exited', status: 'Exited (0) 1 day ago' })
    ])
    expect(ps.map((p) => p.project)).toEqual(['shop', null])
    expect(ps[0]).toMatchObject({ state: 'running', workingDir: '/srv/shop', cpuPct: 3, memBytes: 400, uptimeMin: 14 * 60, uptimeMax: 2 * 604_800 })
    expect(ps[1]).toMatchObject({ state: 'stopped', uptimeMin: null, cpuPct: null })
  })
})

describe('composeLinks', () => {
  it('cổng mở ra host → service, và depends_on; bỏ trùng và tự trỏ vào mình', () => {
    const { entries, deps } = composeLinks([
      container({ name: 'shop-web-1', service: 'web', ports: '0.0.0.0:8081->80/tcp, :::8081->80/tcp', dependsOn: ['app'] }),
      container({ id: ID_DB, name: 'shop-app-1', service: 'app', ports: '9000/tcp', dependsOn: ['db', 'db', 'app'] })
    ])
    expect(entries).toEqual([{ addr: ':8081', target: '80/tcp', service: 'web' }])
    expect(deps).toEqual([
      { from: 'web', to: 'app' },
      { from: 'app', to: 'db' }
    ])
  })
})

describe('ai đang dùng image / volume / network', () => {
  const image = (over: Partial<DockerImageDto>): DockerImageDto => ({ id: 'abcdef123456', repository: 'nginx', tag: '1.27', sizeBytes: 1, created: '', dangling: false, ...over })

  it('image: theo repo:tag, repo trơn = latest, hoặc ID khi container chạy bằng ID', () => {
    const cs = [
      container({ name: 'a', image: 'nginx:1.27' }),
      container({ name: 'b', image: 'redis' }),
      container({ name: 'c', image: 'sha256:abcdef1234567890' + '0'.repeat(48) })
    ]
    expect(dockerImageUsers(image({}), cs)).toEqual(['a', 'c'])
    expect(dockerImageUsers(image({ id: '999999999999', repository: 'redis', tag: 'latest' }), cs)).toEqual(['b'])
    expect(dockerImageUsers(image({ id: '777777777777', repository: '<none>', tag: '<none>', dangling: true }), cs)).toEqual([])
  })

  it('volume và network theo tên trong Mounts / Networks', () => {
    const cs = [container({ name: 'a', mounts: ['data'], networks: ['shop_default'] }), container({ name: 'b', mounts: ['/srv/x'], networks: ['bridge'] })]
    expect(dockerVolumeUsers('data', cs)).toEqual(['a'])
    expect(dockerNetworkUsers('bridge', cs)).toEqual(['b'])
    // Bản main cũ không gửi mounts/networks: không vỡ
    expect(dockerVolumeUsers('data', [{ ...container({}), mounts: undefined as never }])).toEqual([])
  })
})

describe('hành động trên nhiều container', () => {
  it('một lệnh cho nhiều tên; một tên hỏng là từ chối cả lệnh', () => {
    expect(dockerActionCommand(['a', 'b-1', 'c.2'], 'stop', false)).toBe('docker stop a b-1 c.2')
    expect(dockerActionCommand(['a', 'b; rm -rf /'], 'stop', false)).toBeNull()
    expect(dockerActionCommand([], 'stop', false)).toBeNull()
    expect(dockerActionCommand(Array.from({ length: DOCKER_BULK_MAX + 1 }, (_, i) => `c${i}`), 'restart', false)).toBeNull()
  })
})

describe('dockerRunCommand', () => {
  const spec = (over: Partial<DockerRunSpec>): DockerRunSpec => ({ image: 'nginx:1.27', name: '', ports: [], env: [], volumes: [], restart: 'unless-stopped', network: '', ...over })

  it('dựng lệnh đủ phần, nháy đơn chỗ cần', () => {
    const r = dockerRunCommand(
      spec({ name: 'web', ports: ['8080:80', '127.0.0.1:8443:443/tcp'], env: ['TZ=Asia/Ho_Chi_Minh', "GREETING=it's ok"], volumes: ['data:/usr/share/nginx/html:ro'], network: 'shop_default' }),
      false
    )
    expect(r.invalid).toEqual([])
    expect(r.command).toBe(
      "docker run -d --name web --restart unless-stopped --network shop_default -p 8080:80 -p 127.0.0.1:8443:443/tcp -e TZ=Asia/Ho_Chi_Minh -e 'GREETING=it'\\''s ok' -v data:/usr/share/nginx/html:ro nginx:1.27"
    )
    expect(dockerRunCommand(spec({ restart: 'no' }), true).command).toBe('sudo docker run -d nginx:1.27')
  })

  it('báo đúng ô sai, không dựng lệnh', () => {
    expect(dockerRunCommand(spec({ image: 'nginx; id' }), false)).toEqual({ command: null, invalid: ['image'] })
    expect(dockerRunCommand(spec({ name: 'a b', ports: ['99999:80'], env: ['1BAD=x'], volumes: ['relative'], network: '$(id)' }), false).invalid).toEqual(['name', 'ports', 'env', 'volumes', 'network'])
    expect(dockerRunCommand(spec({ env: ['A=line\nrm -rf /'] }), false).invalid).toEqual(['env'])
    expect(dockerRunCommand(spec({ restart: 'sometimes' as never }), false).invalid).toEqual(['restart'])
  })
})

describe('dockerComposeCommand', () => {
  it('cd vào thư mục compose, -p và -f lấy từ nhãn', () => {
    const p = { project: 'shop', workingDir: '/srv/my shop', configFiles: ['/srv/my shop/compose.yml'] }
    expect(dockerComposeCommand('logs', p, false)).toBe("cd '/srv/my shop' && docker compose -p shop -f '/srv/my shop/compose.yml' logs -f --tail 200")
    expect(dockerComposeCommand('up', { ...p, workingDir: null }, true)).toBe(
      "sudo docker compose -p shop -f '/srv/my shop/compose.yml' pull && sudo docker compose -p shop -f '/srv/my shop/compose.yml' up -d"
    )
  })

  it('không dựng được thì null', () => {
    expect(dockerComposeCommand('logs', { project: null, workingDir: '/srv', configFiles: [] }, false)).toBeNull()
    expect(dockerComposeCommand('logs', { project: 'Shop;id', workingDir: '/srv', configFiles: [] }, false)).toBeNull()
    expect(dockerComposeCommand('logs', { project: 'shop', workingDir: null, configFiles: [] }, false)).toBeNull()
    expect(dockerComposeCommand('logs', { project: 'shop', workingDir: 'relative', configFiles: ['also-relative.yml'] }, false)).toBeNull()
  })
})

describe('quét fleet: nhớ host nào có Docker', () => {
  it('kết quả quét → có / không / không biết', () => {
    expect(dockerPresence({ ok: true })).toBe(true)
    expect(dockerPresence({ ok: false, errorCode: 'not-installed' })).toBe(false)
    expect(dockerPresence({ ok: false, errorCode: 'daemon-down' })).toBe(true)
    expect(dockerPresence({ ok: false, errorCode: 'permission' })).toBe(true)
    // sudo chặn trước khi kịp tìm docker; mất kết nối: không kết luận được gì
    expect(dockerPresence({ ok: false, errorCode: 'sudo-password' })).toBeNull()
    expect(dockerPresence({ ok: false, errorCode: 'other' })).toBeNull()
    expect(dockerPresence({ ok: false })).toBeNull()
  })

  it('ghi nhận không sửa đầu vào; "không biết" giữ nguyên điều đã nhớ', () => {
    const memo = { a: { docker: true, at: 1 } }
    expect(rememberDockerPresence(memo, 'a', null, 5)).toBe(memo)
    const next = rememberDockerPresence(memo, 'b', false, 5)
    expect(next).toEqual({ a: { docker: true, at: 1 }, b: { docker: false, at: 5 } })
    expect(memo).toEqual({ a: { docker: true, at: 1 } })
  })

  it('đọc lại từ localStorage bỏ mục hỏng', () => {
    expect(normalizeDockerFleetMemo({ a: { docker: true, at: 3 }, b: { docker: 'yes', at: 1 }, c: null, d: { docker: false, at: Number.NaN } })).toEqual({ a: { docker: true, at: 3 } })
    expect(normalizeDockerFleetMemo(null)).toEqual({})
    expect(normalizeDockerFleetMemo([1, 2])).toEqual({})
    expect(normalizeDockerFleetMemo('x')).toEqual({})
  })
})
