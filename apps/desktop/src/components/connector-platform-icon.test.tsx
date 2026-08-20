/**
 * connector-platform-icon.test.tsx（E2.2 v0.1 新增）
 *
 * PlatformIcon 渲染断言（AC B-3/B-4 代码级）：
 * - simple-icons：Simple Icons 组件字形渲染（svg 存在，非字母文本）
 * - official：官方资源 <img>（platformIconPath 垫片路径）
 * - monogram：受控降级字母（iconSource.reason 已标注，aria-hidden）
 * - 静态映射表命名导入（禁动态 import）；禁子路径导入（实测 ERR_MODULE_NOT_FOUND）
 */

import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { PlatformIcon, SIMPLE_ICON_COMPONENTS } from './connector-platform-icon'

describe('PlatformIcon（E2.2 v0.1：Simple Icons 官方字形优先）', () => {
  it('simple-icons：Simple Icons 组件字形渲染（svg 节点存在，非字母文本）', () => {
    const { container } = render(
      <PlatformIcon
        iconSource={{ source: 'simple-icons', name: 'SiShopify', version: '13.11.1', license: 'CC0-1.0', ref: '@icons-pack/react-simple-icons@13.11.1' }}
        platform="shopify"
      />
    )

    const icon = container.querySelector('.e2-shop-scene__icon')
    expect(icon).toBeTruthy()
    expect(icon?.getAttribute('data-platform')).toBe('shopify')
    expect(icon?.querySelector('svg')).toBeTruthy()
    expect(icon?.textContent?.trim() ?? '').not.toMatch(/^[A-Z]$/) // 非字母文本
  })

  it('simple-icons：data-connected 透传（点亮态）', () => {
    const { container } = render(
      <PlatformIcon
        connected
        iconSource={{ source: 'simple-icons', name: 'SiEbay', version: '13.11.1', license: 'CC0-1.0', ref: '@icons-pack/react-simple-icons@13.11.1' }}
        platform="ebay"
      />
    )

    const icon = container.querySelector('.e2-shop-scene__icon')
    expect(icon?.getAttribute('data-connected')).toBe('true')
    expect(icon?.querySelector('svg')).toBeTruthy()
  })

  it('official：官方资源 <img> 渲染（platformIconPath 垫片路径）', () => {
    const { container } = render(
      <PlatformIcon
        iconSource={{ source: 'official', name: 'dingtalk-official', license: 'dingtalk-brand-assets', ref: 'https://open.dingtalk.com/document/design' }}
        platform="dingtalk"
      />
    )

    const img = container.querySelector<HTMLImageElement>('.e2-shop-scene__icon-img')
    expect(img).toBeTruthy()
    expect(img?.getAttribute('src')).toBe('/assets/connectors/dingtalk-official.svg')
    expect(img?.getAttribute('alt')).toBe('')
  })

  it('monogram：受控降级字母渲染（aria-hidden，可审计 reason）', () => {
    const { container } = render(
      <PlatformIcon
        iconSource={{
          source: 'monogram',
          name: 'A',
          license: 'amazon-brand-guideline',
          ref: 'https://advertising.amazon.com/resources/ad-policy/brand-usage',
          reason: 'Simple Icons 品牌方要求移除 → monogram 受控降级'
        }}
        platform="amazon"
      />
    )

    const icon = container.querySelector('.e2-shop-scene__icon')
    expect(icon).toBeTruthy()
    expect(icon?.getAttribute('aria-hidden')).toBe('true')
    expect(icon?.textContent).toBe('A')
  })

  it('静态映射表：覆盖 Simple Icons 可用平台（shopify/taobao/tiktok-shop/ebay/alibaba/google-ads/stripe/paypal）', () => {
    const expected = [
      'shopify',
      'taobao',
      'tiktok-shop',
      'ebay',
      'alibaba',
      'google-ads',
      'stripe',
      'paypal'
    ]

    for (const platform of expected) {
      expect(SIMPLE_ICON_COMPONENTS[platform], `${platform} Simple Icons 组件`).toBeTruthy()
    }
  })

  it('unknown platform（无组件映射）→ 返回 null（不渲染破图）', () => {
    const { container } = render(
      <PlatformIcon
        iconSource={{ source: 'simple-icons', name: 'SiBogus', version: '13.11.1', license: 'CC0-1.0', ref: 'x' }}
        platform="bogus"
      />
    )

    expect(container.querySelector('.e2-shop-scene__icon')).toBeNull()
  })
})
