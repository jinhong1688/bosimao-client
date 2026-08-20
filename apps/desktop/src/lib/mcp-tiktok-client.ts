/**
 * mcp-tiktok-client.ts（E2.2 v0.2 新增）
 *
 * TikTok Shop 官方 Open API 薄客户端（fetch 直连，零新依赖——D5）。
 *
 * 区域端点（质疑清单 T3，CSDN 实测 + patchworks 官方文档）：
 * - ROW/Global：https://open-api.tiktokglobalshop.com（授权 https://services.tiktokshop.com/open/authorize）
 * - US：授权 https://services.tiktokshops.us/open/authorize
 * OAuth 授权码（官方 grant_type=authorization_code，token 响应键 data.access_token/data.refresh_token）。
 *
 * token 生命周期两源矛盾（24h/365d vs 90/180 天）→ 不硬编码，按响应 expires_in 通用续期
 * （质疑清单 T4 裁决：过期自动续期 + refresh 失败 → unauthorized 重新授权）。
 *
 * P1 工具集（主场景选品/订单）：订单查询/详情、商品列表/编辑、物流查询/发货。
 * 错误四要素映射：401→unauthorized / 429→throttled / 4xx 业务→platform_rejected / 5xx→network。
 */

/** TikTok Shop 区域（端点分设：global=ROW 非美市场；us=美国市场）。 */
export type TiktokRegion = 'global' | 'us'

/** TikTok Shop API 端点（区域分设；官方 + 第三方实测，质疑清单 T3）。 */
export const TIKTOK_ENDPOINTS: Record<TiktokRegion, { authorize: string; api: string }> = {
  global: {
    authorize: 'https://services.tiktokshop.com/open/authorize',
    api: 'https://open-api.tiktokglobalshop.com'
  },
  us: {
    authorize: 'https://services.tiktokshops.us/open/authorize',
    api: 'https://open-api.tiktokshops.us'
  }
}

export interface TiktokClientOptions {
  /** 区域端点（ROW 默认；US 走美国专属端点） */
  region?: TiktokRegion
  /** fetch 注入（测试可控；生产 = 全局 fetch） */
  fetchImpl?: typeof fetch
}

/** 官方 REST 路径（open-api 官方结构：/api/v2/<module>/<action>，T5 分页 ≤100）。 */
export const TIKTOK_ROUTES: Record<string, { method: string; path: string }> = {
  list_orders: { method: 'GET', path: '/api/v2/order/search' },
  get_order: { method: 'GET', path: '/api/v2/order/detail' },
  list_products: { method: 'GET', path: '/api/v2/product/list' },
  update_product: { method: 'POST', path: '/api/v2/product/edit' },
  list_logistics: { method: 'GET', path: '/api/v2/logistics/get_shipping_info' },
  update_logistics: { method: 'POST', path: '/api/v2/logistics/ship' }
}

export type TiktokTool = keyof typeof TIKTOK_ROUTES

export interface TiktokClient {
  callTool(params: { accessToken: string; shopCipher: string; tool: TiktokTool; args: Record<string, unknown> }): Promise<{ ok: boolean; data?: unknown; status?: number }>
}

/**
 * 创建 TikTok Shop API 客户端。
 * 请求语义：Bearer access token + shop_cipher 请求头（官方店铺标识），
 * 分页参数默认 page_size=100（官方 T5 分页 ≤100）。
 */
export function createTiktokClient(options: TiktokClientOptions = {}): TiktokClient {
  const region = options.region ?? 'global'
  const baseUrl = TIKTOK_ENDPOINTS[region].api
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  const callTool = async ({
    accessToken,
    shopCipher,
    tool,
    args
  }: {
    accessToken: string
    shopCipher: string
    tool: TiktokTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number }> => {
    const route = TIKTOK_ROUTES[tool]

    if (!route) {
      return { ok: false, status: 400 }
    }

    const params = new URLSearchParams()

    if (route.method === 'GET') {
      for (const [key, value] of Object.entries(args)) {
        if (value !== undefined && value !== null) {
          params.set(key, String(value))
        }
      }

      if (tool === 'list_orders' || tool === 'list_products') {
        params.set('page_size', '100')
      }
    }

    const url = `${baseUrl}${route.path}${params.size > 0 ? `?${params.toString()}` : ''}`

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tts-access-token': accessToken,
      'x-tts-shop-cipher': shopCipher
    }

    let res: Response

    try {
      res = await fetchImpl(url, {
        method: route.method,
        headers,
        body: route.method === 'POST' ? JSON.stringify(args) : undefined
      })
    } catch {
      return { ok: false, status: 0 }
    }

    const data = (await res.json().catch(() => null)) as unknown

    return { ok: res.ok, data, status: res.status }
  }

  return { callTool }
}
