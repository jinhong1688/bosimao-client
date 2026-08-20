import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { test } from 'vitest'

import { createBosimaoAppUpdater, publishConfigReady } from './bosimao-app-updater'

class FakeUpdater extends EventEmitter {
  autoDownload = true
  autoInstallOnAppQuit = true
  allowPrerelease = false
  allowDowngrade = true
  _channel: string | null = null
  get channel(): string | null { return this._channel }
  set channel(v: string | null) { this._channel = v; this.allowDowngrade = true }
  disableWebInstaller = false
  feed: unknown = null
  checkResult: any = null
  downloaded = 0
  installed: Array<[boolean, boolean]> = []

  async checkForUpdates() {
    return this.checkResult
  }

  async downloadUpdate() {
    this.downloaded += 1
    return []
  }

  quitAndInstall(silent: boolean, forceRunAfter: boolean) {
    this.installed.push([silent, forceRunAfter])
  }

  setFeedURL(feed: unknown) {
    this.feed = feed
  }
}

const info = { version: '0.2.0', files: [], path: '', sha512: '', releaseDate: '2026-08-08' }

function subject(options: { packaged?: boolean; publishUrl?: string; unlocked?: boolean; rollbackReady?: boolean } = {}) {
  const updater = new FakeUpdater()
  const emitted: any[] = []
  const appUpdater = createBosimaoAppUpdater({
    updater: updater as any,
    currentVersion: '0.1.2-rc',
    packaged: options.packaged ?? true,
    channel: 'rc',
    publishUrl: options.publishUrl ?? 'https://updates.example.test/bosimao/rc',
    releaseBackend: async () => ({ unlocked: options.unlocked ?? true }),
    prepareRollback: async () => options.rollbackReady ?? true,
    emit: state => emitted.push(state),
    now: () => 123
  })
  return { appUpdater, emitted, updater }
}

test('only packaged builds with an HTTPS channel enable application updates', () => {
  assert.equal(publishConfigReady(true, 'https://updates.example.test/channel'), true)
  assert.equal(publishConfigReady(false, 'https://updates.example.test/channel'), false)
  assert.equal(publishConfigReady(true, 'http://updates.example.test/channel'), false)
  assert.equal(publishConfigReady(true, ''), false)
})

test('unconfigured builds fail closed without contacting an update service', async () => {
  const { appUpdater, updater } = subject({ publishUrl: '' })
  const result = await appUpdater.check()
  assert.equal(result.supported, false)
  assert.equal(result.error, 'update-channel-unavailable')
  assert.equal(updater.listenerCount('update-available'), 0)
})

test('configured builds pin the signed package channel and reject downgrade/web installers', () => {
  const { updater } = subject()
  assert.deepEqual(updater.feed, {
    provider: 'generic',
    url: 'https://updates.example.test/bosimao/rc'
  })
  assert.equal(updater.allowDowngrade, false)
  assert.equal(updater.channel, 'rc')
  assert.equal(updater.disableWebInstaller, true)
})

test('available update downloads before it can be installed', async () => {
  const { appUpdater, updater } = subject()
  updater.checkResult = { updateInfo: info }
  updater.emit('update-available', info)

  assert.equal(appUpdater.status().stage, 'available')
  assert.equal(appUpdater.status().updateAvailable, true)
  assert.equal(appUpdater.status().targetVersion, '0.2.0')
  assert.deepEqual(await appUpdater.download(), { ok: true })
  assert.equal(updater.downloaded, 1)
  assert.deepEqual(await appUpdater.install(), { ok: false, error: 'update-not-downloaded' })

  updater.emit('update-downloaded', info)
  assert.equal(appUpdater.status().stage, 'ready')
  assert.deepEqual(await appUpdater.install(), { ok: true, handedOff: true })
  assert.deepEqual(updater.installed, [[false, true]])
})

test('active work blocks install and leaves the downloaded package ready', async () => {
  const { appUpdater, updater } = subject({ unlocked: false })
  updater.emit('update-available', info)
  updater.emit('update-downloaded', info)

  assert.deepEqual(await appUpdater.install(), { ok: false, error: 'active-work-blocked-install' })
  assert.equal(appUpdater.status().stage, 'ready')
  assert.equal(updater.installed.length, 0)
})

test('install fails closed when the old client and kernel cannot be frozen', async () => {
  const { appUpdater, updater } = subject({ rollbackReady: false })
  updater.emit('update-available', info)
  updater.emit('update-downloaded', info)

  assert.deepEqual(await appUpdater.install(), { ok: false, error: 'rollback-prepare-failed' })
  assert.equal(appUpdater.status().stage, 'ready')
  assert.equal(updater.installed.length, 0)
})

test('customer-facing state describes one Bosimao package, not a second runtime update', () => {
  const { appUpdater, updater, emitted } = subject()
  updater.emit('update-available', info)
  updater.emit('download-progress', { percent: 42 })
  updater.emit('update-downloaded', info)

  const text = JSON.stringify([appUpdater.status(), ...emitted])
  assert.match(text, /波斯猫客户端/)
  assert.doesNotMatch(text, /venv|backend|runtime|git|branch|command/i)
})
