/**
 * mcp-paypal-client.ts（E2.2 v0.6 新增）
 *
 * PayPal API 薄客户端（fetch 直连零新依赖——D5）。
 *
 * **形态 B（任务卡 §3.5）**：OAuth2 client_credentials——client_id/secret → Bearer token，
 * 免用户授权（填凭据 + 探活闭环）。expires_in=31668≈8.8h（官方响应实例实抓，P3）→
 * **不硬编码**，按官方响应 expires_in 动态续期。
 *
 * 端点（官方）：token = https://api-m.paypal.com/v1/oauth2/token（sandbox 同流程不同域名）；
 * Orders v2 = https://api-m.paypal.com/v2/checkout/orders；Payments v2 = capture/refund。
 *
 * 探活端点：GET /v2/checkout/orders（B 方案建议，实施期核准——交付说明 BLOCKED 记录）。
 * 生产需 PayPal Business 账户（官方 get-started 实抓，P6）。
 *
 * 错误四要素：401→unauthorized / 429→throttled（官方 rate limits）/ 业务码
 * INSTRUMENT_DECLINED 等→platform_rejected / 网络→network。
 */

export type PaypalEnvironment = 'sandbox' | 'production'

export const PAYPAL_ENDPOINTS: Record<PaypalEnvironment, { api: string; token: string }> = {
  sandbox: {
    api: 'https://api-m.sandbox.paypal.com',
    token: 'https://api-m.sandbox.paypal.com/v1/oauth2/token'
  },
  production: {
    api: 'https://api-m.paypal.com',
    token: 'https://api-m.paypal.com/v1/oauth2/token'
  }
}

export interface PaypalClientOptions {
  environment?: PaypalEnvironment
  fetchImpl?: typeof fetch
}

/** 工具 → Orders v2 / Payments v2 路径映射（官方 API，P4）。 */
export const PAYPAL_ROUTES: Record<string, { method: string; path: string }> = {
  list_orders: { method: 'GET', path: '/v2/checkout/orders' },
  get_order: { method: 'GET', path: '/v2/checkout/orders/{orderId}' },
  capture_order: { method: 'POST', path: '/v2/checkout/orders/{orderId}/capture' },
  refund_payment: { method: 'POST', path: '/v2/payments/captures/{captureId}/refund' },
  list_disputes: { method: 'GET', path: '/v1/customer/disputes' }
}

export type PaypalTool = keyof typeof PAYPAL_ROUTES

export interface PaypalClient {
  /** client_credentials 取 token（expires_in 动态续期，不硬编码 8.8h）。 */
  getToken(params: { clientId: string; clientSecret: string }): Promise<{ accessToken: string; expiresAt: number }>
  callTool(params: { accessToken: string; tool: PaypalTool; args: Record<string, unknown> }): Promise<{ ok: boolean; data?: unknown; status?: number }>
}

/** 路径参数替换（{orderId}/{captureId} → args；编码防注入）。 */
function interpolatePath(path: string, args: Record<string, unknown>): string {
  return path.replace(/\{(orderId|captureId)\}/g, (_, key: string) => {
    const value = args[key] !== undefined ? String(args[key]) : ''

    return encodeURIComponent(value)
  })
}

/** 创建 PayPal 客户端（client_credentials 认证 + Orders v2/Payments v2 直连）。 */
export function createPaypalClient(options: PaypalClientOptions = {}): PaypalClient {
  const environment = options.environment ?? 'production'
  const baseUrl = PAYPAL_ENDPOINTS[environment].api
  const tokenUrl = PAYPAL_ENDPOINTS[environment].token
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  const getToken = async ({
    clientId,
    clientSecret
  }: {
    clientId: string
    clientSecret: string
  }): Promise<{ accessToken: string; expiresAt: number }> => {
    const body = new URLSearchParams({ grant_type: 'client_credentials' })

    const res = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}`
      },
      body
    })

    if (!res.ok) {
      throw new Error(`PayPal token 获取失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as { access_token?: string; expires_in?: number }

    if (!json.access_token) {
      throw new Error('PayPal token 获取失败：响应缺少 access_token')
    }

    return { accessToken: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 31668) * 1000 }
  }

  const callTool = async ({
    accessToken,
    tool,
    args
  }: {
    accessToken: string
    tool: PaypalTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number }> => {
    const route = PAYPAL_ROUTES[tool]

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
        body: route.method === 'POST' ? JSON.stringify(args) : undefined
      })
    } catch {
      return { ok: false, status: 0 }
    }

    const data = (await res.json().catch(() => null)) as unknown

    return { ok: res.ok, data, status: res.status }
  }

  return { getToken, callTool }
}
