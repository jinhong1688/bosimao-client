/**
 * mcp-alibaba-client.ts（E2.2 v0.4 新增）
 *
 * 阿里国际站 Alibaba.com 官方开放平台薄客户端（fetch 直连零新依赖——D5）。
 *
 * **D3 首步核准（2026-08-07 官方文档实抓，写入交付说明）**：
 * - 网关：官方海外环境 `https://api.taobao.com/router/rest`（TOP 官方《API 调用方法详解》
 *   articleId=101617；`gw.open.alibaba.com` 仅第三方来源，不采信）
 * - sign_method：`hmac-sha256`（官方三选一 hmac/md5/hmac-sha256，全文无 HMAC-SHA1）
 * - 签名：全参数 ASCII 排序（除 sign/byte[]）→ key+value 拼接 → HMAC-SHA256(secret) → hex 大写
 * - OAuth：oauth.alibaba.com/authorize 必带 sp=icbu（jaq-doc 官方 FAQ）→ taobao.top.auth.token.create 换 token
 *
 * P1 工具集（主场景：订单/Listing/客服）：商品列表/详情、订单列表/详情、询盘列表/回复。
 * 错误四要素：401/会话失效（错误码 27）→unauthorized / 429（错误码 7 App Call Limited）→throttled /
 * 4xx 业务（签名错 25/权限 11）→platform_rejected / 5xx→network。
 */

/** TOP 网关（官方海外环境；欧美跨境场景）。 */
export const ALIBABA_GATEWAY = 'https://api.taobao.com/router/rest'

export interface AlibabaClientOptions {
  gateway?: string
  fetchImpl?: typeof fetch
}

/** 工具 → TOP 方法名映射（D3 核准：商品接口 alibaba.product.* 多源；订单/询盘方法名官方未公开 → 集成终验核准，BLOCKED 记录）。 */
export const ALIBABA_METHODS: Record<string, { method: string; apiMethod: string }> = {
  list_products: { method: 'POST', apiMethod: 'alibaba.product.list' },
  get_product: { method: 'POST', apiMethod: 'alibaba.product.get' },
  list_orders: { method: 'POST', apiMethod: 'alibaba.trade.order.list' },
  get_order: { method: 'POST', apiMethod: 'alibaba.trade.order.get' },
  list_inquiries: { method: 'POST', apiMethod: 'alibaba.inquiry.list' },
  reply_inquiry: { method: 'POST', apiMethod: 'alibaba.inquiry.reply' }
}

export type AlibabaTool = keyof typeof ALIBABA_METHODS

/**
 * TOP 签名（官方算法：参数 ASCII 排序 → key+value 拼接 → HMAC-SHA256(app_secret) → hex 大写）。
 * D3 核准：sign_method=hmac-sha256（官方支持，无 HMAC-SHA1）。
 */
export async function topSignHmacSha256(params: Record<string, string>, appSecret: string): Promise<string> {
  const sorted = Object.keys(params).sort()
  const canonical = sorted.map(key => `${key}${params[key]}`).join('')

  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(appSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(canonical))

  const hex = Array.from(new Uint8Array(signature))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')

  return hex.toUpperCase()
}

export interface AlibabaClient {
  callTool(params: {
    accessToken: string
    appKey: string
    appSecret: string
    tool: AlibabaTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number }>
}

/** 创建阿里国际站客户端（TOP 签名请求层：公共参数 + sign + session）。 */
export function createAlibabaClient(options: AlibabaClientOptions = {}): AlibabaClient {
  const gateway = options.gateway ?? ALIBABA_GATEWAY
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  const callTool = async ({
    accessToken,
    appKey,
    appSecret,
    tool,
    args
  }: {
    accessToken: string
    appKey: string
    appSecret: string
    tool: AlibabaTool
    args: Record<string, unknown>
  }): Promise<{ ok: boolean; data?: unknown; status?: number }> => {
    const route = ALIBABA_METHODS[tool]

    if (!route) {
      return { ok: false, status: 400 }
    }

    // 公共参数（TOP 官方：method/app_key/session/timestamp/v/sign_method/sign；D3 核准 sign_method=hmac-sha256）
    const params: Record<string, string> = {
      method: route.apiMethod,
      app_key: appKey,
      session: accessToken,
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      v: '2.0',
      sign_method: 'hmac-sha256'
    }

    // 业务参数合并（非公共参数，参与签名）
    for (const [key, value] of Object.entries(args)) {
      if (value !== undefined && value !== null) {
        params[key] = String(value)
      }
    }

    let sign = ''

    try {
      sign = await topSignHmacSha256(params, appSecret)
    } catch {
      return { ok: false, status: 0 }
    }

    params.sign = sign

    const body = new URLSearchParams(params)
    let res: Response

    try {
      res = await fetchImpl(gateway, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body
      })
    } catch {
      return { ok: false, status: 0 }
    }

    const data = (await res.json().catch(() => null)) as unknown

    return { ok: res.ok, data, status: res.status }
  }

  return { callTool }
}
