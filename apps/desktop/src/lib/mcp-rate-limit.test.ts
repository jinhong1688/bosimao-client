/**
 * mcp-rate-limit.test.ts（E2.3 v0.2，P0-2 限频退避）
 *
 * 验收 AC-C（MUST）：429 退避测试——Retry-After 尊重 + 3 次封顶 + 幂等安全
 * （POST 写工具重试判定）。阿里错误码 7 与 HTTP 429 双路径统一在 adapter 层测试覆盖。
 */

import { describe, expect, it, vi } from 'vitest'

import { parseRetryAfterHeader, withBackoff } from './mcp-rate-limit'

const fastSleep = () => Promise.resolve()

/** 生成持续 429 的调用函数（统计调用次数）。 */
function throttledCalls() {
  let calls = 0

  return {
    fn: vi.fn(async () => {
      calls += 1

      return { ok: false, status: 429 }
    }),
    calls: () => calls
  }
}

describe('withBackoff（E2.3 P0-2 限频退避）', () => {
  it('默认策略：429 触发退避重试，3 次封顶（总调用 = 1 + maxRetries = 4）', async () => {
    const { fn, calls } = throttledCalls()
    const sleeps: number[] = []

    const sleep = vi.fn(async (ms: number) => {
      sleeps.push(ms)
    })

    const result = await withBackoff(fn, { sleep })

    expect(fn).toHaveBeenCalledTimes(4)
    expect(calls()).toBe(4)
    // 返回最后一次结果（不抛错）
    expect(result.ok).toBe(false)
    expect(result.status).toBe(429)
    // 指数退避：10s → 20s → 40s
    expect(sleeps).toEqual([10_000, 20_000, 40_000])
  })

  it('Retry-After 尊重：结果携带 retryAfterMs → 按该时长等待（响应头优先，不指数退避）', async () => {
    let calls = 0

    const fn = vi.fn(async () => {
      calls += 1

      // 第一次 429 带 Retry-After 5s；第二次成功
      return calls === 1 ? { ok: false, status: 429, retryAfterMs: 5000 } : { ok: true, data: {} }
    })

    const sleep = vi.fn(fastSleep)

    const result = await withBackoff(fn, { sleep })

    expect(result.ok).toBe(true)
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(5000)
  })

  it('无 Retry-After → 缺省指数退避（baseDelay × 2^(attempt-1)）', async () => {
    const { fn } = throttledCalls()
    const sleep = vi.fn(fastSleep)

    await withBackoff(fn, { baseDelay: 1000, maxRetries: 2, sleep })

    // attempt1 → 1s；attempt2 → 2s（maxRetries=2 封顶）
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenNthCalledWith(1, 1000)
    expect(sleep).toHaveBeenNthCalledWith(2, 2000)
  })

  it('指数退避上限 maxDelay 生效', async () => {
    const { fn } = throttledCalls()
    const sleep = vi.fn(fastSleep)

    await withBackoff(fn, { baseDelay: 10_000, maxDelay: 15_000, maxRetries: 3, sleep })

    // 10s → 20s（钳到 15s）→ 40s（钳到 15s）
    expect(sleep).toHaveBeenNthCalledWith(1, 10_000)
    expect(sleep).toHaveBeenNthCalledWith(2, 15_000)
    expect(sleep).toHaveBeenNthCalledWith(3, 15_000)
  })

  it('非重试结果（业务 4xx）→ 不重试，一次返回', async () => {
    const fn = vi.fn(async () => ({ ok: false, status: 400 }))
    const sleep = vi.fn(fastSleep)

    const result = await withBackoff(fn, { sleep })

    expect(fn).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
    expect(result.status).toBe(400)
  })

  it('成功结果 → 不重试', async () => {
    const fn = vi.fn(async () => ({ ok: true, data: { ok: 1 } }))
    const sleep = vi.fn(fastSleep)

    await withBackoff(fn, { sleep })

    expect(fn).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
  })

  it('幂等安全（POST 写工具重试判定）：429 = 平台确认未执行 → 写工具也可安全重试', async () => {
    // 语义：429 响应 = 请求未被平台执行 → 重试安全（含 POST 写工具）
    let calls = 0

    const fn = vi.fn(async () => {
      calls += 1

      return calls < 3 ? { ok: false, status: 429 } : { ok: true, data: { applied: true } }
    })

    // 调用方策略（adapter 公共调用点同语义）：throttled 无条件重试
    const result = await withBackoff(fn, {
      maxRetries: 3,
      sleep: fastSleep,
      shouldRetry: r => r.status === 429
    })

    expect(result.ok).toBe(true)
    expect(fn).toHaveBeenCalledTimes(3)
  })

  it('幂等安全（POST 写工具重试判定）：网络错误（status=0）→ 默认策略不重试（需调用方显式判定）', async () => {
    // 默认 shouldRetry 仅认 429/retryAfterMs——网络错误（status=0）不在默认重试面；
    // adapter 公共调用点对网络错误的幂等判定（GET 重试 / POST 不重试）在 adapter 测试覆盖
    const fn = vi.fn(async () => ({ ok: false, status: 0 }))
    const sleep = vi.fn(fastSleep)

    const result = await withBackoff(fn, { sleep })

    expect(fn).toHaveBeenCalledTimes(1)
    expect(sleep).not.toHaveBeenCalled()
    expect(result.status).toBe(0)
  })

  it('onRetry 可观测（attempt/delayMs 回调）', async () => {
    const { fn } = throttledCalls()
    const onRetry = vi.fn()

    await withBackoff(fn, { maxRetries: 1, sleep: fastSleep, onRetry })

    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(onRetry).toHaveBeenCalledWith({ attempt: 1, delayMs: 10_000 })
  })
})

describe('parseRetryAfterHeader（Retry-After 响应头解析）', () => {
  it('秒数格式 → 毫秒', () => {
    expect(parseRetryAfterHeader('120')).toBe(120_000)
    expect(parseRetryAfterHeader(' 5 ')).toBe(5000)
  })

  it('HTTP-date 格式 → 相对毫秒（已过期按 0）', () => {
    const future = new Date(Date.now() + 30_000).toUTCString()
    const ms = parseRetryAfterHeader(future)

    expect(ms).not.toBeNull()
    expect(ms).toBeGreaterThan(0)
    expect(ms).toBeLessThanOrEqual(30_000)

    const past = new Date(Date.now() - 5000).toUTCString()
    expect(parseRetryAfterHeader(past)).toBe(0)
  })

  it('空值/非法 → null（走缺省指数退避）', () => {
    expect(parseRetryAfterHeader(null)).toBeNull()
    expect(parseRetryAfterHeader('')).toBeNull()
    expect(parseRetryAfterHeader('not-a-date')).toBeNull()
  })
})
