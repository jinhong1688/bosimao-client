/**
 * connector-i18n.test.ts（E2.1 v0.5 新增）
 *
 * en 全量核验：zh ↔ en connector 键区**键集合完全对称**（零英文残缺 / 零键缺失）。
 * - 深度键集合一致（含函数键 badge.connected / skill.itemAria）
 * - scene.platform 覆盖全部 6 已接入平台
 * - scene.upcoming 覆盖全部 6 未接平台（灰占位）
 * - scene.sceneNames 覆盖全部 5 跨境场景（场景包）
 * - en 所有 connector 值为非空字符串（含函数返回值非空）
 */

import { describe, expect, it } from 'vitest'

import { CROSS_BORDER_SCENES, UPCOMING_PLATFORMS } from '@/lib/mcp-connector-registry'

import { en } from './en'
import { zh } from './zh'

/** 深度收集对象键路径（函数键也计入：badge.connected 等）。 */
function collectKeys(obj: unknown, prefix = ''): string[] {
  if (!obj || typeof obj !== 'object') {
    return []
  }

  return Object.entries(obj).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key

    return typeof value === 'function' ? [path] : [path, ...collectKeys(value, path)]
  })
}

/** 递归断言两对象键结构一致（用于键集合比较）。 */
function assertSameKeySet(a: unknown, b: unknown, label: string): void {
  const keysA = collectKeys(a).sort()
  const keysB = collectKeys(b).sort()
  expect(keysA, `${label}：zh 键集合`).toEqual(keysB)
}

/** 非空校验：字符串非空，函数返回非空。 */
function assertValuesNonEmpty(locale: unknown, label: string): void {
  if (!locale || typeof locale !== 'object') {
    return
  }

  for (const [key, value] of Object.entries(locale)) {
    if (typeof value === 'string') {
      expect(value.trim().length, `${label}.${key} 非空`).toBeGreaterThan(0)
    } else if (typeof value === 'function') {
      expect(String(value('测试/Test')).trim().length, `${label}.${key}() 返回非空`).toBeGreaterThan(0)
    } else if (value && typeof value === 'object') {
      assertValuesNonEmpty(value, `${label}.${key}`)
    }
  }
}

describe('connector i18n：zh ↔ en 键集合完全对称（E2.1 v0.5 en 全量核验）', () => {
  it('connector 命名空间键集合一致（含函数键 badge.connected / skill.itemAria）', () => {
    assertSameKeySet(zh.connector, en.connector, 'connector')
  })

  it('scene.platform 键集合一致且覆盖全部 6 已接入平台', () => {
    expect(Object.keys(zh.connector?.scene?.platform ?? {})).toEqual(
      Object.keys(en.connector?.scene?.platform ?? {})
    )
    expect(Object.keys(zh.connector?.scene?.platform ?? {})).toEqual(
      expect.arrayContaining(['pdd', 'taobao', 'dingtalk', 'wecom', 'amazon', 'shopify'])
    )
  })

  it('scene.upcoming 键集合一致且覆盖全部 6 未接平台（灰占位）', () => {
    expect(Object.keys(zh.connector?.scene?.upcoming ?? {})).toEqual(
      Object.keys(en.connector?.scene?.upcoming ?? {})
    )
    expect(Object.keys(zh.connector?.scene?.upcoming ?? {})).toEqual(
      expect.arrayContaining([...UPCOMING_PLATFORMS])
    )
  })

  it('scene.sceneNames 键集合一致且覆盖全部 5 跨境场景（场景包）', () => {
    expect(Object.keys(zh.connector?.scene?.sceneNames ?? {})).toEqual(
      Object.keys(en.connector?.scene?.sceneNames ?? {})
    )
    expect(Object.keys(zh.connector?.scene?.sceneNames ?? {})).toEqual(
      expect.arrayContaining([...CROSS_BORDER_SCENES])
    )
  })

  it('zh/en connector 值均非空（零残缺；含函数返回非空）', () => {
    assertValuesNonEmpty(zh.connector, 'zh.connector')
    assertValuesNonEmpty(en.connector, 'en.connector')
  })

  // ── E2.4 v0.2：MCP 市场键区对称锁定 ─────────────────────────────────────
  it('market 键区 zh↔en 键集合一致（含函数键 availableCount/toolsCount）', () => {
    assertSameKeySet(zh.connector?.market, en.connector?.market, 'connector.market')
  })

  it('market.category 键集合一致且覆盖 8 个展示分类（电商/广告/营销/客服/物流/支付/财务/数据）', () => {
    expect(Object.keys(zh.connector?.market?.category ?? {})).toEqual(
      Object.keys(en.connector?.market?.category ?? {})
    )
    expect(Object.keys(zh.connector?.market?.category ?? {})).toEqual(
      expect.arrayContaining(['ecommerce', 'ads', 'marketing', 'support', 'logistics', 'payment', 'finance', 'data'])
    )
  })

  it('market 关键文案键存在（浏览/搜索/安装/已安装/授权中/来源/官方/社区/即将接入语义）', () => {
    // connector/market 键位可选（键存在性由下述断言锁死；非空文案由 assertValuesNonEmpty 覆盖）
    const zhMarket: Record<string, unknown> = zh.connector?.market ?? {}
    const enMarket: Record<string, unknown> = en.connector?.market ?? {}

    // 键位存在性（文案非空已由 assertValuesNonEmpty 覆盖）
    for (const key of [
      'title',
      'searchPlaceholder',
      'install',
      'installed',
      'authorizing',
      'source',
      'official',
      'community',
      'emptySearch',
      'safetyCredential',
      'safetyShopData',
      'safetyToolScope'
    ]) {
      expect(key in zhMarket, `zh.market.${key}`).toBe(true)
      expect(key in enMarket, `en.market.${key}`).toBe(true)
    }
  })

  it('market 话术分层三区：凭证本地加密 / 店铺数据本地 / 工具数据在授权范围（质疑 #7 落地）', () => {
    // zh：三区话术互不相同（禁「数据不上传」包打天下）
    const zhMarket = zh.connector?.market as unknown as { safetyCredential: string; safetyShopData: string; safetyToolScope: string }
    const zhCopy = [zhMarket.safetyCredential, zhMarket.safetyShopData, zhMarket.safetyToolScope]
    expect(new Set(zhCopy).size).toBe(3)
    expect(zhMarket.safetyCredential).toContain('本地加密')
    expect(zhMarket.safetyToolScope).toContain('授权')
    // en 同样三分
    const enCopy = [en.connector?.market?.safetyCredential, en.connector?.market?.safetyShopData, en.connector?.market?.safetyToolScope]
    expect(new Set(enCopy).size).toBe(3)
  })
})
