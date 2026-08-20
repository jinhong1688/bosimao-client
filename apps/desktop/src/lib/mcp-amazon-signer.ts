/**
 * mcp-amazon-signer.ts（E2.1 新增）
 *
 * SP-API SigV4 签名器（AWS 官方签名实现 @smithy/signature-v4，Apache-2.0）。
 * R6 裁决：SigV4 走官方 SDK，禁自写签名算法。本文件是唯一 import @smithy 的模块；
 * 测试用依赖注入的 mock signer（见 mcp-platform-adapter），本文件由生产构建收集。
 *
 * SP-API 请求签名语义：
 * - service = 'sellingspartnerapi'，region = SP-API 区域（na/eu/fe）
 * - 凭据 = AWS IAM 角色（accessKeyId/secretAccessKey/sessionToken），来自 SP-API 开发者账号
 * - SHA-256 用 WebCrypto 实现（避免额外 sha256 依赖，crypto.subtle 在 Electron renderer 可用）
 */

import { SignatureV4 } from '@smithy/signature-v4'

import type { AmazonSigner } from './mcp-platform-adapter'

/**
 * SHA-256 HashConstructor（@smithy 接口：new() → { update, digest }）。
 * 用 WebCrypto 实现，满足 SignatureV4 的异步 digest 契约，避免引入 @smithy/sha256-js。
 */
class WebCryptoSha256 {
  private chunks: Uint8Array[] = []
  private static readonly encoder = new TextEncoder()

  update(data: Uint8Array | string): void {
    this.chunks.push(typeof data === 'string' ? WebCryptoSha256.encoder.encode(data) : data)
  }

  async digest(): Promise<Uint8Array> {
    const total = this.chunks.reduce((n, c) => n + c.byteLength, 0)
    const merged = new Uint8Array(total)
    let offset = 0

    for (const chunk of this.chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }

    return new Uint8Array(await crypto.subtle.digest('SHA-256', merged))
  }
}

export interface SmithyAmazonSignerOptions {
  region: 'na' | 'eu' | 'fe'
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
}

/**
 * 创建 SP-API SigV4 签名器（@smithy/signature-v4 官方实现）。
 * 失败（缺凭据/签名异常）直接抛错，由 adapter 捕获映射为 network。
 */
export function createSmithyAmazonSigner(options: SmithyAmazonSignerOptions): AmazonSigner {
  const signer = new SignatureV4({
    region: options.region,
    service: 'sellingspartnerapi',
    sha256: WebCryptoSha256,
    credentials: {
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
      sessionToken: options.sessionToken
    }
  })

  return {
    signRequest: async ({ method, url, headers, body }): Promise<Record<string, string>> => {
      const parsed = new URL(url)

      const signed = await signer.sign({
        method,
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        path: parsed.pathname,
        query: Object.fromEntries(parsed.searchParams.entries()),
        headers,
        body: body ? new TextEncoder().encode(body) : undefined
      })

      return signed.headers
    }
  }
}
