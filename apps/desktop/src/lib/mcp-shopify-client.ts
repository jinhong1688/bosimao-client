/**
 * mcp-shopify-client.ts（E2.1 新增）
 *
 * Shopify Admin GraphQL 执行器（官方库 @shopify/admin-api-client，MIT，D1 已批）。
 * R3/D4：授权双路径（code 兜底 + 标准 OAuth）由 createShopifyTokenExchanger 承载，
 * 本文件只管 API 调用（X-Shopify-Access-Token header 由官方库自动附带）。
 *
 * 本文件是唯一 import @shopify/admin-api-client 的模块；adapter 核心逻辑经
 * ShopifyGraphqlExecutor 依赖注入（见 mcp-platform-adapter），测试用 mock executor。
 *
 * 官方库 API（实读 node_modules 类型，v1.1.2）：
 *   createAdminApiClient({ storeDomain, apiVersion, accessToken, customFetchApi?, ... })
 *     → AdminApiClient.request(query, { variables }) → ClientResponse<{ data?, errors? }>
 */

import { createAdminApiClient } from '@shopify/admin-api-client'

import type { ShopifyGraphqlExecutor, ShopifyGraphqlResponse } from './mcp-platform-adapter'

export interface ShopifyAdminExecutorOptions {
  /** 店铺域名（xxx.myshopify.com，只认原始 ID） */
  storeDomain: string
  /** OAuth access token（长期有效；由 TokenExchanger 兑换，经 secrets 桥安全存储） */
  accessToken: string
  /** Admin API 版本（2026-07 版，与 shopify.dev 文档一致） */
  apiVersion?: string
  /** fetch 注入（测试可控；生产 = 官方库默认 fetch） */
  fetchImpl?: typeof fetch
}

/** 创建 Shopify Admin GraphQL 执行器（官方库直用，无自研封装逻辑）。 */
export function createShopifyAdminExecutor(options: ShopifyAdminExecutorOptions): ShopifyGraphqlExecutor {
  const client = createAdminApiClient({
    storeDomain: options.storeDomain,
    apiVersion: options.apiVersion ?? '2026-07',
    accessToken: options.accessToken,
    customFetchApi: options.fetchImpl as never
  })

  return {
    request: async (query, variables): Promise<ShopifyGraphqlResponse> => {
      const res = await client.request(query, { variables })

      return res as ShopifyGraphqlResponse
    }
  }
}
