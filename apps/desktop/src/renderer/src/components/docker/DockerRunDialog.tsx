import { useState } from 'react'
import { DOCKER_RESTARTS, dockerRunCommand, type DockerRestart, type DockerRunField } from '@infra/shared'
import { Button, Field, Modal, Select, TextArea, TextInput } from '../ui'
import { DIcon } from './DockerArt'
import type { useT } from '../../i18n'
import type { I18nKey } from '../../i18n/dict'

type T = ReturnType<typeof useT>

const FIELD_KEY: Record<DockerRunField, I18nKey> = {
  image: 'docker.run.image',
  name: 'docker.run.name',
  ports: 'docker.run.ports',
  env: 'docker.run.env',
  volumes: 'docker.run.volumes',
  restart: 'docker.run.restart',
  network: 'docker.run.network'
}
const RESTART_KEY: Record<DockerRestart, I18nKey> = {
  'unless-stopped': 'docker.run.rUnlessStopped',
  always: 'docker.run.rAlways',
  'on-failure': 'docker.run.rOnFailure',
  no: 'docker.run.rNo'
}

const lines = (s: string): string[] =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)

/**
 * Hộp "Tạo container": dựng lệnh `docker run -d …` từ vài ô, xem trước lệnh, rồi CHÉP và mở terminal
 * tới host. App không tự chạy (cùng lệ với lệnh vào shell / lệnh dọn): user thấy đúng lệnh mình dán,
 * và `docker run` có thể phải pull image lâu — trong terminal thì thấy được tiến độ.
 */
export function DockerRunDialog({
  hostLabel,
  networks,
  sudo,
  production,
  onCancel,
  onCopy,
  t
}: {
  hostLabel: string
  networks: string[]
  sudo: boolean
  production: boolean
  onCancel: () => void
  onCopy: (command: string) => void
  t: T
}) {
  const [image, setImage] = useState('')
  const [name, setName] = useState('')
  const [ports, setPorts] = useState('')
  const [env, setEnv] = useState('')
  const [volumes, setVolumes] = useState('')
  const [restart, setRestart] = useState<DockerRestart>('unless-stopped')
  const [network, setNetwork] = useState('')
  const res = dockerRunCommand({ image, name, ports: lines(ports), env: lines(env), volumes: lines(volumes), restart, network }, sudo)
  // Ô ảnh còn trống thì chưa phải lỗi — chỉ là chưa điền
  const invalid = res.invalid.filter((f) => !(f === 'image' && image.trim() === ''))
  const bad = (f: DockerRunField): boolean => invalid.includes(f)
  const ring = (f: DockerRunField): string => (bad(f) ? '!border-danger' : '')

  return (
    <Modal
      title={t('docker.run.title')}
      onClose={onCancel}
      closeOnBackdrop={false}
      width="w-[min(46rem,94vw)]"
      header={
        <div className="flex items-start gap-3">
          <span className="bg-accent-soft/60 text-accent-fg flex size-10 shrink-0 items-center justify-center rounded-xl">
            <DIcon name="plus" size={20} />
          </span>
          <div className="min-w-0">
            <h3 className="text-content text-base font-semibold">{t('docker.run.title')}</h3>
            <p className="text-subtle text-xs">{t('docker.run.sub', { host: hostLabel })}</p>
          </div>
        </div>
      }
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="text-subtle mr-auto text-[11px]">{t('docker.run.footNote')}</span>
          <Button onClick={onCancel}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={res.command === null} onClick={() => res.command && onCopy(res.command)}>
            {t('docker.run.copy')}
          </Button>
        </div>
      }
    >
      {/* thân Modal không phải @container — tự đặt để 2 cột theo bề rộng hộp, không theo cửa sổ */}
      <div className="@container">
      <div className="grid w-full gap-x-4 @xl:grid-cols-2">
        <Field label={`${t('docker.run.image')} *`}>
          <TextInput autoFocus value={image} onChange={(e) => setImage(e.target.value)} placeholder="nginx:1.27" className={ring('image')} spellCheck={false} />
        </Field>
        <Field label={t('docker.run.name')}>
          <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="web" className={ring('name')} spellCheck={false} />
        </Field>
        <Field label={t('docker.run.ports')}>
          <TextArea rows={3} value={ports} onChange={(e) => setPorts(e.target.value)} placeholder={'8080:80\n127.0.0.1:8443:443'} className={ring('ports')} spellCheck={false} />
        </Field>
        <Field label={t('docker.run.volumes')}>
          <TextArea rows={3} value={volumes} onChange={(e) => setVolumes(e.target.value)} placeholder={'web_data:/usr/share/nginx/html\n/srv/web/conf:/etc/nginx/conf.d:ro'} className={ring('volumes')} spellCheck={false} />
        </Field>
        <Field label={t('docker.run.env')}>
          <TextArea rows={3} value={env} onChange={(e) => setEnv(e.target.value)} placeholder={'TZ=Asia/Ho_Chi_Minh\nAPP_ENV=production'} className={ring('env')} spellCheck={false} />
        </Field>
        <div>
          <Field label={t('docker.run.restart')}>
            <Select value={restart} onChange={(e) => setRestart(e.target.value as DockerRestart)}>
              {DOCKER_RESTARTS.map((r) => (
                <option key={r} value={r}>
                  {t(RESTART_KEY[r])}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t('docker.run.network')}>
            <Select value={network} onChange={(e) => setNetwork(e.target.value)} className={ring('network')}>
              <option value="">{t('docker.run.networkDefault')}</option>
              {networks.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>
      </div>
      <p className="text-warning mb-2 text-[11px] leading-relaxed">{t('docker.run.secretWarn')}</p>
      {production && <p className="text-danger mb-2 text-xs font-medium">{t('docker.confirmProduction')}</p>}
      <div className="text-muted mb-1 text-[11px] font-medium tracking-wide uppercase">{t('docker.run.preview')}</div>
      {res.command ? (
        <pre className="bg-input text-content rounded px-2.5 py-2 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap select-text">{res.command}</pre>
      ) : (
        <p className="bg-input text-subtle rounded px-2.5 py-2 text-[11px]">
          {invalid.length > 0 ? t('docker.run.invalid', { fields: invalid.map((f) => t(FIELD_KEY[f])).join(', ') }) : t('docker.run.needImage')}
        </p>
      )}
    </Modal>
  )
}
