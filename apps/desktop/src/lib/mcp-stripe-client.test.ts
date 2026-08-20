/**
 * mcp-stripe-client.test.ts（E2.2 v0.5 新增）
 *
 * Stripe API 薄客户端（RAK 直连零新依赖——D5）：
 * - 凭据红线：RAK rk_ 禁裸 secret key（官方 2024-09-30 强制，S2）
 * - 探活闭环：GET /v1/balance（官方端点，S4）
 * - 工具→官方 Payments API 路径映射（S3）
 */

import { describe, expect, it, vi } from 'vitest'

import { createStripeClient, STRIPE_ROUTES } from './mcp-stripe-client'

/** 可编程 fetch。 */
function makeFetch(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
  const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
    if (opts.reject) {
      throw new Error('network down')
    }

    return new Response(opts.body === undefined ? '{}' : JSON.stringify(opts.body), {
      status: opts.status ?? 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }) as typeof fetch

  return { fetchImpl }
}

describe('createStripeClient（RAK 直连；探活闭环）', () => {
  it('get_balance：GET /v1/balance 探活（官方端点）+ Bearer RAK', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { available: [{ amount: 1000, currency: 'usd' }] } })
    const client = createStripeClient({ fetchImpl })

    const result = await client.callTool({ apiKey: 'rk_test_123', tool: 'get_balance', args: {} })

    expect(result.ok).toBe(true)
    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.stripe.com/v1/balance')
    expect(init.method).toBe('GET')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer rk_test_123')
  })

  it('list_charges：GET /v1/charges（官方 Payments API）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { data: [{ id: 'ch_1' }] } })
    const client = createStripeClient({ fetchImpl })

    const result = await client.callTool({ apiKey: 'rk_test', tool: 'list_charges', args: {} })

    expect(result.ok).toBe(true)
    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    expect(String(mockFetch.mock.calls[0][0])).toBe('https://api.stripe.com/v1/charges')
  })

  it('get_charge：路径参数注入（id 编码防注入）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: {} })
    const client = createStripeClient({ fetchImpl })

    await client.callTool({ apiKey: 'rk_test', tool: 'get_charge', args: { id: 'ch_1' } })

    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    expect(String(mockFetch.mock.calls[0][0])).toBe('https://api.stripe.com/v1/charges/ch_1')
  })

  it('非白名单工具 → status 400（不发起请求）', async () => {
    const { fetchImpl } = makeFetch({ status: 200 })
    const client = createStripeClient({ fetchImpl })

    const result = await client.callTool({ apiKey: 'rk', tool: 'create_payment' as never, args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(400)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('网络异常 → status 0（adapter 分类为 network）', async () => {
    const { fetchImpl } = makeFetch({ reject: true })
    const client = createStripeClient({ fetchImpl })

    const result = await client.callTool({ apiKey: 'rk', tool: 'get_balance', args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(0)
  })

  it('工具→官方路径映射（P1 五工具）', () => {
    expect(STRIPE_ROUTES.get_balance.path).toBe('/v1/balance')
    expect(STRIPE_ROUTES.list_charges.path).toBe('/v1/charges')
    expect(STRIPE_ROUTES.get_charge.path).toBe('/v1/charges/{id}')
    expect(STRIPE_ROUTES.list_refunds.path).toBe('/v1/refunds')
    expect(STRIPE_ROUTES.list_disputes.path).toBe('/v1/disputes')
  })
})
