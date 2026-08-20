/**
 * mcp-runtime-status.ts
 *
 * E2 连接器运行态状态机（方案 D：复用现有 gateway，禁另起炉灶）。
 *
 * 职责边界（交叉评审 system-review 已确认）：
 * - **E2 状态机 = 观测/上报 + 阈值判定**（断线 → 3 次/10s 重连判定 → UI 徽标）
 * - **gateway = 实际连接/重连动作**（store/gateway 已有指数退避自动重连，不重写）
 *
 * 状态流转：
 *   connected ──(gateway 上报断线)──▶ disconnected
 *   disconnected ──(发起重连)──▶ reconnecting（3 次/10s 内）
 *   reconnecting ──(成功)──▶ connected / (3 次全失败)──▶ disconnected（等待手动）
 *
 * 本模块为纯 TS（不依赖 electron/gateway 实例），事件源以注入方式提供，vitest 可直测全路径。
 */

/** E2 运行态可见状态（业务化：驱动 UI 徽标「连接正常/断了已自动恢复」）。 */
export type ConnectorRuntimeStatus =
  | 'connected'
  | 'disconnected'
  | 'reconnecting'
  | 'unauthorized'

export type RuntimeEvent =
  | { type: 'connected' }
  | { type: 'disconnected' }
  | { type: 'reconnecting' }
  | { type: 'reconnected' }
  | { type: 'unauthorized' }

export interface RuntimeStatusMachineOptions {
  /** 最大重连次数（任务卡裁决值：3） */
  maxRetries?: number
  /** 重连间隔毫秒（任务卡裁决值：10s=10000） */
  retryIntervalMs?: number
  /** 时钟注入（测试可控） */
  now?: () => number
  /** 调度器注入（测试可控；默认 window.setTimeout） */
  schedule?: (fn: () => void, ms: number) => void
}

export interface RuntimeStatusSnapshot {
  status: ConnectorRuntimeStatus
  retryCount: number
  lastDisconnectedAt: number | null
}

const DEFAULT_OPTIONS: Required<Pick<RuntimeStatusMachineOptions, 'maxRetries' | 'retryIntervalMs'>> = {
  maxRetries: 3,
  retryIntervalMs: 10_000
}

/**
 * 创建连接器运行态状态机。
 *
 * @param onSnapshot 状态变化回调（驱动 UI 徽标）
 * @param triggerReconnect 发起实际重连的动作（应转发 gateway 的重连能力；E2 仅判定阈值）
 */
export function createRuntimeStatusMachine(
  onSnapshot: (snapshot: RuntimeStatusSnapshot) => void,
  triggerReconnect: () => void,
  options: RuntimeStatusMachineOptions = {}
) {
  const maxRetries = options.maxRetries ?? DEFAULT_OPTIONS.maxRetries
  const retryIntervalMs = options.retryIntervalMs ?? DEFAULT_OPTIONS.retryIntervalMs
  const now = options.now ?? (() => Date.now())
  const schedule = options.schedule ?? (fn => setTimeout(fn, retryIntervalMs))

  let snapshot: RuntimeStatusSnapshot = {
    status: 'connected',
    retryCount: 0,
    lastDisconnectedAt: null
  }

  let timer: unknown = null

  const emit = () => onSnapshot({ ...snapshot })

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer as ReturnType<typeof setTimeout>)
      timer = null
    }
  }

  const beginRetry = () => {
    snapshot = { ...snapshot, status: 'reconnecting' }
    emit()
    // 触发 gateway 实际重连（复用现有 gateway，非另起炉灶）
    triggerReconnect()
    // 在重连等待期调度下一次判定：若期间未收到恢复事件，进入下一轮
    scheduleNextRetry()
  }

  const scheduleNextRetry = () => {
    timer = schedule(() => {
      if (snapshot.status !== 'reconnecting') {
        return
      }

      const nextCount = snapshot.retryCount + 1

      if (nextCount > maxRetries) {
        // 重连次数达上限（3 次/10s 已全部尝试）→ 转 disconnected，等待手动一键重连
        snapshot = { ...snapshot, status: 'disconnected', retryCount: maxRetries }
        clearTimer()
        emit()

        return
      }

      snapshot = { ...snapshot, retryCount: nextCount }
      beginRetry()
    }, retryIntervalMs)
  }

  return {
    snapshot: (): RuntimeStatusSnapshot => ({ ...snapshot }),

    /** 处理运行态事件（由 gateway 事件源/轮询上报驱动）。 */
    handleEvent: (event: RuntimeEvent): RuntimeStatusSnapshot => {
      switch (event.type) {
        case 'connected':
          clearTimer()
          snapshot = { status: 'connected', retryCount: 0, lastDisconnectedAt: null }
          emit()

          break

        case 'disconnected':
          if (snapshot.status === 'connected') {
            snapshot = { ...snapshot, status: 'disconnected', retryCount: 1, lastDisconnectedAt: now() }
          }

          beginRetry()

          break

        case 'reconnected':
          clearTimer()
          snapshot = { status: 'connected', retryCount: 0, lastDisconnectedAt: null }
          emit()

          break

        case 'reconnecting':
          // 外部已发起重连（如 gateway 自行恢复）：进入重连中状态
          if (snapshot.status !== 'connected') {
            snapshot = { ...snapshot, status: 'reconnecting' }
            emit()
          }

          break

        case 'unauthorized':
          clearTimer()
          snapshot = { status: 'unauthorized', retryCount: 0, lastDisconnectedAt: null }
          emit()

          break

        default:
          break
      }

      return { ...snapshot }
    },

    /** 手动重连（用户点「一键重连」按钮）。 */
    reconnectNow: (): RuntimeStatusSnapshot => {
      clearTimer()
      snapshot = { ...snapshot, status: 'reconnecting', retryCount: 0 }
      emit()
      triggerReconnect()

      return { ...snapshot }
    },

    dispose: () => {
      clearTimer()
    }
  }
}

/**
 * 业务化徽标文案键（UI 层使用）：
 * connected →「连接正常」；reconnecting →「重连中」；disconnected →「断了已自动恢复」
 */
export function statusBadgeKey(status: ConnectorRuntimeStatus): string {
  switch (status) {
    case 'connected':
      return 'connected'

    case 'reconnecting':
      return 'reconnecting'

    case 'unauthorized':
      return 'unauthorized'

    case 'disconnected':
      return 'disconnected'

    default:
      return 'disconnected'
  }
}
