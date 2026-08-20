/**
 * mcp-ebay-client.test.ts（E2.2 v0.3 新增）
 *
 * eBay 官方 Sell/Buy API 薄客户端（fetch 直连零新依赖——D5）：
 * - 禁社区 MCP（CVE-2026-27203）——全部官方 API 直连
 * - sandbox/production 环境分设（质疑清单 E3）
 * - 工具→官方 Sell Fulfillment/Inventory 路径映射（质疑清单 E5）
 */

import { describe, expect, it, vi } from 'vitest'

import { createEbayClient, EBAY_ENDPOINTS, EBAY_ROUTES } from './mcp-ebay-client'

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

describe('createEbayClient（官方 Sell API fetch 直连；禁社区 MCP）', () => {
  it('环境端点：sandbox/production 分设（api.sandbox.ebay.com vs api.ebay.com）', () => {
    expect(EBAY_ENDPOINTS.sandbox.api).toBe('https://api.sandbox.ebay.com')
    expect(EBAY_ENDPOINTS.production.api).toBe('https://api.ebay.com')
    expect(EBAY_ENDPOINTS.sandbox.api).not.toBe(EBAY_ENDPOINTS.production.api)
  })

  it('list_orders：GET 官方 Sell Fulfillment 订单端点 + Bearer token', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { orders: [{ orderId: 'o1' }] } })
    const client = createEbayClient({ environment: 'production', fetchImpl })

    const result = await client.callTool({ accessToken: 'ebay-at-1', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.ebay.com/sell/fulfillment/v1/order',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer ebay-at-1' })
      })
    )
  })

  it('get_order：路径参数注入（orderId 编码防注入）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: {} })
    const client = createEbayClient({ fetchImpl })

    await client.callTool({ accessToken: 'at', tool: 'get_order', args: { orderId: '11-222-33' } })

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.ebay.com/sell/fulfillment/v1/order/11-222-33',
      expect.anything()
    )
  })

  it('list_items：GET 官方 Sell Inventory 端点', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: {} })
    const client = createEbayClient({ fetchImpl })

    await client.callTool({ accessToken: 'at', tool: 'list_items', args: {} })

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.ebay.com/sell/inventory/v1/inventory_item',
      expect.anything()
    )
  })

  it('update_item：PUT 写工具（JSON body）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: {} })
    const client = createEbayClient({ fetchImpl })

    await client.callTool({ accessToken: 'at', tool: 'update_item', args: { sku: 'SKU-1', product: {} } })

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.ebay.com/sell/inventory/v1/inventory_item/SKU-1',
      expect.objectContaining({ method: 'PUT' })
    )
  })

  it('sandbox 环境：请求打到 sandbox 端点', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: {} })
    const client = createEbayClient({ environment: 'sandbox', fetchImpl })

    await client.callTool({ accessToken: 'at', tool: 'list_orders', args: {} })

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.sandbox.ebay.com/sell/fulfillment/v1/order',
      expect.anything()
    )
  })

  it('非白名单工具 → status 400（不发起请求）', async () => {
    const { fetchImpl } = makeFetch({ status: 200 })
    const client = createEbayClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', tool: 'delete_order' as never, args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(400)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('网络异常 → status 0（adapter 分类为 network）', async () => {
    const { fetchImpl } = makeFetch({ reject: true })
    const client = createEbayClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(0)
  })

  it('工具→官方路径映射齐全（P1 六工具）', () => {
    expect(EBAY_ROUTES.list_orders.path).toBe('/sell/fulfillment/v1/order')
    expect(EBAY_ROUTES.get_order.path).toBe('/sell/fulfillment/v1/order/{orderId}')
    expect(EBAY_ROUTES.list_items.path).toBe('/sell/inventory/v1/inventory_item')
    expect(EBAY_ROUTES.get_item.path).toBe('/sell/inventory/v1/inventory_item/{sku}')
    expect(EBAY_ROUTES.update_item.path).toBe('/sell/inventory/v1/inventory_item/{sku}')
    expect(EBAY_ROUTES.list_fulfillments.path).toBe('/sell/fulfillment/v1/order/{orderId}/shipping_fulfillments')
  })
})
