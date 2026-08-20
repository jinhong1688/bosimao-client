/**
 * mcp-ebay-client.ts（E2.2 v0.3 新增）
 *
 * eBay 官方 Sell/Buy API 薄客户端（fetch 直连零新依赖——D5）。
 *
 * **安全红线（任务卡 §5 + CVE-2026-27203）**：禁社区 eBay MCP server
 * （YosefHayim/ebay-mcp 环境变量注入 CVSS 8.3 无修复，cve.org 实抓）——
 * 波斯猫一律官方 Sell/Buy API 直连。
 *
 * 端点（质疑清单 E5）：
 * - Sell Fulfillment：https://api.ebay.com/sell/fulfillment/v1（订单）
 * - Sell Inventory：https://api.ebay.com/sell/inventory/v1（商品）
 * OAuth：授权码（RuName 回调）→ access token 2h + refresh 18 个月（官方 Developer Support 确认）；
 *   client_credentials 可调 Buy Browse 公共数据（探活可用）。
 *
 * 错误四要素：401→unauthorized / 429→throttled / 4xx 业务→platform_rejected / 5xx→network。
 */

/** eBay 环境（sandbox/production 端点与 scope 分离，质疑清单 E3）。 */
export type EbayEnvironment = 'sandbox' | 'production'

/** eBay 官方 API 端点（环境分设）。 */
export const EBAY_ENDPOINTS: Record<EbayEnvironment, { api: string; token: string }> = {
  sandbox: {
    api: 'https://api.sandbox.ebay.com',
    token: 'https://api.sandbox.ebay.com/identity/v1/oauth2/token'
  },
  production: {
    api: 'https://api.ebay.com',
    token: 'https://api.ebay.com/identity/v1/oauth2/token'
  }
}

/** 官方授权端点（buildAuthUrl 用；sandbox/production 分设）。 */
export const EBAY_AUTHORIZE_URLS: Record<EbayEnvironment, string> = {
  sandbox: 'https://auth.sandbox.ebay.com/oauth2/authorize',
  production: 'https://auth.ebay.com/oauth2/authorize'
}

export interface EbayClientOptions {
  environment?: EbayEnvironment
  fetchImpl?: typeof fetch
}

/** 工具 → Sell API 路径映射（官方 Sell Fulfillment/Inventory，质疑清单 E5）。 */
export const EBAY_ROUTES: Record<string, { method: string; path: string }> = {
  list_orders: { method: 'GET', path: '/sell/fulfillment/v1/order' },
  get_order: { method: 'GET', path: '/sell/fulfillment/v1/order/{orderId}' },
  list_items: { method: 'GET', path: '/sell/inventory/v1/inventory_item' },
  get_item: { method: 'GET', path: '/sell/inventory/v1/inventory_item/{sku}' },
  update_item: { method: 'PUT', path: '/sell/inventory/v1/inventory_item/{sku}' },
  list_fulfillments: { method: 'GET', path: '/sell/fulfillment/v1/order/{orderId}/shipping_fulfillments' }
}

export type EbayTool = keyof typeof EBAY_ROUTES

export interface EbayClient {
  callTool(params: { accessToken: string; tool: EbayTool; args: Record<string, unknown> }): Promise<{ ok: boolean; data?: unknown; status?: number }>
}

/** 路径参数替换：{orderId}/{sku} → args 值（编码防注入）。 */
function interpolatePath(path: string, args: Record<string, unknown>): string {
  return path.replace(/\{(orderId|sku)\}/g, (_, key: string) => {
    const value = args[key] !== undefined ? String(args[key]) : ''

    return encodeURIComponent(value)
  })
}

/** 创建 eBay Sell API 客户端（Bearer access token，官方直连）。 */
export function createEbayClient(options: EbayClientOptions = {}): EbayClient {
  const environment = options.environment ?? 'production'
  const baseUrl = EBAY_ENDPOINTS[environment].api
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  const callTool = async ({
    accessToken,
    tool,
    args
  }: {
    accessToken: string
    tool: EbayTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number }> => {
    const route = EBAY_ROUTES[tool]

    if (!route) {
      return { ok: false, status: 400 }
    }

    const url = `${baseUrl}${interpolatePath(route.path, args)}`

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json'
    }

    let res: Response

    try {
      res = await fetchImpl(url, {
        method: route.method,
        headers,
        body: route.method === 'PUT' ? JSON.stringify(args) : undefined
      })
    } catch {
      return { ok: false, status: 0 }
    }

    const data = (await res.json().catch(() => null)) as unknown

    return { ok: res.ok, data, status: res.status }
  }

  return { callTool }
}
