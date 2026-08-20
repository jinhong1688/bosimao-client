/**
 * mcp-market-card.test.tsx（E2.4 v0.2 新增）
 *
 * 契约（任务卡 T02-E2.4 §4-B）：市场卡片 = 图标/名称/官方社区标注/来源链接/
 * 授权形态/安全分级/安装按钮。
 */

import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { McpCatalogItem } from '@/lib/mcp-market-catalog'
import { MCP_CATALOG_ITEMS } from '@/lib/mcp-market-catalog'

import { authCopy, McpMarketCard, type McpMarketCardI18n, tierCopy } from './mcp-market-card'

const zhI18n: McpMarketCardI18n = {
  official: '官方',
  community: '社区',
  installed: '已安装',
  install: '安装',
  authorizing: '授权中…',
  source: '查看来源',
  authOauth: '账号授权',
  authApikey: 'API 密钥',
  authNone: '无需授权',
  tierL0: '官方全门',
  tierL1: '官方本地',
  tierL2: '社区只读',
  tierL3: '手工接入',
  category: {
    ecommerce: '电商',
    ads: '广告',
    marketing: '营销',
    support: '客服',
    logistics: '物流',
    payment: '支付',
    finance: '财务',
    data: '数据'
  }
}

function itemOf(id: string): McpCatalogItem {
  const item = MCP_CATALOG_ITEMS.find(i => i.id === id)

  if (!item) {
    throw new Error(`catalog item not found: ${id}`)
  }

  return item
}

describe('McpMarketCard（E2.4 v0.2 市场卡片）', () => {
  it('官方项：名称 + 官方徽标 + 来源链接 + 安装按钮渲染', () => {
    const onInstall = vi.fn()
    render(<McpMarketCard i18n={zhI18n} installed={false} item={itemOf('stripe')} onInstall={onInstall} />)

    expect(screen.getByText('Stripe')).toBeTruthy()
    expect(screen.getByText('官方')).toBeTruthy()
    expect(screen.getByText('查看来源')).toBeTruthy()
    expect(screen.getByText('安装')).toBeTruthy()

    // 来源链接可回查（href = sourceUrl，catalog 数据为准）
    const link = screen.getByRole('link') as HTMLAnchorElement
    expect(link.href).toBe('https://docs.stripe.com/mcp')
    // 分类/授权/安全分级 chip
    expect(screen.getByText('支付')).toBeTruthy()
    expect(screen.getByText('API 密钥')).toBeTruthy()
    expect(screen.getByText('官方全门')).toBeTruthy()
  })

  it('社区项：社区徽标 + L2 只读分级标注', () => {
    render(<McpMarketCard i18n={zhI18n} installed={false} item={itemOf('etsy')} onInstall={vi.fn()} />)

    expect(screen.getByText('Etsy')).toBeTruthy()
    expect(screen.getByText('社区')).toBeTruthy()
    expect(screen.getByText('社区只读')).toBeTruthy()
    // 社区项有来源链接（可回查 GitHub）
    const link = screen.getByRole('link') as HTMLAnchorElement
    expect(link.href).toContain('github.com/aserper/etsy-mcp')
  })

  it('已安装态：显示「已安装」徽标，无安装按钮', () => {
    render(<McpMarketCard i18n={zhI18n} installed item={itemOf('shopify')} onInstall={vi.fn()} />)

    expect(screen.getByText('已安装')).toBeTruthy()
    expect(screen.queryByText('安装')).toBeNull()
  })

  it('授权中：安装按钮 disabled + 「授权中…」文案', () => {
    const onInstall = vi.fn()
    render(<McpMarketCard authorizing i18n={zhI18n} installed={false} item={itemOf('paypal')} onInstall={onInstall} />)

    const button = screen.getByRole('button') as HTMLButtonElement
    expect(button.textContent).toBe('授权中…')
    expect(button.disabled).toBe(true)

    fireEvent.click(button)
    expect(onInstall).not.toHaveBeenCalled()
  })

  it('点安装上抛目录项 id', () => {
    const onInstall = vi.fn()
    render(<McpMarketCard i18n={zhI18n} installed={false} item={itemOf('klaviyo')} onInstall={onInstall} />)

    fireEvent.click(screen.getByRole('button'))
    expect(onInstall).toHaveBeenCalledWith('klaviyo')
  })

  it('T-FIX-001 安装失败文案：error 有值 → role=alert 行渲染（诚实报错）', () => {
    render(
      <McpMarketCard
        error="连接失败：服务无响应，请检查配置后重试"
        i18n={zhI18n}
        installed={false}
        item={itemOf('stripe')}
        onInstall={vi.fn()}
      />
    )

    expect(screen.getByRole('alert').textContent).toContain('连接失败：服务无响应')
  })

  it('T-FIX-001 error 无值：不渲染 alert 行', () => {
    const { container } = render(
      <McpMarketCard i18n={zhI18n} installed={false} item={itemOf('stripe')} onInstall={vi.fn()} />
    )

    expect(container.querySelector('.e2-mcp-market__error')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('card data 属性：data-id + data-source（机器可断言官方/社区）', () => {
    const { container } = render(<McpMarketCard i18n={zhI18n} installed={false} item={itemOf('odoo')} onInstall={vi.fn()} />)
    const card = container.querySelector('.e2-mcp-market__card') as HTMLElement
    expect(card.dataset.id).toBe('odoo')
    expect(card.dataset.source).toBe('community')
  })
})

describe('tierCopy / authCopy 人话化映射', () => {
  it('tier L0-L3 映射', () => {
    expect(tierCopy('L0', zhI18n)).toBe('官方全门')
    expect(tierCopy('L1', zhI18n)).toBe('官方本地')
    expect(tierCopy('L2', zhI18n)).toBe('社区只读')
    expect(tierCopy('L3', zhI18n)).toBe('手工接入')
    expect(tierCopy('X9', zhI18n)).toBe('X9')
  })

  it('authType oauth/apikey/none 映射', () => {
    expect(authCopy('oauth', zhI18n)).toBe('账号授权')
    expect(authCopy('apikey', zhI18n)).toBe('API 密钥')
    expect(authCopy('none', zhI18n)).toBe('无需授权')
    expect(authCopy('weird', zhI18n)).toBe('weird')
  })
})
