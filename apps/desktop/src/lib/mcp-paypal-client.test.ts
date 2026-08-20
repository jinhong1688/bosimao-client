/**
 * mcp-paypal-client.test.ts（E2.2 v0.6 新增）
 *
 * PayPal API 薄客户端（形态 B：client_credentials 免用户授权）：
 * - expires_in=31668≈8.8h 官方响应语义 → 不硬编码，按响应动态续期（P3）
 * - Orders v2 / Payments v2 官方端点（P4）
 * - sandbox/production 环境分离（P3）
 */

import { describe, expect, it, vi } from 'vitest'

import { createPaypalClient, PAYPAL_ENDPOINTS, PAYPAL_ROUTES } from './mcp-paypal-client'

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

describe('createPaypalClient（client_credentials；Orders v2/Payments v2）', () => {
  it('环境端点：sandbox/production 分离（api-m.sandbox.paypal.com vs api-m.paypal.com）', () => {
    expect(PAYPAL_ENDPOINTS.sandbox.api).toBe('https://api-m.sandbox.paypal.com')
    expect(PAYPAL_ENDPOINTS.production.api).toBe('https://api-m.paypal.com')
    expect(PAYPAL_ENDPOINTS.sandbox.token).toBe('https://api-m.sandbox.paypal.com/v1/oauth2/token')
    expect(PAYPAL_ENDPOINTS.production.token).toBe('https://api-m.paypal.com/v1/oauth2/token')
  })

  it('getToken：client_credentials 取 token（Basic Auth + expires_in=31668≈8.8h 动态续期）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { access_token: 'pp-at-1', token_type: 'Bearer', expires_in: 31668 } })
    const client = createPaypalClient({ environment: 'production', fetchImpl })

    const { accessToken, expiresAt } = await client.getToken({ clientId: 'pp-client', clientSecret: 'pp-secret' })

    expect(accessToken).toBe('pp-at-1')
    // expires_in=31668≈8.8h 官方响应实例（P3）——不硬编码，按响应值
    expect(expiresAt - Date.now()).toBeGreaterThan(8 * 3600 * 1000)
    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api-m.paypal.com/v1/oauth2/token')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toContain('Basic ')
  })

  it('list_orders：GET Orders v2 官方端点 + Bearer token', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { orders: [] } })
    const client = createPaypalClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'pp-at-1', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(true)
    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api-m.paypal.com/v2/checkout/orders')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer pp-at-1')
  })

  it('capture_order：POST Orders v2 capture（路径参数注入）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { status: 'COMPLETED' } })
    const client = createPaypalClient({ fetchImpl })

    await client.callTool({ accessToken: 'at', tool: 'capture_order', args: { orderId: 'O-1' } })

    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api-m.paypal.com/v2/checkout/orders/O-1/capture')
    expect(init.method).toBe('POST')
  })

  it('refund_payment：POST Payments v2 refund（官方端点）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { status: 'COMPLETED' } })
    const client = createPaypalClient({ fetchImpl })

    await client.callTool({ accessToken: 'at', tool: 'refund_payment', args: { captureId: 'C-1' } })

    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    expect(String(mockFetch.mock.calls[0][0])).toBe('https://api-m.paypal.com/v2/payments/captures/C-1/refund')
  })

  it('非白名单工具 → status 400（不发起请求）', async () => {
    const { fetchImpl } = makeFetch({ status: 200 })
    const client = createPaypalClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', tool: 'delete_order' as never, args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(400)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('网络异常 → status 0（adapter 分类为 network）', async () => {
    const { fetchImpl } = makeFetch({ reject: true })
    const client = createPaypalClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(0)
  })

  it('工具→官方路径映射（P1 五工具）', () => {
    expect(PAYPAL_ROUTES.list_orders.path).toBe('/v2/checkout/orders')
    expect(PAYPAL_ROUTES.get_order.path).toBe('/v2/checkout/orders/{orderId}')
    expect(PAYPAL_ROUTES.capture_order.path).toBe('/v2/checkout/orders/{orderId}/capture')
    expect(PAYPAL_ROUTES.refund_payment.path).toBe('/v2/payments/captures/{captureId}/refund')
    expect(PAYPAL_ROUTES.list_disputes.path).toBe('/v1/customer/disputes')
  })
})
