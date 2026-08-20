/**
 * mcp-platform-adapter.ts（E2.1 新增，v0.2 方案 §2/§3.3）
 *
 * 平台适配层：每平台一个 adapter，消费 TokenExchanger 产出的 token，向 skill 绑定
 * 暴露统一工具调用入口。与 registry 解耦（registry 描述"能干什么"，adapter 实现"怎么干"）。
 *
 * - `PlatformClient.callTool`：按 storeId 取 token + 执行工具，返回业务化结果
 * - 错误→状态机映射：401/403→unauthorized；429→throttled；4xx 非限流→platform_rejected；
 *   5xx/网络→network。回调由 connectors.tsx 接线驱动 mcp-runtime-status（E2 状态机四态）。
 * - Amazon adapter：SP-API 官方直连（禁社区 MCP）。SigV4 签名经 `AmazonSigner` 依赖注入，
 *   生产实现 = `createSmithyAmazonSigner`（@smithy/signature-v4，见 mcp-amazon-signer.ts）。
 *
 * 本文件不 import 任何平台 SDK（纯接口 + 依赖注入），vitest 可直测。
 */

import type { ConnectorTokenSet } from './mcp-dashboard-oauth'
import { parseRetryAfterHeader, withBackoff } from './mcp-rate-limit'

// ---------------------------------------------------------------------------
// 错误语义（对齐运行时状态机：unauthorized→「需要重新授权」/ throttled→退避 / 其他）
// ---------------------------------------------------------------------------
export type PlatformClientError =
  | { kind: 'unauthorized' } // 401/403：token 过期/风控 → 驱动状态机 unauthorized（触发 refresh 续期）
  | { kind: 'throttled' } // 429：SP-API 限流 → 退避重试
  | { kind: 'platform_rejected' } // 平台侧拒绝/审核中（如改价 pending，不能宣称即时生效）
  | { kind: 'network' } // 网络失败/5xx → 驱动 disconnected

export interface PlatformCallResult {
  ok: boolean
  data?: unknown
  error?: PlatformClientError
  /** E2.3（P0-1）：演示模式标记——装配层降级边界（国内 4 平台无 client / 凭据未配置），
   *  真实工具调用面归 E2.4；UI 据此明示「演示模式，未接真实 API」。 */
  demoMode?: boolean
  /** E2.3（P0-2）：Retry-After 毫秒（响应头解析，退避优先尊重；缺省指数退避） */
  retryAfterMs?: number
}

// ---------------------------------------------------------------------------
// E2.3（P0-2）：8 adapter 限频退避公共调用点（禁逐平台复制，一处接入 8 平台生效）
// ---------------------------------------------------------------------------

/** adapter 级退避参数（测试注入快速睡眠/关闭重试；生产用默认 3 次/10s 指数退避）。 */
export interface AdapterBackoffOptions {
  /** 最大重试次数（默认 3） */
  maxRetries?: number
  /** 指数退避基数毫秒（默认 10s） */
  baseDelay?: number
  /** 退避上限毫秒（默认 60s） */
  maxDelay?: number
  /** 睡眠注入（测试可控） */
  sleep?: (ms: number) => Promise<void>
}

/**
 * 统一退避包装（8 adapter 公共调用点，P0-2 契约）：
 * - 限频（throttled：HTTP 429 / 阿里错误码 7 已归入）→ 平台确认未执行 → 写工具也可安全重试
 * - 网络错误（network）→ 请求是否已执行不确定 → 仅幂等 GET 重试（POST 写工具不重试）
 * - Retry-After（result.retryAfterMs，响应头优先）→ 尊重；缺省指数退避
 */
export function callWithAdapterBackoff(
  run: () => Promise<PlatformCallResult>,
  opts: { method?: string; backoff?: AdapterBackoffOptions } = {}
): Promise<PlatformCallResult> {
  const { method, backoff } = opts

  return withBackoff(run, {
    maxRetries: backoff?.maxRetries,
    baseDelay: backoff?.baseDelay,
    maxDelay: backoff?.maxDelay,
    sleep: backoff?.sleep,
    shouldRetry: result => {
      // 限频：平台已确认未执行（429/阿里码 7）→ 重试安全（含 POST 写工具）
      if (!result.ok && result.error?.kind === 'throttled') {
        return true
      }

      // 网络错误：是否已执行不确定 → 仅幂等 GET 重试，POST 写工具不重试
      if (!result.ok && result.error?.kind === 'network' && method === 'GET') {
        return true
      }

      return false
    }
  })
}

export interface PlatformClient {
  readonly platform: 'amazon' | 'shopify' | 'tiktok-shop' | 'ebay' | 'alibaba' | 'google-ads' | 'stripe' | 'paypal'
  callTool(params: {
    storeId: string
    tool: string
    args: Record<string, unknown>
  }): Promise<PlatformCallResult>
}

// ---------------------------------------------------------------------------
// Amazon adapter
// ---------------------------------------------------------------------------

/** SigV4 签名器（依赖注入：生产 = @smithy；测试 = mock）。 */
export interface AmazonSigner {
  signRequest(input: {
    method: string
    url: string
    headers: Record<string, string>
    body?: string
  }): Promise<Record<string, string>>
}

/** 工具白名单（P0：Orders/FBA Inventory/Listings/Pricing 只读+基础写，R2 剔除 PII）。 */
export const AMAZON_P0_TOOLS = [
  'list_orders',
  'get_order',
  'list_fba_inventory',
  'list_items',
  'get_item',
  'get_offer_listings_prices'
] as const

export type AmazonTool = (typeof AMAZON_P0_TOOLS)[number]

export interface AmazonAdapterOptions {
  signer: AmazonSigner
  /** 按 storeId 读取 token（secrets 桥解密；R4：每店独立 token） */
  tokenReader: (storeId: string) => Promise<ConnectorTokenSet | null>
  /** SP-API 区域（na/eu/fe）→ 端点主机 */
  region?: 'na' | 'eu' | 'fe'
  /** fetch 注入（测试可控） */
  fetchImpl?: typeof fetch
  /** 401/403 → 驱动运行时状态机 unauthorized（调用方接线） */
  onUnauthorized?: (storeId: string, tool: string) => void
  /** 429 → 驱动退避信号（调用方接线；E2 状态机只观测/上报） */
  onThrottled?: (storeId: string, tool: string) => void
  /** E2.3（P0-2）：限频退避参数（缺省 3 次/10s 指数退避；测试注入快速睡眠） */
  backoff?: AdapterBackoffOptions
}

const SP_API_HOSTS: Record<NonNullable<AmazonAdapterOptions['region']>, string> = {
  na: 'https://sellingpartnerapi-na.amazon.com',
  eu: 'https://sellingpartnerapi-eu.amazon.com',
  fe: 'https://sellingpartnerapi-fe.amazon.com'
}

/**
 * 工具 → SP-API 端点映射（P0 三 section + Pricing 只读）。
 * 端点路径为官方 SP-API 公开路径（developer-docs.amazon.com/sp-api）；P0 实现以
 * 官方模型/实测为准，实施期按 OpenAPI 校准（v0.2 锚定表 I2）。
 */
const AMAZON_ROUTES: Record<AmazonTool, { method: string; path: (args: Record<string, unknown>) => string }> = {
  list_orders: {
    method: 'GET',
    path: () => '/orders/v0/orders'
  },
  get_order: {
    method: 'GET',
    path: args => `/orders/v0/orders/${encodeURIComponent(String(args.orderId ?? ''))}`
  },
  list_fba_inventory: {
    method: 'GET',
    path: () => '/fba/inventory/v1/summaries'
  },
  list_items: {
    method: 'GET',
    path: () => '/listings/v1/items'
  },
  get_item: {
    method: 'GET',
    path: args => `/listings/v1/items/${encodeURIComponent(String(args.sku ?? ''))}`
  },
  get_offer_listings_prices: {
    method: 'GET',
    path: () => '/product/pricing/v0/offers'
  }
}

/** HTTP 状态 → 平台错误语义（对齐 v0.2 方案 §3.3 错误→状态机映射）。 */
export function classifyAmazonStatus(status: number): PlatformClientError {
  if (status === 401 || status === 403) {
    return { kind: 'unauthorized' }
  }

  if (status === 429) {
    return { kind: 'throttled' }
  }

  if (status >= 400 && status < 500) {
    return { kind: 'platform_rejected' }
  }

  return { kind: 'network' }
}

/**
 * 创建 Amazon SP-API adapter。
 *
 * 请求语义：SigV4 签名（signer 注入）+ `x-amz-access-token`（LWA access token，1h 过期）。
 * 401 → onUnauthorized（token 过期 → 上层触发 refresh 续期 → reconnected）；
 * 429 → onThrottled（上层退避）；P0 响应直接透传 JSON。
 */
export function createAmazonAdapter(options: AmazonAdapterOptions): PlatformClient {
  const region = options.region ?? 'na'
  const baseUrl = SP_API_HOSTS[region]
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  return {
    platform: 'amazon',

    callTool: async ({ storeId, tool, args }): Promise<PlatformCallResult> => {
      if (!AMAZON_P0_TOOLS.includes(tool as AmazonTool)) {
        return { ok: false, error: { kind: 'platform_rejected' } }
      }

      const token = await options.tokenReader(storeId)

      if (!token?.accessToken) {
        // E2.3（P0-1）：缺 token = 授权缺失 → 同样驱动状态机 unauthorized（与 401/403 同语义）
        options.onUnauthorized?.(storeId, tool)

        return { ok: false, error: { kind: 'unauthorized' } }
      }

      const route = AMAZON_ROUTES[tool as AmazonTool]
      const url = `${baseUrl}${route.path(args)}`

      const headers: Record<string, string> = {
        'x-amz-access-token': token.accessToken,
        host: new URL(url).host
      }

      // E2.3（P0-2）：统一退避公共调用点——429（Retry-After 尊重）/ 网络（仅 GET 幂等重试）
      return callWithAdapterBackoff(
        async () => {
          try {
            const signed = await options.signer.signRequest({ method: route.method, url, headers })

            const res = await fetchImpl(url, { method: route.method, headers: { ...headers, ...signed } })

            if (!res.ok) {
              const error = classifyAmazonStatus(res.status)

              if (error.kind === 'unauthorized') {
                options.onUnauthorized?.(storeId, tool)
              }

              if (error.kind === 'throttled') {
                options.onThrottled?.(storeId, tool)
              }

              return { ok: false, error, retryAfterMs: parseRetryAfterHeader(res.headers.get('retry-after')) ?? undefined }
            }

            const data = (await res.json().catch(() => null)) as unknown

            return { ok: true, data }
          } catch {
            return { ok: false, error: { kind: 'network' } }
          }
        },
        { method: route.method, backoff: options.backoff }
      )
    }
  }
}

// ---------------------------------------------------------------------------
// Shopify adapter（v0.2 方案 §2/§3.3）
// ---------------------------------------------------------------------------

/** 工具白名单（P0：订单/商品/库存读 + 商品写；R2 对齐：不含买家 PII 明细）。 */
export const SHOPIFY_P0_TOOLS = [
  'list_orders',
  'get_order',
  'list_products',
  'get_product',
  'list_inventory_levels',
  'update_product'
] as const

export type ShopifyTool = (typeof SHOPIFY_P0_TOOLS)[number]

/** GraphQL 执行器（依赖注入：生产 = @shopify/admin-api-client 官方库，见 mcp-shopify-client.ts）。 */
export interface ShopifyGraphqlResponse {
  data?: unknown
  errors?: {
    message?: string
    networkStatusCode?: number
    graphQLErrors?: unknown[]
  }
}

export interface ShopifyGraphqlExecutor {
  request(query: string, variables?: Record<string, unknown>): Promise<ShopifyGraphqlResponse>
}

export interface ShopifyAdapterOptions {
  executor: ShopifyGraphqlExecutor
  /** 按 storeId 读取 token（secrets 桥解密；R4：每店独立 token） */
  tokenReader: (storeId: string) => Promise<ConnectorTokenSet | null>
  /** 401/403 → 授权撤销 → 驱动状态机 unauthorized（调用方接线） */
  onUnauthorized?: (storeId: string, tool: string) => void
  /** 429 → 驱动退避信号（调用方接线） */
  onThrottled?: (storeId: string, tool: string) => void
  /** E2.3（P0-2）：限频退避参数（缺省 3 次/10s 指数退避；测试注入快速睡眠） */
  backoff?: AdapterBackoffOptions
}

/**
 * 工具 → Admin GraphQL 模板（P0；官方 Admin API 2026-07 版字段，见 shopify.dev）。
 * update_product 走 productUpdate mutation（read 组下被 isWriteTool 过滤，R5）。
 */
const SHOPIFY_QUERIES: Record<ShopifyTool, { query: string; needsVariables?: boolean }> = {
  list_orders: { query: 'query { orders(first: 10) { edges { node { id name } } } }' },
  get_order: { query: 'query GetOrder($id: ID!) { order(id: $id) { id name } }', needsVariables: true },
  list_products: { query: 'query { products(first: 10) { edges { node { id title } } } }' },
  get_product: { query: 'query GetProduct($id: ID!) { product(id: $id) { id title } }', needsVariables: true },
  list_inventory_levels: {
    query:
      'query { locations(first: 5) { edges { node { id inventoryLevels(first: 10) { edges { node { id available } } } } } } }'
  },
  update_product: {
    query: 'mutation UpdateProduct($id: ID!, $title: String) { productUpdate(product: { id: $id, title: $title }) { product { id title } } }',
    needsVariables: true
  }
}

/** 复用 Amazon 错误分类语义（Shopify GraphQL 层错误码一致：401/403/429/4xx/网络）。 */
function classifyShopifyErrors(errors: NonNullable<ShopifyGraphqlResponse['errors']>): PlatformClientError | null {
  const code = errors.networkStatusCode

  if (code === 401 || code === 403) {
    return { kind: 'unauthorized' }
  }

  if (code === 429) {
    return { kind: 'throttled' }
  }

  if (code !== undefined && code >= 400 && code < 500) {
    return { kind: 'platform_rejected' }
  }

  // GraphQL 业务错误（无 HTTP 码）：Shopify 返回 userErrors/graphQLErrors → 平台侧拒绝
  if (errors.graphQLErrors?.length || errors.message) {
    return { kind: 'platform_rejected' }
  }

  return null
}

/**
 * 创建 Shopify Admin adapter。
 *
 * 请求语义：executor 注入（生产 = @shopify/admin-api-client 官方库，自动带
 * X-Shopify-Access-Token header）；P0 工具映射 Admin GraphQL 查询/变更。
 * 错误→状态机：401/403→unauthorized（授权撤销）+ onUnauthorized；429→throttled + onThrottled；
 * GraphQL 业务错误→platform_rejected；网络→network。
 */
export function createShopifyAdapter(options: ShopifyAdapterOptions): PlatformClient {
  return {
    platform: 'shopify',

    callTool: async ({ storeId, tool, args }): Promise<PlatformCallResult> => {
      if (!SHOPIFY_P0_TOOLS.includes(tool as ShopifyTool)) {
        return { ok: false, error: { kind: 'platform_rejected' } }
      }

      const token = await options.tokenReader(storeId)

      if (!token?.accessToken) {
        // E2.3（P0-1）：缺 token = 授权缺失 → 同样驱动状态机 unauthorized（与 401/403 同语义）
        options.onUnauthorized?.(storeId, tool)

        return { ok: false, error: { kind: 'unauthorized' } }
      }

      const route = SHOPIFY_QUERIES[tool as ShopifyTool]

      // E2.3（P0-2）：统一退避公共调用点——429（GraphQL networkStatusCode）/ 网络（仅 GET 幂等重试）
      return callWithAdapterBackoff(
        async () => {
          try {
            const res = await options.executor.request(
              route.query,
              route.needsVariables ? { id: args.id, title: args.title } : undefined
            )

            if (res.errors) {
              const error = classifyShopifyErrors(res.errors)

              if (error?.kind === 'unauthorized') {
                options.onUnauthorized?.(storeId, tool)
              }

              if (error?.kind === 'throttled') {
                options.onThrottled?.(storeId, tool)
              }

              return { ok: false, error: error ?? { kind: 'platform_rejected' } }
            }

            return { ok: true, data: res.data }
          } catch {
            return { ok: false, error: { kind: 'network' } }
          }
        },
        { method: route.query.startsWith('mutation') ? 'POST' : 'GET', backoff: options.backoff }
      )
    }
  }
}

// ---------------------------------------------------------------------------
// E2.2 v0.2 TikTok Shop adapter（官方 Open API 直连；错误四要素映射复用 Amazon 语义）
// ---------------------------------------------------------------------------

/** 工具白名单（P1：订单/商品/物流；主场景选品/订单）。 */
export const TIKTOK_SHOP_P1_TOOLS = [
  'list_orders',
  'get_order',
  'list_products',
  'update_product',
  'list_logistics',
  'update_logistics'
] as const

export type TiktokShopTool = (typeof TIKTOK_SHOP_P1_TOOLS)[number]

/** TikTok Shop API 执行器（依赖注入：生产 = mcp-tiktok-client.ts fetch 直连）。 */
export interface TiktokShopExecutor {
  callTool(params: {
    accessToken: string
    shopCipher: string
    tool: TiktokShopTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number; retryAfterMs?: number }>
}

export interface TiktokShopAdapterOptions {
  executor: TiktokShopExecutor
  /** 按 storeId 读取 token（secrets 桥解密；R4：每店独立 token） */
  tokenReader: (storeId: string) => Promise<ConnectorTokenSet | null>
  /** 401 → 授权失效 → 驱动状态机 unauthorized（调用方接线） */
  onUnauthorized?: (storeId: string, tool: string) => void
  /** 429 → 驱动退避信号（调用方接线） */
  onThrottled?: (storeId: string, tool: string) => void
  /** E2.3（P0-2）：限频退避参数（缺省 3 次/10s 指数退避；测试注入快速睡眠） */
  backoff?: AdapterBackoffOptions
}

/**
 * TikTok Shop 错误分类（官方错误码语义：401 access_token_invalid → unauthorized；
 * 429 20001 Rate Limit → throttled；其他 4xx → platform_rejected；5xx/网络 → network）。
 */
export function classifyTiktokShopStatus(status: number): PlatformClientError {
  if (status === 401 || status === 403) {
    return { kind: 'unauthorized' }
  }

  if (status === 429) {
    return { kind: 'throttled' }
  }

  if (status >= 400 && status < 500) {
    return { kind: 'platform_rejected' }
  }

  return { kind: 'network' }
}

/**
 * 创建 TikTok Shop adapter。
 *
 * 请求语义：executor 注入（生产 = createTiktokClient fetch 直连官方 Open API）；
 * Bearer access token + shop_cipher 店铺标识。401 → onUnauthorized（refresh 续期失败 →
 * 重新授权）；429 → onThrottled（退避）；分页 ≤100（官方 T5）。
 */
export function createTiktokShopAdapter(options: TiktokShopAdapterOptions): PlatformClient {
  return {
    platform: 'tiktok-shop',

    callTool: async ({ storeId, tool, args }): Promise<PlatformCallResult> => {
      if (!TIKTOK_SHOP_P1_TOOLS.includes(tool as TiktokShopTool)) {
        return { ok: false, error: { kind: 'platform_rejected' } }
      }

      const token = await options.tokenReader(storeId)

      if (!token?.accessToken) {
        // E2.3（P0-1）：缺 token = 授权缺失 → 同样驱动状态机 unauthorized（与 401/403 同语义）
        options.onUnauthorized?.(storeId, tool)

        return { ok: false, error: { kind: 'unauthorized' } }
      }

      // E2.3（P0-2）：统一退避公共调用点——429（status）/ 网络（仅 GET 幂等重试）
      return callWithAdapterBackoff(
        async () => {
          try {
            const res = await options.executor.callTool({
              accessToken: token.accessToken,
              shopCipher: token.marketplaceId ?? '',
              tool: tool as TiktokShopTool,
              args
            })

            if (!res.ok) {
              const error = classifyTiktokShopStatus(res.status ?? 0)

              if (error.kind === 'unauthorized') {
                options.onUnauthorized?.(storeId, tool)
              }

              if (error.kind === 'throttled') {
                options.onThrottled?.(storeId, tool)
              }

              return { ok: false, error, retryAfterMs: res.retryAfterMs }
            }

            return { ok: true, data: res.data }
          } catch {
            return { ok: false, error: { kind: 'network' } }
          }
        },
        { method: tool === 'update_product' || tool === 'update_logistics' ? 'POST' : 'GET', backoff: options.backoff }
      )
    }
  }
}


// ---------------------------------------------------------------------------
// E2.2 v0.3 eBay adapter（官方 Sell/Buy API 直连；错误四要素映射复用 Amazon 语义）
// ---------------------------------------------------------------------------

/** 工具白名单（P1：订单/商品/物流；主场景订单/利润）。 */
export const EBAY_P1_TOOLS = [
  'list_orders',
  'get_order',
  'list_items',
  'get_item',
  'update_item',
  'list_fulfillments'
] as const

export type EbayTool = (typeof EBAY_P1_TOOLS)[number]

/** eBay API 执行器（依赖注入：生产 = mcp-ebay-client.ts fetch 直连官方 Sell API）。 */
export interface EbayExecutor {
  callTool(params: {
    accessToken: string
    tool: EbayTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number; retryAfterMs?: number }>
}

export interface EbayAdapterOptions {
  executor: EbayExecutor
  /** 按 storeId 读取 token（secrets 桥解密；R4：每店独立 token） */
  tokenReader: (storeId: string) => Promise<ConnectorTokenSet | null>
  /** 401 → 授权失效 → 驱动状态机 unauthorized（调用方接线） */
  onUnauthorized?: (storeId: string, tool: string) => void
  /** 429 → 驱动退避信号（调用方接线） */
  onThrottled?: (storeId: string, tool: string) => void
  /** E2.3（P0-2）：限频退避参数（缺省 3 次/10s 指数退避；测试注入快速睡眠） */
  backoff?: AdapterBackoffOptions
}

/**
 * eBay 错误分类（官方错误语义：401/403 → unauthorized（token 过期/风控）；
 * 429 → throttled；其他 4xx → platform_rejected；5xx/网络 → network）。
 */
export function classifyEbayStatus(status: number): PlatformClientError {
  if (status === 401 || status === 403) {
    return { kind: 'unauthorized' }
  }

  if (status === 429) {
    return { kind: 'throttled' }
  }

  if (status >= 400 && status < 500) {
    return { kind: 'platform_rejected' }
  }

  return { kind: 'network' }
}

/**
 * 创建 eBay adapter。
 *
 * 请求语义：executor 注入（生产 = createEbayClient fetch 直连官方 Sell API）；
 * Bearer access token。401 → onUnauthorized（access 2h 过期 → refresh 续期；
 * refresh 失败/18 个月到期 → 重新授权）；429 → onThrottled（各 API 独立限流退避）。
 */
export function createEbayAdapter(options: EbayAdapterOptions): PlatformClient {
  return {
    platform: 'ebay',

    callTool: async ({ storeId, tool, args }): Promise<PlatformCallResult> => {
      if (!EBAY_P1_TOOLS.includes(tool as EbayTool)) {
        return { ok: false, error: { kind: 'platform_rejected' } }
      }

      const token = await options.tokenReader(storeId)

      if (!token?.accessToken) {
        // E2.3（P0-1）：缺 token = 授权缺失 → 同样驱动状态机 unauthorized（与 401/403 同语义）
        options.onUnauthorized?.(storeId, tool)

        return { ok: false, error: { kind: 'unauthorized' } }
      }

      // E2.3（P0-2）：统一退避公共调用点——429（status）/ 网络（仅 GET 幂等重试）
      return callWithAdapterBackoff(
        async () => {
          try {
            const res = await options.executor.callTool({
              accessToken: token.accessToken,
              tool: tool as EbayTool,
              args
            })

            if (!res.ok) {
              const error = classifyEbayStatus(res.status ?? 0)

              if (error.kind === 'unauthorized') {
                options.onUnauthorized?.(storeId, tool)
              }

              if (error.kind === 'throttled') {
                options.onThrottled?.(storeId, tool)
              }

              return { ok: false, error, retryAfterMs: res.retryAfterMs }
            }

            return { ok: true, data: res.data }
          } catch {
            return { ok: false, error: { kind: 'network' } }
          }
        },
        { method: tool === 'update_item' ? 'PUT' : 'GET', backoff: options.backoff }
      )
    }
  }
}


// ---------------------------------------------------------------------------
// E2.2 v0.4 阿里国际站 adapter（TOP 签名请求层直连；错误四要素映射）
// ---------------------------------------------------------------------------

/** 工具白名单（P1：商品/订单/询盘；主场景订单/Listing/客服）。 */
export const ALIBABA_P1_TOOLS = [
  'list_products',
  'get_product',
  'list_orders',
  'get_order',
  'list_inquiries',
  'reply_inquiry'
] as const

export type AlibabaTool = (typeof ALIBABA_P1_TOOLS)[number]

/** 阿里国际站 API 执行器（依赖注入：生产 = mcp-alibaba-client.ts TOP 签名直连）。 */
export interface AlibabaExecutor {
  callTool(params: {
    accessToken: string
    appKey: string
    appSecret: string
    tool: AlibabaTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number; retryAfterMs?: number }>
}

export interface AlibabaAdapterOptions {
  executor: AlibabaExecutor
  /** 按 storeId 读取 token（secrets 桥解密；R4：每店独立 token） */
  tokenReader: (storeId: string) => Promise<ConnectorTokenSet | null>
  /** TOP 应用凭据（签名层需要 app_secret；经配置/secrets 桥注入） */
  credentials: { appKey: string; appSecret: string }
  /** 401/会话失效 → 授权失效 → 驱动状态机 unauthorized（调用方接线） */
  onUnauthorized?: (storeId: string, tool: string) => void
  /** 429 → 驱动退避信号（调用方接线） */
  onThrottled?: (storeId: string, tool: string) => void
  /** E2.3（P0-2）：限频退避参数（缺省 3 次/10s 指数退避；测试注入快速睡眠） */
  backoff?: AdapterBackoffOptions
}

/**
 * 阿里国际站错误分类（官方错误码语义，质疑清单 A8）：
 * 错误码 27 Invalid Session / 401 → unauthorized（会话失效 → 重新授权）；
 * 错误码 7 App Call Limited（429 语义）→ throttled；错误码 25 Invalid Signature /
 * 11 Insufficient Permissions → platform_rejected；5xx/网络 → network。
 */
export function classifyAlibabaStatus(status: number, errorCode?: number): PlatformClientError {
  if (status === 401 || status === 403 || errorCode === 27) {
    return { kind: 'unauthorized' }
  }

  if (status === 429 || errorCode === 7) {
    return { kind: 'throttled' }
  }

  if (status >= 400 && status < 500) {
    return { kind: 'platform_rejected' }
  }

  if (errorCode === 25 || errorCode === 11) {
    return { kind: 'platform_rejected' }
  }

  return { kind: 'network' }
}

/**
 * 提取 TOP 响应业务错误码（E2.3 P0-2：阿里错误码 7 与 HTTP 429 双路径统一——
 * 限频业务码常以 HTTP 200 + error_response 体返回，需从 body 提取）。
 * 结构：`{ error_response: { code, msg } }` 或 `{ error: { code, message } }`。
 */
export function alibabaErrorCode(data: unknown): number | null {
  if (!data || typeof data !== 'object') {
    return null
  }

  const d = data as Record<string, unknown>
  const err = (d.error_response ?? d.error) as Record<string, unknown> | undefined
  const code = err?.code

  if (typeof code === 'number' && Number.isFinite(code)) {
    return code
  }

  if (typeof code === 'string' && /^\d+$/.test(code)) {
    return Number(code)
  }

  return null
}

/**
 * 创建阿里国际站 adapter。
 *
 * 请求语义：executor 注入（生产 = createAlibabaClient TOP 签名直连官方海外网关
 * api.taobao.com/router/rest，D3 核准）；session = access token（2h，提前续期）。
 * 401/错误码 27 → onUnauthorized（重新授权）；429/错误码 7 → onThrottled（QPS≤4 保守退避，
 * 质疑清单 A5：宁可保守）；签名错 25 → platform_rejected 细分。
 */
export function createAlibabaAdapter(options: AlibabaAdapterOptions): PlatformClient {
  return {
    platform: 'alibaba',

    callTool: async ({ storeId, tool, args }): Promise<PlatformCallResult> => {
      if (!ALIBABA_P1_TOOLS.includes(tool as AlibabaTool)) {
        return { ok: false, error: { kind: 'platform_rejected' } }
      }

      const token = await options.tokenReader(storeId)

      if (!token?.accessToken) {
        // E2.3（P0-1）：缺 token = 授权缺失 → 同样驱动状态机 unauthorized（与 401/403 同语义）
        options.onUnauthorized?.(storeId, tool)

        return { ok: false, error: { kind: 'unauthorized' } }
      }

      // E2.3（P0-2）：统一退避公共调用点——429 / 阿里错误码 7（HTTP 200 + error_response 体）双路径统一
      return callWithAdapterBackoff(
        async () => {
          try {
            const res = await options.executor.callTool({
              accessToken: token.accessToken,
              appKey: options.credentials.appKey,
              appSecret: options.credentials.appSecret,
              tool: tool as AlibabaTool,
              args
            })

            // 阿里错误码 7（限频业务码）常以 HTTP 200 + error_response 体返回 → 与 HTTP 429 同路径
            const errorCode = alibabaErrorCode(res.data)

            if (!res.ok || errorCode !== null) {
              const error = classifyAlibabaStatus(res.status ?? 0, errorCode ?? undefined)

              if (error.kind === 'unauthorized') {
                options.onUnauthorized?.(storeId, tool)
              }

              if (error.kind === 'throttled') {
                options.onThrottled?.(storeId, tool)
              }

              return { ok: false, error, retryAfterMs: res.retryAfterMs }
            }

            return { ok: true, data: res.data }
          } catch {
            return { ok: false, error: { kind: 'network' } }
          }
        },
        { method: tool === 'reply_inquiry' ? 'POST' : 'GET', backoff: options.backoff }
      )
    }
  }
}


// ---------------------------------------------------------------------------
// E2.2 v0.5 Google Ads adapter（Reporting 只读；错误四要素映射）
// ---------------------------------------------------------------------------

/** 工具白名单（P1 只读组：GAQL 报表查询；D4 裁决，写操作排 P2）。 */
export const GOOGLE_ADS_P1_TOOLS = [
  'search_reports',
  'list_campaigns',
  'get_campaign_performance'
] as const

export type GoogleAdsTool = (typeof GOOGLE_ADS_P1_TOOLS)[number]

/** Google Ads API 执行器（依赖注入：生产 = mcp-google-ads-client.ts fetch 直连）。 */
export interface GoogleAdsExecutor {
  callTool(params: {
    accessToken: string
    developerToken: string
    customerId: string
    loginCustomerId?: string
    tool: GoogleAdsTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number; retryAfterMs?: number }>
}

export interface GoogleAdsAdapterOptions {
  executor: GoogleAdsExecutor
  /** 按 storeId 读取 token（secrets 桥解密；R4：每店独立 token） */
  tokenReader: (storeId: string) => Promise<ConnectorTokenSet | null>
  /** developer token（Google Ads 后台申请；Test 立即可用/Basic 审核中） */
  developerToken: string
  /** 客户账号 ID（customer_id；MCC 层级配置，质疑清单 G3） */
  customerId: string
  /** MCC 登录客户 ID（可选：代理子账户） */
  loginCustomerId?: string
  /** 401 → 授权失效 → 驱动状态机 unauthorized（调用方接线） */
  onUnauthorized?: (storeId: string, tool: string) => void
  /** 429 → 驱动退避信号（调用方接线） */
  onThrottled?: (storeId: string, tool: string) => void
  /** E2.3（P0-2）：限频退避参数（缺省 3 次/10s 指数退避；测试注入快速睡眠） */
  backoff?: AdapterBackoffOptions
}

/**
 * Google Ads 错误分类（官方语义：401→unauthorized（refresh 自动续期）；
 * 429→throttled（配额制 15k ops/day，G7）；403 USER_PERMISSION_DENIED→platform_rejected
 * （customer_id/login-customer-id 配置错最常见，G2）；其他 4xx/5xx/网络）。
 */
export function classifyGoogleAdsStatus(status: number): PlatformClientError {
  if (status === 401) {
    return { kind: 'unauthorized' }
  }

  if (status === 429) {
    return { kind: 'throttled' }
  }

  if (status === 403 || (status >= 400 && status < 500)) {
    return { kind: 'platform_rejected' }
  }

  return { kind: 'network' }
}

/**
 * 创建 Google Ads adapter（P1 只读）。
 *
 * 请求语义：executor 注入（生产 = createGoogleAdsClient fetch 直连官方 v24 端点）；
 * Bearer access token + developer-token header + customer_id。403 → platform_rejected
 * （权限/账号层级配置错）；429 → onThrottled（配额退避）。
 */
export function createGoogleAdsAdapter(options: GoogleAdsAdapterOptions): PlatformClient {
  return {
    platform: 'google-ads',

    callTool: async ({ storeId, tool, args }): Promise<PlatformCallResult> => {
      if (!GOOGLE_ADS_P1_TOOLS.includes(tool as GoogleAdsTool)) {
        return { ok: false, error: { kind: 'platform_rejected' } }
      }

      const token = await options.tokenReader(storeId)

      if (!token?.accessToken) {
        // E2.3（P0-1）：缺 token = 授权缺失 → 同样驱动状态机 unauthorized（与 401/403 同语义）
        options.onUnauthorized?.(storeId, tool)

        return { ok: false, error: { kind: 'unauthorized' } }
      }

      // E2.3（P0-2）：统一退避公共调用点——429（配额）/ 网络（仅 GET 幂等重试）
      return callWithAdapterBackoff(
        async () => {
          try {
            const res = await options.executor.callTool({
              accessToken: token.accessToken,
              developerToken: options.developerToken,
              customerId: options.customerId,
              loginCustomerId: options.loginCustomerId,
              tool: tool as GoogleAdsTool,
              args
            })

            if (!res.ok) {
              const error = classifyGoogleAdsStatus(res.status ?? 0)

              if (error.kind === 'unauthorized') {
                options.onUnauthorized?.(storeId, tool)
              }

              if (error.kind === 'throttled') {
                options.onThrottled?.(storeId, tool)
              }

              return { ok: false, error, retryAfterMs: res.retryAfterMs }
            }

            return { ok: true, data: res.data }
          } catch {
            return { ok: false, error: { kind: 'network' } }
          }
        },
        { method: 'GET', backoff: options.backoff }
      )
    }
  }
}

// ---------------------------------------------------------------------------
// E2.2 v0.5 Stripe adapter（RAK 直连；错误四要素映射）
// ---------------------------------------------------------------------------

/** 工具白名单（P1：余额探活/收款/退款/拒付查询；主场景利润/订单）。 */
export const STRIPE_P1_TOOLS = [
  'get_balance',
  'list_charges',
  'get_charge',
  'list_refunds',
  'list_disputes'
] as const

export type StripeTool = (typeof STRIPE_P1_TOOLS)[number]

/** Stripe API 执行器（依赖注入：生产 = mcp-stripe-client.ts fetch 直连）。 */
export interface StripeExecutor {
  callTool(params: {
    apiKey: string
    tool: StripeTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number; retryAfterMs?: number }>
}

export interface StripeAdapterOptions {
  executor: StripeExecutor
  /** 按 storeId 读取 token（secrets 桥解密；RAK 存于 accessToken 位） */
  tokenReader: (storeId: string) => Promise<ConnectorTokenSet | null>
  /** 401 → key 失效 → 驱动状态机 unauthorized（调用方接线） */
  onUnauthorized?: (storeId: string, tool: string) => void
  /** 429 → 驱动退避信号（调用方接线） */
  onThrottled?: (storeId: string, tool: string) => void
  /** E2.3（P0-2）：限频退避参数（缺省 3 次/10s 指数退避；测试注入快速睡眠） */
  backoff?: AdapterBackoffOptions
}

/**
 * Stripe 错误分类（官方语义：401→unauthorized（key 失效/删除，重新填 key）；
 * 429→throttled（Retry-After 退避，S6）；4xx 业务（402 card_error 等）→platform_rejected；
 * 网络→network）。
 */
export function classifyStripeStatus(status: number): PlatformClientError {
  if (status === 401) {
    return { kind: 'unauthorized' }
  }

  if (status === 429) {
    return { kind: 'throttled' }
  }

  if (status >= 400 && status < 500) {
    return { kind: 'platform_rejected' }
  }

  return { kind: 'network' }
}

/**
 * 创建 Stripe adapter（形态 C：RAK 填凭据 + 探活闭环）。
 *
 * 请求语义：executor 注入（生产 = createStripeClient fetch 直连官方 api.stripe.com）；
 * Bearer RAK（禁裸 secret key）。探活 = get_balance（GET /v1/balance，官方端点）。
 * 401 → onUnauthorized（重新填 key）；429 → onThrottled（Retry-After 退避）。
 */
export function createStripeAdapter(options: StripeAdapterOptions): PlatformClient {
  return {
    platform: 'stripe',

    callTool: async ({ storeId, tool, args }): Promise<PlatformCallResult> => {
      if (!STRIPE_P1_TOOLS.includes(tool as StripeTool)) {
        return { ok: false, error: { kind: 'platform_rejected' } }
      }

      const token = await options.tokenReader(storeId)

      if (!token?.accessToken) {
        // E2.3（P0-1）：缺 token = 授权缺失 → 同样驱动状态机 unauthorized（与 401/403 同语义）
        options.onUnauthorized?.(storeId, tool)

        return { ok: false, error: { kind: 'unauthorized' } }
      }

      // E2.3（P0-2）：统一退避公共调用点——429（Retry-After 官方语义）/ 网络（仅 GET 幂等重试）
      return callWithAdapterBackoff(
        async () => {
          try {
            const res = await options.executor.callTool({
              apiKey: token.accessToken,
              tool: tool as StripeTool,
              args
            })

            if (!res.ok) {
              const error = classifyStripeStatus(res.status ?? 0)

              if (error.kind === 'unauthorized') {
                options.onUnauthorized?.(storeId, tool)
              }

              if (error.kind === 'throttled') {
                options.onThrottled?.(storeId, tool)
              }

              return { ok: false, error, retryAfterMs: res.retryAfterMs }
            }

            return { ok: true, data: res.data }
          } catch {
            return { ok: false, error: { kind: 'network' } }
          }
        },
        { method: 'GET', backoff: options.backoff }
      )
    }
  }
}


// ---------------------------------------------------------------------------
// E2.2 v0.6 PayPal adapter（Orders v2/Payments v2 直连；错误四要素映射）
// ---------------------------------------------------------------------------

/** 工具白名单（P1：订单/退款/争议；主场景利润/订单）。 */
export const PAYPAL_P1_TOOLS = [
  'list_orders',
  'get_order',
  'capture_order',
  'refund_payment',
  'list_disputes'
] as const

export type PaypalTool = (typeof PAYPAL_P1_TOOLS)[number]

/** PayPal API 执行器（依赖注入：生产 = mcp-paypal-client.ts fetch 直连）。 */
export interface PaypalExecutor {
  callTool(params: {
    accessToken: string
    tool: PaypalTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number; retryAfterMs?: number }>
}

export interface PaypalAdapterOptions {
  executor: PaypalExecutor
  /** 按 storeId 读取 token（secrets 桥解密；R4：每店独立 token） */
  tokenReader: (storeId: string) => Promise<ConnectorTokenSet | null>
  /** 401 → 授权失效 → 驱动状态机 unauthorized（调用方接线） */
  onUnauthorized?: (storeId: string, tool: string) => void
  /** 429 → 驱动退避信号（调用方接线） */
  onThrottled?: (storeId: string, tool: string) => void
  /** E2.3（P0-2）：限频退避参数（缺省 3 次/10s 指数退避；测试注入快速睡眠） */
  backoff?: AdapterBackoffOptions
}

/**
 * PayPal 错误分类（官方错误语义：401→unauthorized（token 过期 → client_credentials 重取）；
 * 429→throttled（官方 rate limits）；业务码 INSTRUMENT_DECLINED 等 4xx→platform_rejected；
 * 网络→network）。
 */
export function classifyPaypalStatus(status: number): PlatformClientError {
  if (status === 401) {
    return { kind: 'unauthorized' }
  }

  if (status === 429) {
    return { kind: 'throttled' }
  }

  if (status >= 400 && status < 500) {
    return { kind: 'platform_rejected' }
  }

  return { kind: 'network' }
}

/**
 * 创建 PayPal adapter（形态 B：client_credentials 免交互连接）。
 *
 * 请求语义：executor 注入（生产 = createPaypalClient fetch 直连官方 Orders v2/Payments v2）；
 * Bearer access token。401 → onUnauthorized（expires_in≈8.8h 过期 → client_credentials 重取）；
 * 429 → onThrottled（官方 rate limits 退避）。
 */
export function createPaypalAdapter(options: PaypalAdapterOptions): PlatformClient {
  return {
    platform: 'paypal',

    callTool: async ({ storeId, tool, args }): Promise<PlatformCallResult> => {
      if (!PAYPAL_P1_TOOLS.includes(tool as PaypalTool)) {
        return { ok: false, error: { kind: 'platform_rejected' } }
      }

      const token = await options.tokenReader(storeId)

      if (!token?.accessToken) {
        // E2.3（P0-1）：缺 token = 授权缺失 → 同样驱动状态机 unauthorized（与 401/403 同语义）
        options.onUnauthorized?.(storeId, tool)

        return { ok: false, error: { kind: 'unauthorized' } }
      }

      // E2.3（P0-2）：统一退避公共调用点——429（官方 rate limits）/ 网络（仅 GET 幂等重试）
      return callWithAdapterBackoff(
        async () => {
          try {
            const res = await options.executor.callTool({
              accessToken: token.accessToken,
              tool: tool as PaypalTool,
              args
            })

            if (!res.ok) {
              const error = classifyPaypalStatus(res.status ?? 0)

              if (error.kind === 'unauthorized') {
                options.onUnauthorized?.(storeId, tool)
              }

              if (error.kind === 'throttled') {
                options.onThrottled?.(storeId, tool)
              }

              return { ok: false, error, retryAfterMs: res.retryAfterMs }
            }

            return { ok: true, data: res.data }
          } catch {
            return { ok: false, error: { kind: 'network' } }
          }
        },
        { method: tool === 'capture_order' || tool === 'refund_payment' ? 'POST' : 'GET', backoff: options.backoff }
      )
    }
  }
}
