import { describe, expect, it, vi } from 'vitest'

import type { ConnectorTokenSet } from './mcp-dashboard-oauth'
import {
  type AmazonSigner,
  createAlibabaAdapter,
  createAmazonAdapter,
  createEbayAdapter,
  createGoogleAdsAdapter,
  createPaypalAdapter,
  createShopifyAdapter,
  createStripeAdapter,
  createTiktokShopAdapter,
  type ShopifyGraphqlExecutor
} from './mcp-platform-adapter'

/** mock 签名器：记录请求，返回可编程头部。 */
function makeSigner(headers: Record<string, string> = { 'authorization': 'AWS4-HMAC-SHA256 mock' }) {
  const signCalls: Array<{ method: string; url: string; headers: Record<string, string> }> = []

  const signRequest = vi.fn(async (input: { method: string; url: string; headers: Record<string, string> }) => {
    signCalls.push(input)

    return headers
  }) as AmazonSigner['signRequest']

  return { signRequest, signCalls }
}

/** 可编程 fetch：按 URL 关键字返回状态/JSON。 */
function makeFetch(opts: { status?: number; body?: unknown; reject?: boolean }) {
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

const token: ConnectorTokenSet = {
  accessToken: 'Atza|access',
  refreshToken: 'Atzr|refresh',
  expiresAt: Date.now() + 3600_000,
  shopName: '我的亚马逊店铺',
  storeId: 'shop-1'
}

describe('createAmazonAdapter（SP-API 官方直连，P0 工具）', () => {
  it('list_orders 成功：signer 签名 + x-amz-access-token + 数据透传', async () => {
    const { signRequest, signCalls } = makeSigner()
    const { fetchImpl } = makeFetch({ status: 200, body: { orders: [{ AmazonOrderId: '111' }] } })

    const adapter = createAmazonAdapter({
      signer: { signRequest },
      tokenReader: async () => token,
      region: 'na',
      fetchImpl
    })

    const result = await adapter.callTool({ storeId: 'shop-1', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(true)
    expect((result.data as { orders: unknown[] }).orders).toHaveLength(1)
    // signer 收到请求（含 x-amz-access-token 与 host）
    expect(signCalls[0].method).toBe('GET')
    expect(signCalls[0].url).toContain('/orders/v0/orders')
    expect(signCalls[0].headers['x-amz-access-token']).toBe('Atza|access')
    // fetch 打到北美端点
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://sellingpartnerapi-na.amazon.com/orders/v0/orders',
      expect.objectContaining({ method: 'GET' })
    )
  })

  it('无 token（tokenReader 返回 null）→ unauthorized，不发起请求', async () => {
    const { signRequest } = makeSigner()
    const { fetchImpl } = makeFetch({ status: 200 })
    const onUnauthorized = vi.fn()

    const adapter = createAmazonAdapter({
      signer: { signRequest },
      tokenReader: async () => null,
      fetchImpl,
      onUnauthorized
    })

    const result = await adapter.callTool({ storeId: 'shop-1', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(fetchImpl).not.toHaveBeenCalled()
    // E2.3（P0-1）：缺 token = 授权缺失 → 同样驱动状态机 unauthorized（与 401/403 同语义）
    expect(onUnauthorized).toHaveBeenCalledWith('shop-1', 'list_orders')
  })

  it('401 → unauthorized + onUnauthorized 回调（驱动状态机「需要重新授权」）', async () => {
    const { signRequest } = makeSigner()
    const { fetchImpl } = makeFetch({ status: 401 })
    const onUnauthorized = vi.fn()

    const adapter = createAmazonAdapter({
      signer: { signRequest },
      tokenReader: async () => token,
      fetchImpl,
      onUnauthorized
    })

    const result = await adapter.callTool({ storeId: 'shop-1', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledWith('shop-1', 'list_orders')
  })

  it('429 → throttled + onThrottled 回调（SP-API 限流退避信号）', async () => {
    const { signRequest } = makeSigner()
    const { fetchImpl } = makeFetch({ status: 429 })
    const onThrottled = vi.fn()

    const adapter = createAmazonAdapter({
      signer: { signRequest },
      tokenReader: async () => token,
      fetchImpl,
      onThrottled,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'shop-1', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'throttled' })
    expect(onThrottled).toHaveBeenCalledWith('shop-1', 'list_orders')
  })

  it('4xx 非限流（400）→ platform_rejected（平台侧拒绝/参数错误）', async () => {
    const { signRequest } = makeSigner()
    const { fetchImpl } = makeFetch({ status: 400 })

    const adapter = createAmazonAdapter({
      signer: { signRequest },
      tokenReader: async () => token,
      fetchImpl
    })

    const result = await adapter.callTool({ storeId: 'shop-1', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
  })

  it('网络异常 → network（驱动 disconnected）', async () => {
    const { signRequest } = makeSigner()
    const { fetchImpl } = makeFetch({ reject: true })

    const adapter = createAmazonAdapter({
      signer: { signRequest },
      tokenReader: async () => token,
      fetchImpl,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'shop-1', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'network' })
  })

  it('白名单外工具 → platform_rejected（不发起请求）', async () => {
    const { signRequest } = makeSigner()
    const { fetchImpl } = makeFetch({ status: 200 })

    const adapter = createAmazonAdapter({
      signer: { signRequest },
      tokenReader: async () => token,
      fetchImpl
    })

    const result = await adapter.callTool({ storeId: 'shop-1', tool: 'delete_order', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('get_order 路径参数注入（orderId）', async () => {
    const { signRequest, signCalls } = makeSigner()
    const { fetchImpl } = makeFetch({ status: 200, body: { order: { AmazonOrderId: '111' } } })

    const adapter = createAmazonAdapter({
      signer: { signRequest },
      tokenReader: async () => token,
      fetchImpl
    })

    const result = await adapter.callTool({ storeId: 'shop-1', tool: 'get_order', args: { orderId: '111-222' } })

    expect(result.ok).toBe(true)
    expect(signCalls[0].url).toContain('/orders/v0/orders/111-222')
  })
})

describe('createShopifyAdapter（Admin GraphQL 直连，P0 工具；错误映射复用 Amazon 语义）', () => {
  const shopToken: ConnectorTokenSet = {
    accessToken: 'shpat_123456',
    refreshToken: 'shpat_123456',
    expiresAt: 0,
    shopName: 'my-store.myshopify.com',
    storeId: 'shop-a'
  }

  function makeExecutor(opts: { response?: { data?: unknown; errors?: unknown }; reject?: boolean } = {}) {
    const calls: Array<{ query: string; variables?: Record<string, unknown> }> = []

    const request = vi.fn(async (query: string, variables?: Record<string, unknown>) => {
      calls.push({ query, variables })

      if (opts.reject) {
        throw new Error('network down')
      }

      return opts.response ?? { data: {} }
    }) as ShopifyGraphqlExecutor['request']

    return { request, calls }
  }

  it('list_products 成功：executor 收到 GraphQL 查询，数据透传', async () => {
    const { request, calls } = makeExecutor({ response: { data: { products: { edges: [{ node: { id: 'gid://1', title: 'T' } }] } } } })

    const adapter = createShopifyAdapter({
      executor: { request },
      tokenReader: async () => shopToken
    })

    const result = await adapter.callTool({ storeId: 'shop-a', tool: 'list_products', args: {} })

    expect(result.ok).toBe(true)
    expect((result.data as { products: { edges: unknown[] } }).products.edges).toHaveLength(1)
    expect(calls[0].query).toContain('products(first: 10)')
    expect(calls[0].variables).toBeUndefined()
  })

  it('update_product 写工具传变量（id/title）', async () => {
    const { request, calls } = makeExecutor({ response: { data: { productUpdate: { product: { id: 'gid://1', title: 'New' } } } } })

    const adapter = createShopifyAdapter({
      executor: { request },
      tokenReader: async () => shopToken
    })

    const result = await adapter.callTool({ storeId: 'shop-a', tool: 'update_product', args: { id: 'gid://1', title: 'New' } })

    expect(result.ok).toBe(true)
    expect(calls[0].query).toContain('productUpdate')
    expect(calls[0].variables).toEqual({ id: 'gid://1', title: 'New' })
  })

  it('无 token（tokenReader 返回 null）→ unauthorized，不调用 executor', async () => {
    const { request } = makeExecutor()

    const adapter = createShopifyAdapter({
      executor: { request },
      tokenReader: async () => null
    })

    const result = await adapter.callTool({ storeId: 'shop-a', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(request).not.toHaveBeenCalled()
  })

  it('401（networkStatusCode）→ unauthorized + onUnauthorized（授权撤销 → 重新授权）', async () => {
    const { request } = makeExecutor({ response: { errors: { networkStatusCode: 401, message: 'Unauthorized' } } })
    const onUnauthorized = vi.fn()

    const adapter = createShopifyAdapter({
      executor: { request },
      tokenReader: async () => shopToken,
      onUnauthorized
    })

    const result = await adapter.callTool({ storeId: 'shop-a', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledWith('shop-a', 'list_orders')
  })

  it('429（networkStatusCode）→ throttled + onThrottled', async () => {
    const { request } = makeExecutor({ response: { errors: { networkStatusCode: 429, message: 'Throttled' } } })
    const onThrottled = vi.fn()

    const adapter = createShopifyAdapter({
      executor: { request },
      tokenReader: async () => shopToken,
      onThrottled,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'shop-a', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'throttled' })
    expect(onThrottled).toHaveBeenCalledWith('shop-a', 'list_orders')
  })

  it('GraphQL 业务错误（graphQLErrors 无 HTTP 码）→ platform_rejected', async () => {
    const { request } = makeExecutor({
      response: { errors: { graphQLErrors: [{ message: 'productUpdate permission denied' }] } }
    })

    const adapter = createShopifyAdapter({
      executor: { request },
      tokenReader: async () => shopToken
    })

    const result = await adapter.callTool({ storeId: 'shop-a', tool: 'update_product', args: { id: 'gid://1', title: 'X' } })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
  })

  it('网络异常 → network', async () => {
    const { request } = makeExecutor({ reject: true })

    const adapter = createShopifyAdapter({
      executor: { request },
      tokenReader: async () => shopToken,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'shop-a', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'network' })
  })

  it('白名单外工具 → platform_rejected（不调用 executor）', async () => {
    const { request } = makeExecutor()

    const adapter = createShopifyAdapter({
      executor: { request },
      tokenReader: async () => shopToken
    })

    const result = await adapter.callTool({ storeId: 'shop-a', tool: 'delete_product', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
    expect(request).not.toHaveBeenCalled()
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.2 TikTok Shop adapter（官方 Open API 直连；错误四要素映射）
// ---------------------------------------------------------------------------

describe('createTiktokShopAdapter（官方 Open API 直连；错误四要素复用 Amazon 语义）', () => {
  const tiktokToken: ConnectorTokenSet = {
    accessToken: 'tt-at-1',
    refreshToken: 'tt-rt-1',
    expiresAt: Date.now() + 3600_000,
    shopName: '我的 TikTok Shop 店铺',
    storeId: 'tt-shop',
    marketplaceId: 'shop-cipher-1'
  }

  function makeExecutor(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const calls: Array<{ tool: string; shopCipher: string }> = []

    const callTool = vi.fn(async (params: { tool: string; shopCipher: string }) => {
      calls.push({ tool: params.tool, shopCipher: params.shopCipher })

      if (opts.reject) {
        throw new Error('network down')
      }

      return { ok: opts.status ? opts.status < 400 : true, data: opts.body, status: opts.status ?? 200 }
    })

    return { callTool, calls }
  }

  it('list_orders 成功：executor 收到 token + shop_cipher（店铺维度），数据透传', async () => {
    const { callTool, calls } = makeExecutor({ status: 200, body: { data: { orders: [{ id: 'o1' }] } } })

    const adapter = createTiktokShopAdapter({
      executor: { callTool },
      tokenReader: async () => tiktokToken
    })

    const result = await adapter.callTool({ storeId: 'tt-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(true)
    expect((result.data as { data: { orders: unknown[] } }).data.orders).toHaveLength(1)
    expect(calls[0].tool).toBe('list_orders')
    expect(calls[0].shopCipher).toBe('shop-cipher-1')
  })

  it('无 token（tokenReader 返回 null）→ unauthorized，不调用 executor', async () => {
    const { callTool } = makeExecutor()

    const adapter = createTiktokShopAdapter({
      executor: { callTool },
      tokenReader: async () => null
    })

    const result = await adapter.callTool({ storeId: 'tt-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('401 → unauthorized + onUnauthorized（token 过期 → refresh/重新授权）', async () => {
    const { callTool } = makeExecutor({ status: 401 })
    const onUnauthorized = vi.fn()

    const adapter = createTiktokShopAdapter({
      executor: { callTool },
      tokenReader: async () => tiktokToken,
      onUnauthorized
    })

    const result = await adapter.callTool({ storeId: 'tt-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledWith('tt-shop', 'list_orders')
  })

  it('429 → throttled + onThrottled（官方 Rate Limit 退避信号）', async () => {
    const { callTool } = makeExecutor({ status: 429 })
    const onThrottled = vi.fn()

    const adapter = createTiktokShopAdapter({
      executor: { callTool },
      tokenReader: async () => tiktokToken,
      onThrottled,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'tt-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'throttled' })
    expect(onThrottled).toHaveBeenCalledWith('tt-shop', 'list_orders')
  })

  it('4xx 非限流（400）→ platform_rejected（平台侧拒绝/参数错误）', async () => {
    const { callTool } = makeExecutor({ status: 400 })

    const adapter = createTiktokShopAdapter({
      executor: { callTool },
      tokenReader: async () => tiktokToken
    })

    const result = await adapter.callTool({ storeId: 'tt-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
  })

  it('网络异常 → network（驱动 disconnected）', async () => {
    const { callTool } = makeExecutor({ reject: true })

    const adapter = createTiktokShopAdapter({
      executor: { callTool },
      tokenReader: async () => tiktokToken,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'tt-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'network' })
  })

  it('白名单外工具 → platform_rejected（不调用 executor）', async () => {
    const { callTool } = makeExecutor()

    const adapter = createTiktokShopAdapter({
      executor: { callTool },
      tokenReader: async () => tiktokToken
    })

    const result = await adapter.callTool({ storeId: 'tt-shop', tool: 'delete_order', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
    expect(callTool).not.toHaveBeenCalled()
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.3 eBay adapter（官方 Sell/Buy API 直连；错误四要素映射）
// ---------------------------------------------------------------------------

describe('createEbayAdapter（官方 Sell API 直连；错误四要素复用 Amazon 语义）', () => {
  const ebayToken: ConnectorTokenSet = {
    accessToken: 'ebay-at-1',
    refreshToken: 'ebay-rt-1',
    expiresAt: Date.now() + 7200_000,
    shopName: '我的 eBay 店铺',
    storeId: 'ebay-shop'
  }

  function makeExecutor(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const calls: Array<{ tool: string }> = []

    const callTool = vi.fn(async (params: { tool: string }) => {
      calls.push({ tool: params.tool })

      if (opts.reject) {
        throw new Error('network down')
      }

      return { ok: opts.status ? opts.status < 400 : true, data: opts.body, status: opts.status ?? 200 }
    })

    return { callTool, calls }
  }

  it('list_orders 成功：executor 收到 token，数据透传', async () => {
    const { callTool, calls } = makeExecutor({ status: 200, body: { orders: [{ orderId: 'o1' }] } })

    const adapter = createEbayAdapter({
      executor: { callTool },
      tokenReader: async () => ebayToken
    })

    const result = await adapter.callTool({ storeId: 'ebay-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(true)
    expect((result.data as { orders: unknown[] }).orders).toHaveLength(1)
    expect(calls[0].tool).toBe('list_orders')
  })

  it('无 token → unauthorized，不调用 executor', async () => {
    const { callTool } = makeExecutor()

    const adapter = createEbayAdapter({
      executor: { callTool },
      tokenReader: async () => null
    })

    const result = await adapter.callTool({ storeId: 'ebay-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('401 → unauthorized + onUnauthorized（access 2h 过期 → refresh 续期）', async () => {
    const { callTool } = makeExecutor({ status: 401 })
    const onUnauthorized = vi.fn()

    const adapter = createEbayAdapter({
      executor: { callTool },
      tokenReader: async () => ebayToken,
      onUnauthorized
    })

    const result = await adapter.callTool({ storeId: 'ebay-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledWith('ebay-shop', 'list_orders')
  })

  it('429 → throttled + onThrottled（eBay 各 API 独立限流退避）', async () => {
    const { callTool } = makeExecutor({ status: 429 })
    const onThrottled = vi.fn()

    const adapter = createEbayAdapter({
      executor: { callTool },
      tokenReader: async () => ebayToken,
      onThrottled,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'ebay-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'throttled' })
    expect(onThrottled).toHaveBeenCalledWith('ebay-shop', 'list_orders')
  })

  it('4xx 非限流（400）→ platform_rejected', async () => {
    const { callTool } = makeExecutor({ status: 400 })

    const adapter = createEbayAdapter({
      executor: { callTool },
      tokenReader: async () => ebayToken
    })

    const result = await adapter.callTool({ storeId: 'ebay-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
  })

  it('网络异常 → network', async () => {
    const { callTool } = makeExecutor({ reject: true })

    const adapter = createEbayAdapter({
      executor: { callTool },
      tokenReader: async () => ebayToken,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'ebay-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'network' })
  })

  it('白名单外工具 → platform_rejected（不调用 executor）', async () => {
    const { callTool } = makeExecutor()

    const adapter = createEbayAdapter({
      executor: { callTool },
      tokenReader: async () => ebayToken
    })

    const result = await adapter.callTool({ storeId: 'ebay-shop', tool: 'delete_order', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
    expect(callTool).not.toHaveBeenCalled()
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.4 阿里国际站 adapter（TOP 签名直连；错误四要素映射）
// ---------------------------------------------------------------------------

describe('createAlibabaAdapter（TOP 签名直连；错误四要素复用 Amazon 语义）', () => {
  const alibabaToken: ConnectorTokenSet = {
    accessToken: 'al-at-1',
    refreshToken: 'al-rt-1',
    expiresAt: Date.now() + 7200_000,
    shopName: '我的阿里国际站店铺',
    storeId: 'al-shop'
  }

  const credentials = { appKey: 'al-key', appSecret: 'al-secret' }

  function makeExecutor(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const calls: Array<{ tool: string }> = []

    const callTool = vi.fn(async (params: { tool: string }) => {
      calls.push({ tool: params.tool })

      if (opts.reject) {
        throw new Error('network down')
      }

      return { ok: opts.status ? opts.status < 400 : true, data: opts.body, status: opts.status ?? 200 }
    })

    return { callTool, calls }
  }

  it('list_products 成功：executor 收到 token + TOP 凭据，数据透传', async () => {
    const { callTool, calls } = makeExecutor({ status: 200, body: { alibaba_product_list_response: { products: [{ id: 'p1' }] } } })

    const adapter = createAlibabaAdapter({
      executor: { callTool },
      tokenReader: async () => alibabaToken,
      credentials
    })

    const result = await adapter.callTool({ storeId: 'al-shop', tool: 'list_products', args: {} })

    expect(result.ok).toBe(true)
    expect(calls[0].tool).toBe('list_products')
  })

  it('无 token → unauthorized，不调用 executor', async () => {
    const { callTool } = makeExecutor()

    const adapter = createAlibabaAdapter({
      executor: { callTool },
      tokenReader: async () => null,
      credentials
    })

    const result = await adapter.callTool({ storeId: 'al-shop', tool: 'list_products', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('401 → unauthorized + onUnauthorized（会话失效 → 重新授权）', async () => {
    const { callTool } = makeExecutor({ status: 401 })
    const onUnauthorized = vi.fn()

    const adapter = createAlibabaAdapter({
      executor: { callTool },
      tokenReader: async () => alibabaToken,
      credentials,
      onUnauthorized
    })

    const result = await adapter.callTool({ storeId: 'al-shop', tool: 'list_products', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledWith('al-shop', 'list_products')
  })

  it('429 → throttled + onThrottled（App Call Limited/QPS≤4 保守退避）', async () => {
    const { callTool } = makeExecutor({ status: 429 })
    const onThrottled = vi.fn()

    const adapter = createAlibabaAdapter({
      executor: { callTool },
      tokenReader: async () => alibabaToken,
      credentials,
      onThrottled,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'al-shop', tool: 'list_products', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'throttled' })
    expect(onThrottled).toHaveBeenCalledWith('al-shop', 'list_products')
  })

  it('4xx 非限流（400）→ platform_rejected（签名错/权限不足细分）', async () => {
    const { callTool } = makeExecutor({ status: 400 })

    const adapter = createAlibabaAdapter({
      executor: { callTool },
      tokenReader: async () => alibabaToken,
      credentials
    })

    const result = await adapter.callTool({ storeId: 'al-shop', tool: 'list_products', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
  })

  it('网络异常 → network', async () => {
    const { callTool } = makeExecutor({ reject: true })

    const adapter = createAlibabaAdapter({
      executor: { callTool },
      tokenReader: async () => alibabaToken,
      credentials,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'al-shop', tool: 'list_products', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'network' })
  })

  it('白名单外工具 → platform_rejected（不调用 executor）', async () => {
    const { callTool } = makeExecutor()

    const adapter = createAlibabaAdapter({
      executor: { callTool },
      tokenReader: async () => alibabaToken,
      credentials
    })

    const result = await adapter.callTool({ storeId: 'al-shop', tool: 'delete_product', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
    expect(callTool).not.toHaveBeenCalled()
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.5 Google Ads adapter（P1 只读；错误四要素映射）
// ---------------------------------------------------------------------------

describe('createGoogleAdsAdapter（P1 只读 Reporting；错误四要素复用 Amazon 语义）', () => {
  const gaToken: ConnectorTokenSet = {
    accessToken: 'ga-at-1',
    refreshToken: 'ga-rt-1',
    expiresAt: Date.now() + 3600_000,
    shopName: '我的 Google Ads 广告账户',
    storeId: 'ga-shop',
    marketplaceId: '123-456'
  }

  function makeExecutor(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const calls: Array<{ tool: string }> = []

    const callTool = vi.fn(async (params: { tool: string }) => {
      calls.push({ tool: params.tool })

      if (opts.reject) {
        throw new Error('network down')
      }

      return { ok: opts.status ? opts.status < 400 : true, data: opts.body, status: opts.status ?? 200 }
    })

    return { callTool, calls }
  }

  it('search_reports 成功：executor 收到 token + developer-token + customer_id', async () => {
    const { callTool, calls } = makeExecutor({ status: 200, body: { results: [] } })

    const adapter = createGoogleAdsAdapter({
      executor: { callTool },
      tokenReader: async () => gaToken,
      developerToken: 'dev-token',
      customerId: '123-456'
    })

    const result = await adapter.callTool({ storeId: 'ga-shop', tool: 'search_reports', args: {} })

    expect(result.ok).toBe(true)
    expect(calls[0].tool).toBe('search_reports')
  })

  it('无 token → unauthorized，不调用 executor', async () => {
    const { callTool } = makeExecutor()

    const adapter = createGoogleAdsAdapter({
      executor: { callTool },
      tokenReader: async () => null,
      developerToken: 'dt',
      customerId: '123'
    })

    const result = await adapter.callTool({ storeId: 'ga-shop', tool: 'search_reports', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('401 → unauthorized + onUnauthorized（refresh 自动续期语义）', async () => {
    const { callTool } = makeExecutor({ status: 401 })
    const onUnauthorized = vi.fn()

    const adapter = createGoogleAdsAdapter({
      executor: { callTool },
      tokenReader: async () => gaToken,
      developerToken: 'dt',
      customerId: '123',
      onUnauthorized
    })

    const result = await adapter.callTool({ storeId: 'ga-shop', tool: 'search_reports', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledWith('ga-shop', 'search_reports')
  })

  it('403 → platform_rejected（USER_PERMISSION_DENIED：customer_id 配置错最常见）', async () => {
    const { callTool } = makeExecutor({ status: 403 })

    const adapter = createGoogleAdsAdapter({
      executor: { callTool },
      tokenReader: async () => gaToken,
      developerToken: 'dt',
      customerId: '999'
    })

    const result = await adapter.callTool({ storeId: 'ga-shop', tool: 'search_reports', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
  })

  it('429 → throttled + onThrottled（配额制 15k ops/day 退避）', async () => {
    const { callTool } = makeExecutor({ status: 429 })
    const onThrottled = vi.fn()

    const adapter = createGoogleAdsAdapter({
      executor: { callTool },
      tokenReader: async () => gaToken,
      developerToken: 'dt',
      customerId: '123',
      onThrottled,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'ga-shop', tool: 'search_reports', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'throttled' })
    expect(onThrottled).toHaveBeenCalledWith('ga-shop', 'search_reports')
  })

  it('网络异常 → network', async () => {
    const { callTool } = makeExecutor({ reject: true })

    const adapter = createGoogleAdsAdapter({
      executor: { callTool },
      tokenReader: async () => gaToken,
      developerToken: 'dt',
      customerId: '123',
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'ga-shop', tool: 'search_reports', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'network' })
  })

  it('白名单外工具（写操作 P2）→ platform_rejected（不调用 executor）', async () => {
    const { callTool } = makeExecutor()

    const adapter = createGoogleAdsAdapter({
      executor: { callTool },
      tokenReader: async () => gaToken,
      developerToken: 'dt',
      customerId: '123'
    })

    const result = await adapter.callTool({ storeId: 'ga-shop', tool: 'update_campaign', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
    expect(callTool).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// E2.2 v0.5 Stripe adapter（RAK 直连；错误四要素映射）
// ---------------------------------------------------------------------------

describe('createStripeAdapter（RAK 直连；错误四要素复用 Amazon 语义）', () => {
  const stripeToken: ConnectorTokenSet = {
    accessToken: 'rk_test_123',
    refreshToken: '',
    expiresAt: 0,
    shopName: '我的 Stripe 收款账户',
    storeId: 'stripe-shop'
  }

  function makeExecutor(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const calls: Array<{ tool: string }> = []

    const callTool = vi.fn(async (params: { tool: string }) => {
      calls.push({ tool: params.tool })

      if (opts.reject) {
        throw new Error('network down')
      }

      return { ok: opts.status ? opts.status < 400 : true, data: opts.body, status: opts.status ?? 200 }
    })

    return { callTool, calls }
  }

  it('get_balance 成功：executor 收到 RAK（accessToken 位），数据透传', async () => {
    const { callTool, calls } = makeExecutor({ status: 200, body: { available: [] } })

    const adapter = createStripeAdapter({
      executor: { callTool },
      tokenReader: async () => stripeToken
    })

    const result = await adapter.callTool({ storeId: 'stripe-shop', tool: 'get_balance', args: {} })

    expect(result.ok).toBe(true)
    expect(calls[0].tool).toBe('get_balance')
  })

  it('无 token（未填 RAK）→ unauthorized', async () => {
    const { callTool } = makeExecutor()

    const adapter = createStripeAdapter({
      executor: { callTool },
      tokenReader: async () => null
    })

    const result = await adapter.callTool({ storeId: 'stripe-shop', tool: 'get_balance', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('401 → unauthorized + onUnauthorized（RAK 失效/删除 → 重新填 key）', async () => {
    const { callTool } = makeExecutor({ status: 401 })
    const onUnauthorized = vi.fn()

    const adapter = createStripeAdapter({
      executor: { callTool },
      tokenReader: async () => stripeToken,
      onUnauthorized
    })

    const result = await adapter.callTool({ storeId: 'stripe-shop', tool: 'get_balance', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledWith('stripe-shop', 'get_balance')
  })

  it('429 → throttled + onThrottled（Retry-After 退避）', async () => {
    const { callTool } = makeExecutor({ status: 429 })
    const onThrottled = vi.fn()

    const adapter = createStripeAdapter({
      executor: { callTool },
      tokenReader: async () => stripeToken,
      onThrottled,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'stripe-shop', tool: 'get_balance', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'throttled' })
    expect(onThrottled).toHaveBeenCalledWith('stripe-shop', 'get_balance')
  })

  it('4xx 非限流（402 card_error）→ platform_rejected', async () => {
    const { callTool } = makeExecutor({ status: 402 })

    const adapter = createStripeAdapter({
      executor: { callTool },
      tokenReader: async () => stripeToken
    })

    const result = await adapter.callTool({ storeId: 'stripe-shop', tool: 'get_balance', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
  })

  it('网络异常 → network', async () => {
    const { callTool } = makeExecutor({ reject: true })

    const adapter = createStripeAdapter({
      executor: { callTool },
      tokenReader: async () => stripeToken,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'stripe-shop', tool: 'get_balance', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'network' })
  })

  it('白名单外工具 → platform_rejected（不调用 executor）', async () => {
    const { callTool } = makeExecutor()

    const adapter = createStripeAdapter({
      executor: { callTool },
      tokenReader: async () => stripeToken
    })

    const result = await adapter.callTool({ storeId: 'stripe-shop', tool: 'create_payment', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
    expect(callTool).not.toHaveBeenCalled()
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.6 PayPal adapter（Orders v2/Payments v2 直连；错误四要素映射）
// ---------------------------------------------------------------------------

describe('createPaypalAdapter（Orders v2/Payments v2 直连；错误四要素复用 Amazon 语义）', () => {
  const paypalToken: ConnectorTokenSet = {
    accessToken: 'pp-at-1',
    refreshToken: '',
    expiresAt: Date.now() + 8 * 3600_000,
    shopName: '我的 PayPal 收款账户',
    storeId: 'pp-shop'
  }

  function makeExecutor(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const calls: Array<{ tool: string }> = []

    const callTool = vi.fn(async (params: { tool: string }) => {
      calls.push({ tool: params.tool })

      if (opts.reject) {
        throw new Error('network down')
      }

      return { ok: opts.status ? opts.status < 400 : true, data: opts.body, status: opts.status ?? 200 }
    })

    return { callTool, calls }
  }

  it('list_orders 成功：executor 收到 token，数据透传', async () => {
    const { callTool, calls } = makeExecutor({ status: 200, body: { orders: [{ id: 'O-1' }] } })

    const adapter = createPaypalAdapter({
      executor: { callTool },
      tokenReader: async () => paypalToken
    })

    const result = await adapter.callTool({ storeId: 'pp-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(true)
    expect(calls[0].tool).toBe('list_orders')
  })

  it('无 token → unauthorized，不调用 executor', async () => {
    const { callTool } = makeExecutor()

    const adapter = createPaypalAdapter({
      executor: { callTool },
      tokenReader: async () => null
    })

    const result = await adapter.callTool({ storeId: 'pp-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(callTool).not.toHaveBeenCalled()
  })

  it('401 → unauthorized + onUnauthorized（expires_in≈8.8h 过期 → client_credentials 重取）', async () => {
    const { callTool } = makeExecutor({ status: 401 })
    const onUnauthorized = vi.fn()

    const adapter = createPaypalAdapter({
      executor: { callTool },
      tokenReader: async () => paypalToken,
      onUnauthorized
    })

    const result = await adapter.callTool({ storeId: 'pp-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledWith('pp-shop', 'list_orders')
  })

  it('429 → throttled + onThrottled（官方 rate limits 退避）', async () => {
    const { callTool } = makeExecutor({ status: 429 })
    const onThrottled = vi.fn()

    const adapter = createPaypalAdapter({
      executor: { callTool },
      tokenReader: async () => paypalToken,
      onThrottled,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'pp-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'throttled' })
    expect(onThrottled).toHaveBeenCalledWith('pp-shop', 'list_orders')
  })

  it('4xx 非限流（422 INSTRUMENT_DECLINED 业务码）→ platform_rejected', async () => {
    const { callTool } = makeExecutor({ status: 422 })

    const adapter = createPaypalAdapter({
      executor: { callTool },
      tokenReader: async () => paypalToken
    })

    const result = await adapter.callTool({ storeId: 'pp-shop', tool: 'capture_order', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
  })

  it('网络异常 → network', async () => {
    const { callTool } = makeExecutor({ reject: true })

    const adapter = createPaypalAdapter({
      executor: { callTool },
      tokenReader: async () => paypalToken,
      // E2.3（P0-2）：分类断言关闭重试（退避行为由 retry 集成用例覆盖）
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 'pp-shop', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'network' })
  })

  it('白名单外工具 → platform_rejected（不调用 executor）', async () => {
    const { callTool } = makeExecutor()

    const adapter = createPaypalAdapter({
      executor: { callTool },
      tokenReader: async () => paypalToken
    })

    const result = await adapter.callTool({ storeId: 'pp-shop', tool: 'delete_order', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'platform_rejected' })
    expect(callTool).not.toHaveBeenCalled()
  })
})

// ---------------------------------------------------------------------------
// E2.3 v0.2（P0-2）：限频退避公共调用点接入断言（AC-C MUST）
// ---------------------------------------------------------------------------
describe('E2.3 P0-2：8 adapter 限频退避公共调用点（callWithAdapterBackoff）', () => {
  it('8 adapter 全部接入退避：持续 429 → 执行器被重试（1 + 3 次封顶）', async () => {
    const fastSleep = () => Promise.resolve()
    // 每个平台一个持续 429 的执行器
    const executor429 = { callTool: vi.fn(async () => ({ ok: false, status: 429 })) }
    const graphql429 = { request: vi.fn(async () => ({ errors: { networkStatusCode: 429, message: 'Throttled' } })) }
    const amazonFetch429 = vi.fn(async () => new Response('{}', { status: 429 })) as unknown as typeof fetch

    const adapters: Array<{ name: string; run: () => Promise<{ ok: boolean }> }> = [
      {
        name: 'amazon',
        run: () =>
          createAmazonAdapter({
            signer: { signRequest: vi.fn(async h => h) },
            tokenReader: async () => token,
            fetchImpl: amazonFetch429,
            backoff: { maxRetries: 3, sleep: fastSleep }
          }).callTool({ storeId: 's', tool: 'list_orders', args: {} })
      },
      {
        name: 'shopify',
        run: () =>
          createShopifyAdapter({
            executor: graphql429,
            tokenReader: async () => token,
            backoff: { maxRetries: 3, sleep: fastSleep }
          }).callTool({ storeId: 's', tool: 'list_orders', args: {} })
      },
      {
        name: 'tiktok-shop',
        run: () =>
          createTiktokShopAdapter({
            executor: executor429,
            tokenReader: async () => token,
            backoff: { maxRetries: 3, sleep: fastSleep }
          }).callTool({ storeId: 's', tool: 'list_orders', args: {} })
      },
      {
        name: 'ebay',
        run: () =>
          createEbayAdapter({
            executor: executor429,
            tokenReader: async () => token,
            backoff: { maxRetries: 3, sleep: fastSleep }
          }).callTool({ storeId: 's', tool: 'list_orders', args: {} })
      },
      {
        name: 'alibaba',
        run: () =>
          createAlibabaAdapter({
            executor: executor429,
            tokenReader: async () => token,
            credentials: { appKey: 'k', appSecret: 's' },
            backoff: { maxRetries: 3, sleep: fastSleep }
          }).callTool({ storeId: 's', tool: 'list_products', args: {} })
      },
      {
        name: 'google-ads',
        run: () =>
          createGoogleAdsAdapter({
            executor: executor429,
            tokenReader: async () => token,
            developerToken: 'dt',
            customerId: 'c',
            backoff: { maxRetries: 3, sleep: fastSleep }
          }).callTool({ storeId: 's', tool: 'search_reports', args: {} })
      },
      {
        name: 'stripe',
        run: () =>
          createStripeAdapter({
            executor: executor429,
            tokenReader: async () => token,
            backoff: { maxRetries: 3, sleep: fastSleep }
          }).callTool({ storeId: 's', tool: 'get_balance', args: {} })
      },
      {
        name: 'paypal',
        run: () =>
          createPaypalAdapter({
            executor: executor429,
            tokenReader: async () => token,
            backoff: { maxRetries: 3, sleep: fastSleep }
          }).callTool({ storeId: 's', tool: 'list_orders', args: {} })
      }
    ]

    for (const a of adapters) {
      const result = await a.run()

      expect(result.ok, `${a.name} 429 应被重试`).toBe(false)
    }

    // 同一 executor 被 6 个 executor 平台共用：6 平台 × 4 次 = 24 次
    expect(executor429.callTool).toHaveBeenCalledTimes(24)
    // shopify GraphQL executor：4 次；amazon fetch：4 次
    expect(graphql429.request).toHaveBeenCalledTimes(4)
    expect(amazonFetch429).toHaveBeenCalledTimes(4)
  })

  it('幂等安全：POST 写工具 429 → 平台确认未执行 → 可安全重试；网络错误 → 不重试', async () => {
    const fastSleep = () => Promise.resolve()

    // POST 写工具（tiktok update_product）429：重试安全（平台已拒绝未执行）
    const post429 = { callTool: vi.fn(async () => ({ ok: false, status: 429 })) }

    const postAdapter = createTiktokShopAdapter({
      executor: post429,
      tokenReader: async () => token,
      backoff: { maxRetries: 2, sleep: fastSleep }
    })

    await postAdapter.callTool({ storeId: 's', tool: 'update_product', args: {} })
    expect(post429.callTool).toHaveBeenCalledTimes(3)

    // POST 写工具网络错误（status 0）：是否已执行不确定 → 不重试
    const postNet = { callTool: vi.fn(async () => ({ ok: false, status: 0 })) }

    const postNetAdapter = createTiktokShopAdapter({
      executor: postNet,
      tokenReader: async () => token,
      backoff: { maxRetries: 2, sleep: fastSleep }
    })

    await postNetAdapter.callTool({ storeId: 's', tool: 'update_product', args: {} })
    expect(postNet.callTool).toHaveBeenCalledTimes(1)

    // GET 只读工具网络错误：幂等 → 重试
    const getNet = { callTool: vi.fn(async () => ({ ok: false, status: 0 })) }

    const getNetAdapter = createTiktokShopAdapter({
      executor: getNet,
      tokenReader: async () => token,
      backoff: { maxRetries: 2, sleep: fastSleep }
    })

    await getNetAdapter.callTool({ storeId: 's', tool: 'list_orders', args: {} })
    expect(getNet.callTool).toHaveBeenCalledTimes(3)
  })

  it('Retry-After 尊重（amazon 响应头）：429 + Retry-After: 5 → 退避 5s 后重试成功', async () => {
    let calls = 0

    const fetchImpl = vi.fn(async () => {
      calls += 1

      if (calls === 1) {
        return new Response('{}', { status: 429, headers: { 'retry-after': '5' } })
      }

      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch

    const sleeps: number[] = []

    const adapter = createAmazonAdapter({
      signer: { signRequest: vi.fn(async h => h) },
      tokenReader: async () => token,
      fetchImpl,
      onThrottled: vi.fn(),
      backoff: { maxRetries: 3, sleep: async ms => { sleeps.push(ms) } }
    })

    const result = await adapter.callTool({ storeId: 's', tool: 'list_orders', args: {} })

    expect(result.ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    // Retry-After: 5 秒 → 尊重响应头（5000ms），非指数退避
    expect(sleeps).toEqual([5000])
  })

  it('阿里错误码 7（限频业务码）：HTTP 200 + error_response 体 → throttled → 退避重试（与 HTTP 429 同路径）', async () => {
    let calls = 0

    const executor = {
      callTool: vi.fn(async () => {
        calls += 1

        if (calls === 1) {
          // TOP 限频：HTTP 200 但 error_response.code=7（App Call Limited）
          return { ok: true, status: 200, data: { error_response: { code: 7, msg: 'App Call Limited' } } }
        }

        return { ok: true, status: 200, data: { result: 'ok' } }
      })
    }

    const onThrottled = vi.fn()

    const adapter = createAlibabaAdapter({
      executor,
      tokenReader: async () => token,
      credentials: { appKey: 'k', appSecret: 's' },
      onThrottled,
      backoff: { maxRetries: 3, sleep: () => Promise.resolve() }
    })

    const result = await adapter.callTool({ storeId: 's', tool: 'list_products', args: {} })

    expect(result.ok).toBe(true)
    expect(executor.callTool).toHaveBeenCalledTimes(2)
    expect(onThrottled).toHaveBeenCalledWith('s', 'list_products')
  })

  it('阿里错误码 27（会话失效）→ unauthorized（HTTP 200 + error_response 体）', async () => {
    const executor = {
      callTool: vi.fn(async () => ({ ok: true, status: 200, data: { error_response: { code: 27, msg: 'Invalid Session' } } }))
    }

    const onUnauthorized = vi.fn()

    const adapter = createAlibabaAdapter({
      executor,
      tokenReader: async () => token,
      credentials: { appKey: 'k', appSecret: 's' },
      onUnauthorized,
      backoff: { maxRetries: 0 }
    })

    const result = await adapter.callTool({ storeId: 's', tool: 'list_products', args: {} })

    expect(result.ok).toBe(false)
    expect(result.error).toEqual({ kind: 'unauthorized' })
    expect(onUnauthorized).toHaveBeenCalledWith('s', 'list_products')
  })
})
