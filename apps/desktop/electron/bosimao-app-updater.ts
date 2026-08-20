import type { AppUpdater, UpdateCheckResult, UpdateInfo } from 'electron-updater'

export type BosimaoAppUpdateStage =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'current'
  | 'error'

export interface BosimaoAppUpdateState {
  stage: BosimaoAppUpdateStage
  currentVersion: string
  availableVersion: string | null
  progress: number | null
  message: string
  error: string | null
  checkedAt: number | null
}

export interface BosimaoAppUpdaterDeps {
  updater: Pick<
    AppUpdater,
    | 'autoDownload'
    | 'autoInstallOnAppQuit'
    | 'allowPrerelease'
    | 'allowDowngrade'
    | 'channel'
    | 'disableWebInstaller'
    | 'checkForUpdates'
    | 'downloadUpdate'
    | 'quitAndInstall'
    | 'setFeedURL'
    | 'on'
  >
  currentVersion: string
  packaged: boolean
  channel: string
  publishUrl: string
  releaseBackend: () => Promise<{ unlocked: boolean }>
  prepareRollback?: (targetVersion: string, onProgress?: (percent: number) => void) => Promise<boolean>
  emit: (state: BosimaoAppUpdateState) => void
  now?: () => number
}

const cleanVersion = (value: unknown): string => String(value || '').trim().replace(/^v/, '')

export function canInstallAppUpdate(activeWorkCount: number, updateInFlight: boolean): boolean {
  return Number.isFinite(activeWorkCount) && activeWorkCount === 0 && !updateInFlight
}

export function publishConfigReady(packaged: boolean, publishUrl: string): boolean {
  if (!packaged) return false
  try {
    const parsed = new URL(publishUrl)
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function createBosimaoAppUpdater(deps: BosimaoAppUpdaterDeps) {
  const now = deps.now ?? Date.now
  let updateInfo: UpdateInfo | null = null
  let busy = false
  let state: BosimaoAppUpdateState = {
    stage: 'idle',
    currentVersion: cleanVersion(deps.currentVersion),
    availableVersion: null,
    progress: null,
    message: '波斯猫客户端已就绪。',
    error: null,
    checkedAt: null
  }

  const setState = (patch: Partial<BosimaoAppUpdateState>) => {
    state = { ...state, ...patch }
    deps.emit({ ...state })
    return { ...state }
  }

  const configured = publishConfigReady(deps.packaged, deps.publishUrl)
  if (configured) {
    deps.updater.setFeedURL({ provider: 'generic', url: deps.publishUrl })
    deps.updater.autoDownload = false
    deps.updater.autoInstallOnAppQuit = false
    deps.updater.allowPrerelease = deps.channel !== 'stable'
    deps.updater.channel = deps.channel
    deps.updater.allowDowngrade = false
    deps.updater.disableWebInstaller = true

    deps.updater.on('checking-for-update', () => {
      setState({ stage: 'checking', message: '正在检查波斯猫客户端更新。', error: null, progress: null })
    })
    deps.updater.on('update-available', info => {
      updateInfo = info
      setState({
        stage: 'available',
        availableVersion: cleanVersion(info.version),
        message: '发现新的波斯猫客户端版本。',
        checkedAt: now()
      })
    })
    deps.updater.on('update-not-available', info => {
      updateInfo = null
      setState({
        stage: 'current',
        availableVersion: cleanVersion(info.version) || state.currentVersion,
        message: '当前已是最新版本。',
        checkedAt: now(),
        progress: null
      })
    })
    deps.updater.on('download-progress', progress => {
      setState({
        stage: 'downloading',
        progress: Number.isFinite(progress.percent) ? Math.max(0, Math.min(100, progress.percent)) : null,
        message: '正在下载波斯猫客户端更新。'
      })
    })
    deps.updater.on('update-downloaded', info => {
      updateInfo = info
      setState({
        stage: 'ready',
        availableVersion: cleanVersion(info.version),
        progress: 100,
        message: '更新已准备好，重启后完成安装。'
      })
    })
    deps.updater.on('error', error => {
      busy = false
      setState({ stage: 'error', message: '更新暂时不可用。', error: error?.message || String(error), progress: null })
    })
  }

  const publicStatus = () => ({
    ...state,
    supported: configured,
    channel: deps.channel,
    updateAvailable: state.stage === 'available' || state.stage === 'downloading' || state.stage === 'ready',
    targetVersion: state.availableVersion
  })

  return {
    status: publicStatus,
    async check() {
      if (!configured) {
        return { ...setState({ stage: 'error', message: '此构建未配置受信任的更新通道。', error: 'update-channel-unavailable' }), supported: false }
      }
      if (busy) return { ...state, supported: true }
      busy = true
      try {
        const result: UpdateCheckResult | null = await deps.updater.checkForUpdates()
        if (result?.updateInfo) updateInfo = result.updateInfo
        return publicStatus()
      } finally {
        busy = false
      }
    },
    async download() {
      if (!configured || !updateInfo || state.stage !== 'available') {
        return { ok: false, error: 'update-not-ready' }
      }
      if (busy) return { ok: false, error: 'update-busy' }
      busy = true
      setState({ stage: 'downloading', progress: 0, message: '正在下载波斯猫客户端更新。', error: null })
      try {
        await deps.updater.downloadUpdate()
        return { ok: true }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setState({ stage: 'error', message: '更新下载失败。', error: message, progress: null })
        return { ok: false, error: 'download-failed' }
      } finally {
        busy = false
      }
    },
    async install() {
      if (!configured || state.stage !== 'ready') return { ok: false, error: 'update-not-downloaded' }
      if (busy) return { ok: false, error: 'update-busy' }
      busy = true
      setState({ stage: 'installing', message: '正在安全关闭波斯猫客户端并安装更新。', error: null })
      const lock = await deps.releaseBackend()
      if (!lock.unlocked) {
        busy = false
        setState({ stage: 'ready', message: '有任务仍在运行，更新尚未安装。', error: 'active-work-blocked-install' })
        return { ok: false, error: 'active-work-blocked-install' }
      }
      if (deps.prepareRollback && !(await deps.prepareRollback(state.availableVersion || '', percent => {
        setState({ stage: 'installing', progress: percent, message: '正在建立安全回退点…' })
      }))) {
        busy = false
        setState({ stage: 'ready', message: '无法建立安全回退点，更新尚未安装。', error: 'rollback-prepare-failed' })
        return { ok: false, error: 'rollback-prepare-failed' }
      }
      deps.updater.quitAndInstall(false, true)
      return { ok: true, handedOff: true }
    }
  }
}
