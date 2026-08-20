/**
 * mcp-tiktok-client.test.ts（E2.2 v0.2 新增）
 *
 * TikTok Shop 官方 Open API 薄客户端（fetch 直连零新依赖——D5）：
 * - 区域端点 ROW/US 分设（质疑清单 T3：services.tiktokshop.com vs services.tiktokshops.us）
 * - 工具→REST 路径映射 + 分页默认 page_size=100（官方 T5）
 * - 网络异常 → status 0（adapter 分类为 network）
 */

import { describe, expect, it, vi } from 'vitest'

import { createTiktokClient, TIKTOK_ENDPOINTS, TIKTOK_ROUTES } from './mcp-tiktok-client'

/** 可编程 fetch：按 URL/方法返回状态/JSON。 */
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

describe('createTiktokClient（官方 Open API fetch 直连，区域端点分设）', () => {
  it('区域端点：global=ROW 授权/API 分设（services.tiktokshop.com vs services.tiktokshops.us）', () => {
    expect(TIKTOK_ENDPOINTS.global.authorize).toBe('https://services.tiktokshop.com/open/authorize')
    expect(TIKTOK_ENDPOINTS.global.api).toBe('https://open-api.tiktokglobalshop.com')
    expect(TIKTOK_ENDPOINTS.us.authorize).toBe('https://services.tiktokshops.us/open/authorize')
    expect(TIKTOK_ENDPOINTS.us.api).toBe('https://open-api.tiktokshops.us')
    // 区域端点互不相同（防写死单端点跑不通）
    expect(TIKTOK_ENDPOINTS.global.api).not.toBe(TIKTOK_ENDPOINTS.us.api)
  })

  it('list_orders：GET /api/v2/order/search + Bearer token + shop_cipher + 分页 100', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { data: { orders: [{ id: 'o1' }] } } })
    const client = createTiktokClient({ region: 'global', fetchImpl })

    const result = await client.callTool({ accessToken: 'at-1', shopCipher: 'cipher-1', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(true)
    expect(result.status).toBe(200)
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://open-api.tiktokglobalshop.com/api/v2/order/search?page_size=100',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          'x-tts-access-token': 'at-1',
          'x-tts-shop-cipher': 'cipher-1'
        })
      })
    )
  })

  it('US 区域：请求打到 services.tiktokshops.us API 端点', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: {} })
    const client = createTiktokClient({ region: 'us', fetchImpl })

    await client.callTool({ accessToken: 'at', shopCipher: 'c', tool: 'list_products', args: {} })

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://open-api.tiktokshops.us/api/v2/product/list?page_size=100',
      expect.anything()
    )
  })

  it('update_product：POST JSON body（写工具）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { data: { product: { id: 'p1' } } } })
    const client = createTiktokClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', shopCipher: 'c', tool: 'update_product', args: { product_id: 'p1', title: 'New' } })

    expect(result.ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://open-api.tiktokglobalshop.com/api/v2/product/edit',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('非白名单工具 → status 400（不发起请求）', async () => {
    const { fetchImpl } = makeFetch({ status: 200 })
    const client = createTiktokClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', shopCipher: 'c', tool: 'delete_order' as never, args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(400)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('网络异常 → status 0（adapter 分类为 network）', async () => {
    const { fetchImpl } = makeFetch({ reject: true })
    const client = createTiktokClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', shopCipher: 'c', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(0)
  })

  it('工具→REST 路径映射齐全（P1 六工具）', () => {
    expect(TIKTOK_ROUTES.list_orders.path).toBe('/api/v2/order/search')
    expect(TIKTOK_ROUTES.get_order.path).toBe('/api/v2/order/detail')
    expect(TIKTOK_ROUTES.list_products.path).toBe('/api/v2/product/list')
    expect(TIKTOK_ROUTES.update_product.path).toBe('/api/v2/product/edit')
    expect(TIKTOK_ROUTES.list_logistics.path).toBe('/api/v2/logistics/get_shipping_info')
    expect(TIKTOK_ROUTES.update_logistics.path).toBe('/api/v2/logistics/ship')
  })
})
