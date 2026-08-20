/**
 * mcp-stripe-client.ts（E2.2 v0.5 新增）
 *
 * Stripe API 薄客户端（fetch 直连零新依赖——D5）。
 *
 * **凭据红线（官方强制）**：2024-09-30 起禁裸 secret key（sk_）——必须 Restricted API Key
 * （rk_，RAK）或 OAuth Connect（support.stripe.com 官方迁移指南实抓，质疑清单 S2）。
 * RAK 权限按资源 None/Read/Write 三档（docs.stripe.com/keys/restricted-api-keys）。
 *
 * **闭环语义（质疑清单 G5/S4）**：无授权码环节——连接 = 填 RAK + 探活 `GET /v1/balance`
 * （官方 curl 示例实抓）；401 = key 失效/删除 → unauthorized（重新填 key）。
 *
 * P1 工具集（主场景：利润/订单）：余额探活 / 收款查询（charges）/ 退款查询（refunds）/
 * 拒付查询（disputes）。test/live key 分离（sk_test/rk_test vs sk_live/rk_live）。
 */

export interface StripeClientOptions {
  fetchImpl?: typeof fetch
}

/** 工具 → Stripe API 路径映射（官方 Payments API v1；探活 = /v1/balance）。 */
export const STRIPE_ROUTES: Record<string, { method: string; path: string }> = {
  get_balance: { method: 'GET', path: '/v1/balance' },
  list_charges: { method: 'GET', path: '/v1/charges' },
  get_charge: { method: 'GET', path: '/v1/charges/{id}' },
  list_refunds: { method: 'GET', path: '/v1/refunds' },
  list_disputes: { method: 'GET', path: '/v1/disputes' }
}

export type StripeTool = keyof typeof STRIPE_ROUTES

export interface StripeClient {
  callTool(params: { apiKey: string; tool: StripeTool; args: Record<string, unknown> }): Promise<{ ok: boolean; data?: unknown; status?: number }>
}

/** 路径参数替换（{id} → args；编码防注入）。 */
function interpolatePath(path: string, args: Record<string, unknown>): string {
  return path.replace(/\{id\}/g, () => encodeURIComponent(String(args.id ?? '')))
}

/** 创建 Stripe 客户端（Basic Auth 用 RAK，禁裸 secret key）。 */
export function createStripeClient(options: StripeClientOptions = {}): StripeClient {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  const callTool = async ({
    apiKey,
    tool,
    args
  }: {
    apiKey: string
    tool: StripeTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number }> => {
    const route = STRIPE_ROUTES[tool]

    if (!route) {
      return { ok: false, status: 400 }
    }

    const url = `https://api.stripe.com${interpolatePath(route.path, args)}`
    let res: Response

    try {
      res = await fetchImpl(url, {
        method: route.method,
        headers: {
          Authorization: `Bearer ${apiKey}`
        }
      })
    } catch {
      return { ok: false, status: 0 }
    }

    const data = (await res.json().catch(() => null)) as unknown

    return { ok: res.ok, data, status: res.status }
  }

  return { callTool }
}
