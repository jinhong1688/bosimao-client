/**
 * intro.test.tsx — E1 I4 欢迎页单测（AC-D 组）
 *
 * 断言（C-acceptance AC-D2）：
 *   - data-slot="aui_intro" 存在
 *   - <img> src 以 assets/bosimao-logo.png 结尾且 aria-hidden=true
 *   - 品牌字标 aria-label="波斯猫" 且文本「波斯猫」
 *   - logo 尺寸走 token（--bosimao-logo-size 存在且非零）
 *   - 文案 body 非空（neutral → FALLBACK_COPY 中文；非 neutral → 对应 personality）
 *   - 4 卡渲染（data-feature-id）
 *   - 版本号（getVersion 异步；失败隐藏）
 *   - 品牌句
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n/context'

import { Intro } from './intro'

const mockGetVersion = vi
  .fn()
  .mockResolvedValue({
    appVersion: '0.1.2-rc',
    electronVersion: '40',
    nodeVersion: '22',
    platform: 'win32',
    hermesRoot: ''
  })

Object.defineProperty(window, 'hermesDesktop', {
  value: { getVersion: mockGetVersion },
  configurable: true
})

function renderIntro(props?: { personality?: string; seed?: number }) {
  return render(
    <MemoryRouter>
      <I18nProvider configClient={{ getConfig: async () => ({}), saveConfig: async () => ({ ok: true }) }}>
        <Intro {...props} />
      </I18nProvider>
    </MemoryRouter>
  )
}

afterEach(() => {
  cleanup()
  mockGetVersion.mockClear()
})

describe('Intro（E1 欢迎页）', () => {
  it('renders the aui_intro slot with a decorative logo and wordmark', () => {
    renderIntro()

    const root = document.querySelector('[data-slot="aui_intro"]')
    expect(root).not.toBeNull()

    const img = root?.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toMatch(/assets\/bosimao-logo\.png$/)
    expect(img?.getAttribute('aria-hidden')).toBe('true')

    const wordmark = root?.querySelector('[aria-label="波斯猫"]')
    expect(wordmark).not.toBeNull()
    expect(wordmark?.textContent).toContain('波斯猫')
  })

  it('sizes the logo via the --bosimao-logo-size token (non-zero)', () => {
    renderIntro()

    const img = document.querySelector('[data-slot="aui_intro"] img')
    const style = img?.getAttribute('style') ?? ''
    expect(style).toContain('var(--bosimao-logo-size)')

    // token 定义存在且非零（AC-D2：E1 只断言 token 存在且非零，值由 T10.2 定稿）
    // jsdom 不加载 styles.css，故直接读取源文件断言定义（机器可校验）
    const css = readFileSync(resolve(import.meta.dirname, '../../styles.css'), 'utf8')
    const match = css.match(/--bosimao-logo-size:\s*([^;]+);/)
    expect(match).not.toBeNull()
    const value = match![1].trim()
    expect(value.length).toBeGreaterThan(0)
    expect(parseFloat(value)).toBeGreaterThan(0)
  })

  it('shows a non-empty body copy for the neutral personality (FALLBACK_COPY 中文)', () => {
    renderIntro({ personality: 'default' })

    const body = document.querySelector('[data-slot="aui_intro"] p')
    expect(body?.textContent?.trim().length ?? 0).toBeGreaterThan(0)
  })

  it('renders the 4 quick-entry cards with stable ids', () => {
    renderIntro()

    const ids = Array.from(document.querySelectorAll('[data-feature-id]')).map(el =>
      el.getAttribute('data-feature-id')
    )
    expect(ids).toEqual(['new-session', 'connect', 'employees', 'knowledge'])
  })

  it('renders real copy (not "undefined") for all 4 quick-entry cards', () => {
    renderIntro()

    for (const id of ['new-session', 'connect', 'employees', 'knowledge']) {
      const el = document.querySelector(`[data-feature-id="${id}"]`)
      const text = el?.textContent ?? ''
      expect(text).not.toContain('undefined')
      expect(text.trim().length).toBeGreaterThan(2)
    }
  })

  it('renders the brand line', () => {
    renderIntro()
    expect(screen.getByText(/波斯猫 AI · 为电商经营打造的 AI 员工团队/)).not.toBeNull()
  })

  it('shows the app version from window.bosimao.getVersion()', async () => {
    renderIntro()

    expect(await screen.findByText(/Bosimao Desktop v0\.1\.2-rc/)).not.toBeNull()
  })

  it('hides the version when getVersion fails', async () => {
    mockGetVersion.mockRejectedValueOnce(new Error('nope'))
    renderIntro()

    // 异步失败后版本号不渲染
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(screen.queryByText(/Bosimao Desktop v/)).toBeNull()
  })
})
