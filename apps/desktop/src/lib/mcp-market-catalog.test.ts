/**
 * mcp-market-catalog.test.ts（E2.4 v0.1 新增）
 *
 * 契约（任务卡 T02-E2.4 §4-C 目录数据 MUST）：
 * - MCP_CATALOG_ITEMS 25 项逐项断言（id 唯一/来源 URL 非空/transport 合法/securityTier 合法）
 * - 与竞标报告 L3 明细一致性抽查（E2.4-MCP电商生态竞标报告-2026-08-08.md §5）
 *
 * 一致性口径（竞标报告 §5 + 需求面分报告 §二 L3 明细）：
 * - 官方 22：电商 6 / 广告 4 / 营销邮件CRM 3 / 客服 2 / 物流 2 / 支付 2 / 财务 1 / 数据 2
 * - 社区合格 3：Etsy（aserper）/ Odoo（ivnvxd）/ NetSuite（dsvantien）
 * - 被 R1-R6 过滤项禁入目录：YosefHayim/ebay-mcp（CVE-2026-27203）、GeLi2001/shopify-mcp 等
 */

import { afterEach, describe, expect, it } from 'vitest'

import { isValidIconSource } from './mcp-connector-registry'
import {
  filterMcpCatalog,
  getMcpCatalogItem,
  isMarketItemInstalled,
  loadInstalledMarketItems,
  markMarketItemInstalled,
  MCP_CATALOG_ITEMS,
  mcpCatalogStats,
  validateMcpCatalog,
  validateMcpCatalogItem
} from './mcp-market-catalog'

describe('MCP 市场目录数据（E2.4 v0.1，首批 25 项）', () => {
  it('25 项逐项断言：id 唯一 + sourceUrl 非空 + transport 合法 + securityTier 合法', () => {
    expect(MCP_CATALOG_ITEMS).toHaveLength(25)

    // 全量校验（id 唯一 + 每项 schema 合法）
    expect(validateMcpCatalog(MCP_CATALOG_ITEMS)).toBe(true)

    // 逐项断言关键字段（契约 §3.1 机器可校验红线）
    for (const item of MCP_CATALOG_ITEMS) {
      expect(item.id.length, `${item.id} id 非空`).toBeGreaterThan(0)
      expect(item.name.length, `${item.id} name 非空`).toBeGreaterThan(0)
      expect(item.sourceUrl.length, `${item.id} sourceUrl 非空（可回查）`).toBeGreaterThan(0)
      expect(item.sourceUrl.startsWith('http'), `${item.id} sourceUrl 为 http(s)`).toBe(true)
      expect(['stdio', 'http', 'sse']).toContain(item.transport)
      expect(['L0', 'L1', 'L2', 'L3']).toContain(item.securityTier)
      expect(['oauth', 'apikey', 'none']).toContain(item.authType)
      expect(item.toolsInclude.length, `${item.id} toolsInclude 白名单非空`).toBeGreaterThan(0)
      expect(item.toolsInclude.every(t => t.length > 0), `${item.id} 工具名非空`).toBe(true)
      expect(item.license.length, `${item.id} license 非空`).toBeGreaterThan(0)
      // iconSource 复用三态（simple-icons/official/monogram）结构合法
      expect(isValidIconSource(item.iconSource), `${item.id} iconSource 三态合法`).toBe(true)
    }
  })

  it('id 集合唯一（无重复 id；getMcpCatalogItem 按 id 可回查）', () => {
    const ids = MCP_CATALOG_ITEMS.map(item => item.id)
    expect(new Set(ids).size).toBe(25)

    // 抽查几个 id 可回查
    for (const id of ['stripe', 'shopify', 'etsy', 'odoo', 'netsuite', 'amazon-ads']) {
      expect(getMcpCatalogItem(id)?.id).toBe(id)
    }

    expect(getMcpCatalogItem('not-exist')).toBeNull()
  })

  it('validateMcpCatalogItem 拒绝非法项（缺 sourceUrl / 非法 transport / 非法 tier）', () => {
    const valid = MCP_CATALOG_ITEMS[0]
    expect(validateMcpCatalogItem(valid)).toBe(true)

    expect(validateMcpCatalogItem({ ...valid, sourceUrl: '' })).toBe(false)
    expect(validateMcpCatalogItem({ ...valid, sourceUrl: 'ftp://x' })).toBe(false)
    expect(validateMcpCatalogItem({ ...valid, transport: 'websocket' })).toBe(false)
    expect(validateMcpCatalogItem({ ...valid, securityTier: 'L9' })).toBe(false)
    expect(validateMcpCatalogItem({ ...valid, toolsInclude: [] })).toBe(false)
    expect(validateMcpCatalogItem({ ...valid, id: 'Bad ID!' })).toBe(false)
    expect(validateMcpCatalogItem(null)).toBe(false)
    expect(validateMcpCatalogItem({})).toBe(false)
  })
})

describe('与竞标报告 L3 明细一致性抽查（≥5 项）', () => {
  it('官方 22 + 社区 3 = 25（竞标报告 §5 L3 口径）', () => {
    const stats = mcpCatalogStats()
    expect(stats.total).toBe(25)
    expect(stats.official).toBe(22)
    expect(stats.community).toBe(3)
  })

  it('官方 22 分类构成：电商 6 / 广告 4 / 营销 3 / 客服 2 / 物流 2 / 支付 2 / 财务 1 / 数据 2', () => {
    // 官方 22 口径（需求面 L3 明细分类表；社区 3 项 Etsy→ecommerce、Odoo/NetSuite→finance 不在官方构成内）
    const stats = mcpCatalogStats(MCP_CATALOG_ITEMS.filter(item => item.source === 'official'))
    expect(stats.total).toBe(22)
    expect(stats.byCategory).toEqual({
      ecommerce: 6,
      ads: 4,
      marketing: 3,
      support: 2,
      logistics: 2,
      payment: 2,
      finance: 1,
      data: 2
    })
  })

  it('抽查 5+ 项 sourceUrl 与竞标报告来源列一致（技术面 §1 盘点表 URL）', () => {
    // 抽查项与竞标报告来源 URL 前缀一一对应（可回查）
    const expected: Record<string, string> = {
      stripe: 'https://docs.stripe.com/mcp',
      paypal: 'https://developer.paypal.com/ai-tools/toolkit',
      klaviyo: 'https://developers.klaviyo.com',
      hubspot: 'https://developers.hubspot.com/mcp',
      ebay: 'https://github.com/eBay/npm-public-api-mcp',
      shopify: 'https://shopify.dev',
      etsy: 'https://github.com/aserper/etsy-mcp',
      odoo: 'https://github.com/ivnvxd/mcp-server-odoo',
      netsuite: 'https://github.com/dsvantien/netsuite-mcp-server'
    }

    for (const [id, urlPrefix] of Object.entries(expected)) {
      const item = getMcpCatalogItem(id)
      expect(item, `目录含 ${id}`).not.toBeNull()
      expect(item!.sourceUrl.startsWith(urlPrefix), `${id} sourceUrl=${item!.sourceUrl} 以 ${urlPrefix} 开头`).toBe(true)

      // 官方/社区标注与竞标报告一致
      if (id === 'etsy' || id === 'odoo' || id === 'netsuite') {
        expect(item!.source).toBe('community')
      } else {
        expect(item!.source).toBe('official')
      }
    }
  })

  it('社区合格 3 项 = Etsy/Odoo/NetSuite，且均 L2（只读默认分级）', () => {
    const community = MCP_CATALOG_ITEMS.filter(item => item.source === 'community')
    expect(community.map(item => item.id).sort()).toEqual(['etsy', 'netsuite', 'odoo'])
    expect(community.every(item => item.securityTier === 'L2')).toBe(true)
  })

  it('被 R1-R6 过滤项禁入目录（CVE 社区 eBay / Shopify 社区 / 未证实 ShipStation）', () => {
    const ids = MCP_CATALOG_ITEMS.map(item => item.id)
    // YosefHayim/ebay-mcp（CVE-2026-27203 未修补，R5 不达标）
    // GeLi2001/shopify-mcp（R1 官方优先 + 社区质量风险）
    // ShipStation/17TRACK/Easyship 待核验——其中 Easyship 需求面已实证官方 → 在目录
    expect(ids).not.toContain('ebay-mcp-community')
    expect(ids).not.toContain('shopify-mcp-community')
    // 目录内 ebay 项必须为官方 npm-public-api-mcp（非 CVE 社区版）
    expect(getMcpCatalogItem('ebay')?.sourceUrl).toContain('github.com/eBay/npm-public-api-mcp')
  })

  it('安全分级分布：L0 官方远程 19 / L1 官方 stdio 3 / L2 社区 3 / L3 手工 0（技术面 §4.3）', () => {
    const stats = mcpCatalogStats()
    expect(stats.byTier).toEqual({ L0: 19, L1: 3, L2: 3, L3: 0 })
    // L1 = 官方 stdio/自托管：WooCommerce / Google Ads / eBay
    const l1 = MCP_CATALOG_ITEMS.filter(item => item.securityTier === 'L1').map(item => item.id).sort()
    expect(l1).toEqual(['ebay', 'google-ads', 'woocommerce'])
  })
})

describe('搜索过滤（市场区块客户端过滤）', () => {
  it('空查询返回全量 25 项', () => {
    expect(filterMcpCatalog('')).toHaveLength(25)
    expect(filterMcpCatalog('   ')).toHaveLength(25)
  })

  it('按名称关键字过滤（stripe → 1 项）', () => {
    const result = filterMcpCatalog('stripe')
    expect(result.map(item => item.id)).toEqual(['stripe'])
  })

  it('按 id 关键字过滤（ads → 广告 4 项）', () => {
    const result = filterMcpCatalog('ads')
    expect(result.map(item => item.id).sort()).toEqual(['amazon-ads', 'google-ads', 'meta-ads', 'tiktok-ads'])
  })

  it('大小写不敏感（PAYPAL / Paypal）', () => {
    expect(filterMcpCatalog('PAYPAL').map(item => item.id)).toEqual(['paypal'])
    expect(filterMcpCatalog('paypal').map(item => item.id)).toEqual(['paypal'])
  })

  it('分类关键字过滤（logistics → Shippo + Easyship）', () => {
    const result = filterMcpCatalog('logistics')
    expect(result.map(item => item.id).sort()).toEqual(['easyship', 'shippo'])
  })

  it('无命中返回空数组', () => {
    expect(filterMcpCatalog('不存在的工具xyz')).toEqual([])
  })
})

describe('安装状态持久化（E2.4 v0.3，mock 闭环——localStorage 复用 SkillBinding store 模式）', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('默认无已安装项；markMarketItemInstalled 后持久化并可读回', () => {
    expect(loadInstalledMarketItems()).toEqual([])

    const next = markMarketItemInstalled('stripe')
    expect(next).toEqual(['stripe'])
    expect(isMarketItemInstalled('stripe')).toBe(true)
    expect(loadInstalledMarketItems()).toEqual(['stripe'])
  })

  it('重复标记幂等（不产生重复 id）', () => {
    markMarketItemInstalled('stripe')
    const next = markMarketItemInstalled('stripe')

    expect(next).toEqual(['stripe'])
    expect(loadInstalledMarketItems()).toEqual(['stripe'])
  })

  it('按目录顺序稳定返回（安装顺序不改变目录序）', () => {
    markMarketItemInstalled('etsy')
    markMarketItemInstalled('shopify')

    expect(loadInstalledMarketItems()).toEqual(['shopify', 'etsy'])
  })

  it('目录外 id 被拒绝（脏数据防御；越界 id 不写入已安装列表）', () => {
    expect(markMarketItemInstalled('not-in-catalog')).toEqual([])
    expect(isMarketItemInstalled('not-in-catalog')).toBe(false)
  })

  it('localStorage 脏数据（非数组/非法 id）读取容错为空', () => {
    localStorage.setItem('bosimao:mcp-market:installed', JSON.stringify({ bad: true }))
    expect(loadInstalledMarketItems()).toEqual([])

    localStorage.setItem('bosimao:mcp-market:installed', JSON.stringify(['stripe', 'evil-id']))
    // 仅保留目录内真实存在的 id
    expect(loadInstalledMarketItems()).toEqual(['stripe'])
  })
})
