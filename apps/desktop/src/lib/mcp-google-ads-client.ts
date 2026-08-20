/**
 * mcp-google-ads-client.ts（E2.2 v0.5 新增）
 *
 * Google Ads API 薄客户端（fetch 直连零新依赖——D5）。
 *
 * **P1 只读组（D4 裁决）**：reporting permissible use——GoogleAdsService.Search /
 * SearchStream（GAQL 查询语言），官方只读路径（ppc.land 实抓，质疑清单 G5）。
 * 写操作（campaign/预算修改）排 P2。
 *
 * **claim 收敛（调研修正 G6）**：官方 2025-10 已开源只读 Ads MCP → 不可 claim「官方无 Ads MCP」；
 * 波斯猫 claim = 成品连接器 + 本地化定位（本地加密/状态机/多平台聚合）。
 *
 * 端点：https://googleads.googleapis.com/v24/...（2026-04 v24 / 06 v24.2，ppc.land 时间线实抓）。
 * developer token：Test 立即可用（仅测试账号）/ Basic 1-3 工作日 + 2026-02 backlog /
 * brand verification pilot 加速（ads-developers.googleblog.com 官方博客实抓）。
 *
 * 错误四要素：401→unauthorized / 429→throttled（配额制 15k ops/day）/ 403 USER_PERMISSION_DENIED→
 * platform_rejected（customer_id/login-customer-id 配置错最常见）/ 网络→network。
 */

export const GOOGLE_ADS_API_VERSION = 'v24'

export interface GoogleAdsClientOptions {
  apiVersion?: string
  fetchImpl?: typeof fetch
}

/** 工具 → GoogleAdsService 路径映射（P1 只读组：GAQL Search/SearchStream）。 */
export const GOOGLE_ADS_ROUTES: Record<string, { method: string; path: string }> = {
  search_reports: { method: 'POST', path: '/googleAds:search' },
  list_campaigns: { method: 'POST', path: '/googleAds:search' },
  get_campaign_performance: { method: 'POST', path: '/googleAds:searchStream' }
}

export type GoogleAdsTool = keyof typeof GOOGLE_ADS_ROUTES

export interface GoogleAdsClient {
  callTool(params: {
    accessToken: string
    developerToken: string
    customerId: string
    loginCustomerId?: string
    tool: GoogleAdsTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number }>
}

/** 创建 Google Ads 只读客户端（Reporting permissible use；D4 只读组）。 */
export function createGoogleAdsClient(options: GoogleAdsClientOptions = {}): GoogleAdsClient {
  const apiVersion = options.apiVersion ?? GOOGLE_ADS_API_VERSION
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  const callTool = async ({
    accessToken,
    developerToken,
    customerId,
    loginCustomerId,
    tool,
    args
  }: {
    accessToken: string
    developerToken: string
    customerId: string
    loginCustomerId?: string
    tool: GoogleAdsTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number }> => {
    const route = GOOGLE_ADS_ROUTES[tool]

    if (!route) {
      return { ok: false, status: 400 }
    }

    const url = `https://googleads.googleapis.com/${apiVersion}/customers/${encodeURIComponent(customerId)}${route.path}`

    const headers: Record<string, string> = {
      Authorization: `Bearer ${accessToken}`,
      'developer-token': developerToken,
      'Content-Type': 'application/json'
    }

    if (loginCustomerId) {
      headers['login-customer-id'] = loginCustomerId
    }

    // GAQL 查询（只读；permissible use 界定——reporting 专用）
    const query = typeof args.query === 'string' ? args.query : ''
    const body = { query, pageSize: 100 }

    let res: Response

    try {
      res = await fetchImpl(url, {
        method: route.method,
        headers,
        body: JSON.stringify(body)
      })
    } catch {
      return { ok: false, status: 0 }
    }

    const data = (await res.json().catch(() => null)) as unknown

    return { ok: res.ok, data, status: res.status }
  }

  return { callTool }
}
