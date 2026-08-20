/**
 * mcp-alibaba-client.test.ts（E2.2 v0.4 新增）
 *
 * 阿里国际站 TOP 签名客户端（fetch 直连零新依赖——D5）：
 * - D3 核准：网关 = 官方海外环境 api.taobao.com/router/rest（gw.open.alibaba.com 不采信）
 * - sign_method=hmac-sha256（官方三选一，无 HMAC-SHA1）
 * - TOP 签名：参数 ASCII 排序 → key+value 拼接 → HMAC-SHA256 → hex 大写
 * - 工具→TOP 方法名映射（商品/订单/询盘；订单/询盘方法名集成终验核准 BLOCKED 标注）
 */

import { describe, expect, it, vi } from 'vitest'

import { ALIBABA_GATEWAY, ALIBABA_METHODS, createAlibabaClient, topSignHmacSha256 } from './mcp-alibaba-client'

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

describe('createAlibabaClient（TOP 签名请求层；D3 核准 hmac-sha256）', () => {
  it('网关：官方海外环境 api.taobao.com/router/rest（gw.open.alibaba.com 仅第三方，不采信）', () => {
    expect(ALIBABA_GATEWAY).toBe('https://api.taobao.com/router/rest')
  })

  it('list_products：POST 官方网关 + 公共参数 + session + sign_method=hmac-sha256', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { alibaba_product_list_response: { products: [] } } })
    const client = createAlibabaClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'al-at-1', appKey: 'app-key', appSecret: 'app-secret', tool: 'list_products', args: {} })

    expect(result.ok).toBe(true)
    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.taobao.com/router/rest')
    expect(init.method).toBe('POST')
    const body = new URLSearchParams(init.body as string)
    expect(body.get('method')).toBe('alibaba.product.list')
    expect(body.get('app_key')).toBe('app-key')
    expect(body.get('session')).toBe('al-at-1')
    expect(body.get('v')).toBe('2.0')
    expect(body.get('sign_method')).toBe('hmac-sha256')
    expect(body.get('sign')?.length).toBe(64) // hex 大写 64 字符
  })

  it('TOP 签名确定性：相同参数 → 相同签名；参数顺序无关', async () => {
    const params1 = { method: 'alibaba.product.get', app_key: 'k', timestamp: '2026-08-07 10:00:00', v: '2.0', sign_method: 'hmac-sha256', product_id: '123' }
    const params2 = { sign_method: 'hmac-sha256', product_id: '123', v: '2.0', timestamp: '2026-08-07 10:00:00', app_key: 'k', method: 'alibaba.product.get' }

    const s1 = await topSignHmacSha256(params1, 'secret')
    const s2 = await topSignHmacSha256(params2, 'secret')

    expect(s1).toBe(s2)
    expect(s1).toMatch(/^[0-9A-F]{64}$/)
  })

  it('业务参数参与签名（product_id 并入请求体）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: {} })
    const client = createAlibabaClient({ fetchImpl })

    await client.callTool({ accessToken: 'at', appKey: 'k', appSecret: 's', tool: 'get_product', args: { product_id: 'p-1' } })

    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    const body = new URLSearchParams(init.body as string)
    expect(body.get('product_id')).toBe('p-1')
  })

  it('非白名单工具 → status 400（不发起请求）', async () => {
    const { fetchImpl } = makeFetch({ status: 200 })
    const client = createAlibabaClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', appKey: 'k', appSecret: 's', tool: 'delete_product' as never, args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(400)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('网络异常 → status 0（adapter 分类为 network）', async () => {
    const { fetchImpl } = makeFetch({ reject: true })
    const client = createAlibabaClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', appKey: 'k', appSecret: 's', tool: 'list_products', args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(0)
  })

  it('工具→TOP 方法名映射齐全（P1 六工具）', () => {
    expect(ALIBABA_METHODS.list_products.apiMethod).toBe('alibaba.product.list')
    expect(ALIBABA_METHODS.get_product.apiMethod).toBe('alibaba.product.get')
    expect(ALIBABA_METHODS.list_orders.apiMethod).toBe('alibaba.trade.order.list')
    expect(ALIBABA_METHODS.get_order.apiMethod).toBe('alibaba.trade.order.get')
    expect(ALIBABA_METHODS.list_inquiries.apiMethod).toBe('alibaba.inquiry.list')
    expect(ALIBABA_METHODS.reply_inquiry.apiMethod).toBe('alibaba.inquiry.reply')
  })
})
