/**
 * mcp-rate-limit.ts（E2.3 新增，P0-2 限频退避）
 *
 * `withBackoff(fn, { maxRetries, baseDelay })`：对限频（429 / 平台限频业务码）调用
 * 自动退避重试。
 *
 * 契约（T02-E2.3 任务卡 §3.2）：
 * - **尊重 Retry-After**：结果携带 `retryAfterMs`（响应头解析，优先）→ 按该时长等待；
 *   缺省走指数退避（baseDelay → ×2 → ×2，上限 maxDelay）。
 * - **maxRetries 封顶**：默认 3 次重试（总调用 = 1 + maxRetries = 4），超出返回最后结果。
 * - **幂等安全**：重试判定由调用方 shouldRetry 决定（adapter 公共调用点策略：
 *   限频 = 平台确认未执行 → 写工具（POST）也可安全重试；网络错误 = 是否执行不确定 →
 *   仅幂等 GET 重试）。
 *
 * 本模块为纯 TS（睡眠注入），vitest 可直测全路径。
 */

/** 限频结果面（携带可选的 Retry-After 毫秒；响应头解析后回填）。 */
export interface RateLimitResult {
  ok: boolean
  status?: number
  /** Retry-After 毫秒（响应头优先；缺省指数退避） */
  retryAfterMs?: number
}

export interface WithBackoffOptions<T> {
  /** 最大重试次数（默认 3；总调用 = 1 + maxRetries） */
  maxRetries?: number
  /** 指数退避基数毫秒（默认 10s=10000，任务卡裁决值） */
  baseDelay?: number
  /** 退避上限毫秒（默认 60s=60000） */
  maxDelay?: number
  /** 是否重试判定（默认：status===429 或携带 retryAfterMs） */
  shouldRetry?: (result: T) => boolean
  /** 读取 Retry-After 毫秒（响应头优先；默认读 result.retryAfterMs） */
  retryAfterOf?: (result: T) => number | null
  /** 睡眠注入（测试可控；生产 = setTimeout） */
  sleep?: (ms: number) => Promise<void>
  /** 重试回调（可观测：attempt/delayMs） */
  onRetry?: (info: { attempt: number; delayMs: number }) => void
}

const defaultShouldRetry = <T>(result: T): boolean => {
  const r = result as RateLimitResult

  return r.status === 429 || r.retryAfterMs !== undefined
}

const defaultRetryAfterOf = <T>(result: T): number | null => {
  const r = result as RateLimitResult

  return r.retryAfterMs ?? null
}

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * 限频退避执行器：执行 fn → 若应重试则等待后重试（最多 maxRetries 次）。
 *
 * @param fn 平台调用函数（单次执行）
 * @param options 退避参数（maxRetries/baseDelay/maxDelay/shouldRetry/retryAfterOf/sleep/onRetry）
 * @returns 最终结果（重试次数用尽后返回最后一次结果，不再抛错）
 */
export async function withBackoff<T>(fn: () => Promise<T>, options: WithBackoffOptions<T> = {}): Promise<T> {
  const maxRetries = options.maxRetries ?? 3
  const baseDelay = options.baseDelay ?? 10_000
  const maxDelay = options.maxDelay ?? 60_000
  const shouldRetry = options.shouldRetry ?? defaultShouldRetry
  const retryAfterOf = options.retryAfterOf ?? defaultRetryAfterOf
  const sleep = options.sleep ?? defaultSleep

  let attempt = 0

  for (;;) {
    const result = await fn()
    attempt += 1

    if (attempt > maxRetries || !shouldRetry(result)) {
      return result
    }

    // 响应头优先（Retry-After）；缺省指数退避（baseDelay × 2^(attempt-1)，上限 maxDelay）
    const retryAfterMs = retryAfterOf(result)
    const delayMs = retryAfterMs !== null && retryAfterMs > 0 ? retryAfterMs : Math.min(baseDelay * 2 ** (attempt - 1), maxDelay)

    options.onRetry?.({ attempt, delayMs })
    await sleep(delayMs)
  }
}

/** 解析 HTTP Retry-After 响应头 → 毫秒（秒数或 HTTP-date；解析失败返回 null）。 */
export function parseRetryAfterHeader(value: string | null): number | null {
  if (!value) {
    return null
  }

  const seconds = Number(value.trim())

  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000
  }

  const date = Date.parse(value.trim())

  if (Number.isFinite(date)) {
    return Math.max(0, date - Date.now())
  }

  return null
}
