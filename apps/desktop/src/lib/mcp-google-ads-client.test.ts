/**
 * mcp-google-ads-client.test.ts（E2.2 v0.5 新增）
 *
 * Google Ads API 薄客户端（P1 只读组：Reporting permissible use）：
 * - GAQL Search/SearchStream（官方只读路径，G5）
 * - developer-token header + customer_id + login-customer-id（MCC 层级，G3）
 * - claim 收敛（G6）：官方 2025-10 已开源只读 Ads MCP → 不可 claim「官方无」
 */

import { describe, expect, it, vi } from 'vitest'

import { createGoogleAdsClient, GOOGLE_ADS_ROUTES } from './mcp-google-ads-client'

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

describe('createGoogleAdsClient（P1 只读：GAQL Reporting permissible use）', () => {
  it('search_reports：POST googleAds:search + Bearer + developer-token + customer_id', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { results: [] } })
    const client = createGoogleAdsClient({ fetchImpl })

    const result = await client.callTool({
      accessToken: 'ga-at-1',
      developerToken: 'dev-token',
      customerId: '123-456-7890',
      tool: 'search_reports',
      args: { query: 'SELECT campaign.id FROM campaign' }
    })

    expect(result.ok).toBe(true)
    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('googleads.googleapis.com/v24/customers/123-456-7890/googleAds:search')
    expect(init.method).toBe('POST')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer ga-at-1')
    expect(headers['developer-token']).toBe('dev-token')
    expect((JSON.parse(String(init.body)) as { query: string }).query).toBe('SELECT campaign.id FROM campaign')
  })

  it('MCC 代理：login-customer-id header 透传（质疑清单 G3）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: {} })
    const client = createGoogleAdsClient({ fetchImpl })

    await client.callTool({
      accessToken: 'at',
      developerToken: 'dt',
      customerId: '123',
      loginCustomerId: '999-888',
      tool: 'list_campaigns',
      args: {}
    })

    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    const headers = init.headers as Record<string, string>
    expect(headers['login-customer-id']).toBe('999-888')
  })

  it('get_campaign_performance：searchStream 端点', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: {} })
    const client = createGoogleAdsClient({ fetchImpl })

    await client.callTool({ accessToken: 'at', developerToken: 'dt', customerId: '123', tool: 'get_campaign_performance', args: {} })

    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    expect(String(mockFetch.mock.calls[0][0])).toContain('googleAds:searchStream')
  })

  it('非白名单工具 → status 400（不发起请求）', async () => {
    const { fetchImpl } = makeFetch({ status: 200 })
    const client = createGoogleAdsClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', developerToken: 'dt', customerId: '123', tool: 'update_campaign' as never, args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(400)
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('网络异常 → status 0（adapter 分类为 network）', async () => {
    const { fetchImpl } = makeFetch({ reject: true })
    const client = createGoogleAdsClient({ fetchImpl })

    const result = await client.callTool({ accessToken: 'at', developerToken: 'dt', customerId: '123', tool: 'search_reports', args: {} })

    expect(result.ok).toBe(false)
    expect(result.status).toBe(0)
  })

  it('工具→路径映射（P1 只读三工具）', () => {
    expect(GOOGLE_ADS_ROUTES.search_reports.path).toBe('/googleAds:search')
    expect(GOOGLE_ADS_ROUTES.list_campaigns.path).toBe('/googleAds:search')
    expect(GOOGLE_ADS_ROUTES.get_campaign_performance.path).toBe('/googleAds:searchStream')
  })
})
