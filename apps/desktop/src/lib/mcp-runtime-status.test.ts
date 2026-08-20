import { describe, expect, it, vi } from 'vitest'

import { createRuntimeStatusMachine, type RuntimeStatusSnapshot, statusBadgeKey } from './mcp-runtime-status'

/** 收集快照的辅助。 */
function collectSnapshots(machine: ReturnType<typeof createRuntimeStatusMachine>) {
  const snapshots: RuntimeStatusSnapshot[] = []

  return {
    snapshots,
    record: (s: RuntimeStatusSnapshot) => snapshots.push(s)
  }
}

/** 可控调度器：收集回调手动触发，避免 fake timers 不可靠。 */
function makeScheduler() {
  const pending: Array<{ fn: () => void }> = []

  return {
    schedule: (fn: () => void) => {
      pending.push({ fn })
    },
    /** 触发最早挂起的调度回调（按 FIFO）。 */
    flushNext: () => {
      const next = pending.shift()

      if (next) {
        next.fn()
      }
    },
    flushAll: () => {
      while (pending.length) {
        const next = pending.shift()

        if (next) {
          next.fn()
        }
      }
    },
    pendingCount: () => pending.length
  }
}

describe('mcp-runtime-status 状态机（断线→重连全路径）', () => {
  it('初始状态为 connected，徽标键 connected', () => {
    const machine = createRuntimeStatusMachine(() => {}, () => {})
    expect(machine.snapshot().status).toBe('connected')
    expect(statusBadgeKey('connected')).toBe('connected')
  })

  it('断线 → reconnecting（触发 gateway 重连动作）→ 恢复 connected', () => {
    const reconnect = vi.fn()
    const machine = createRuntimeStatusMachine(() => {}, reconnect)

    const s1 = machine.handleEvent({ type: 'disconnected' })
    expect(s1.status).toBe('reconnecting')
    expect(reconnect).toHaveBeenCalledTimes(1)

    const s2 = machine.handleEvent({ type: 'reconnected' })
    expect(s2.status).toBe('connected')
    expect(s2.retryCount).toBe(0)
  })

  it('3 次重连全失败 → disconnected（等待手动一键重连）', () => {
    const reconnect = vi.fn()
    const sched = makeScheduler()

    const machine = createRuntimeStatusMachine(() => {}, reconnect, {
      maxRetries: 3,
      retryIntervalMs: 10_000,
      schedule: sched.schedule
    })

    // 断线 → 第 1 次重连判定
    machine.handleEvent({ type: 'disconnected' })
    expect(machine.snapshot().status).toBe('reconnecting')
    expect(reconnect).toHaveBeenCalledTimes(1)

    // 第 1 个 10s tick → 第 2 次重连（retryCount 1→2）
    sched.flushNext()
    expect(reconnect).toHaveBeenCalledTimes(2)
    expect(machine.snapshot().retryCount).toBe(2)

    // 第 2 个 10s tick → 第 3 次重连（retryCount 2→3）
    sched.flushNext()
    expect(reconnect).toHaveBeenCalledTimes(3)
    expect(machine.snapshot().retryCount).toBe(3)

    // 第 3 个 10s tick → 3 次达上限 → disconnected
    sched.flushNext()
    expect(machine.snapshot().status).toBe('disconnected')
    expect(machine.snapshot().retryCount).toBe(3)
    expect(reconnect).toHaveBeenCalledTimes(3)
  })

  it('重连成功在 3 次内即恢复，不再继续重试', () => {
    const reconnect = vi.fn()
    const sched = makeScheduler()

    const machine = createRuntimeStatusMachine(() => {}, reconnect, {
      maxRetries: 3,
      retryIntervalMs: 10_000,
      schedule: sched.schedule
    })

    machine.handleEvent({ type: 'disconnected' })
    sched.flushNext()
    expect(reconnect).toHaveBeenCalledTimes(2)

    // 第 2 次重连期间恢复
    const s = machine.handleEvent({ type: 'reconnected' })
    expect(s.status).toBe('connected')

    // 不再有额外重试（挂起回调因状态非 reconnecting 而短路）
    sched.flushAll()
    expect(reconnect).toHaveBeenCalledTimes(2)
    expect(machine.snapshot().status).toBe('connected')
  })

  it('一键重连（reconnectNow）重置重试计数并触发 gateway 重连', () => {
    const reconnect = vi.fn()
    const machine = createRuntimeStatusMachine(() => {}, reconnect, { maxRetries: 3 })

    machine.handleEvent({ type: 'disconnected' })
    const s = machine.reconnectNow()
    expect(s.status).toBe('reconnecting')
    expect(s.retryCount).toBe(0)
    expect(reconnect).toHaveBeenCalledTimes(2) // 断线1次 + 手动1次
  })

  it('unauthorized 事件 → 状态 unauthorized（触发重新授权）', () => {
    const machine = createRuntimeStatusMachine(() => {}, () => {})
    const s = machine.handleEvent({ type: 'unauthorized' })
    expect(s.status).toBe('unauthorized')
    expect(statusBadgeKey('unauthorized')).toBe('unauthorized')
  })

  it('断开时间戳在断线时记录', () => {
    const now = vi.fn().mockReturnValue(1_700_000_000_000)
    const machine = createRuntimeStatusMachine(() => {}, () => {}, { now })

    machine.handleEvent({ type: 'disconnected' })
    expect(machine.snapshot().lastDisconnectedAt).toBe(1_700_000_000_000)
  })

  it('徽标键映射业务化文案', () => {
    expect(statusBadgeKey('connected')).toBe('connected')
    expect(statusBadgeKey('disconnected')).toBe('disconnected')
    expect(statusBadgeKey('reconnecting')).toBe('reconnecting')
  })
})

describe('mcp-runtime-status 快照上报', () => {
  it('每次事件触发 onSnapshot 回调', () => {
    const snapshots: RuntimeStatusSnapshot[] = []
    const machine = createRuntimeStatusMachine(s => snapshots.push(s), () => {})

    machine.handleEvent({ type: 'disconnected' })
    machine.handleEvent({ type: 'reconnected' })

    expect(snapshots.length).toBe(2)
    expect(snapshots[0].status).toBe('reconnecting')
    expect(snapshots[1].status).toBe('connected')
  })
})
