import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { $browserRailOpen, $browserState, resetBrowserState, setBrowserRailOpen } from '@/store/browser'

import { BrowserRail } from './rail'

beforeEach(() => {
  resetBrowserState()
  setBrowserRailOpen(false)
})

afterEach(cleanup)

const ACTIVE = {
  url: 'https://shop.example.com/orders',
  snapshotText: '订单列表',
  history: [{ at: 1, success: true, tool: 'browser_navigate', url: 'https://shop.example.com/orders' }],
  lastEvent: { at: 1, success: true, tool: 'browser_navigate' },
  screenshotPath: null,
  screenshotAt: 0
}

describe('BrowserRail (agent-driven right rail)', () => {
  it('is hidden by default when the agent has not browsed', () => {
    render(<BrowserRail />)
    expect(screen.queryByText(/智能浏览器/)).toBeNull()
    expect($browserRailOpen.get()).toBe(false)
  })

  it('auto-opens when the agent runs a NEW browser tool (history grows)', async () => {
    render(<BrowserRail />)
    expect($browserRailOpen.get()).toBe(false)
    $browserState.set(ACTIVE)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect($browserRailOpen.get()).toBe(true)
    expect(screen.getAllByText('智能浏览器').length).toBeGreaterThanOrEqual(1)
  })

  it('does not re-open immediately after a manual close with the same activity', async () => {
    render(<BrowserRail />)
    $browserState.set(ACTIVE)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect($browserRailOpen.get()).toBe(true)
    setBrowserRailOpen(false)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect($browserRailOpen.get()).toBe(false)
  })

  it('shows the shared BrowserPanel content once open', async () => {
    render(<BrowserRail />)
    $browserState.set(ACTIVE)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(screen.getByLabelText('网址')).toBeTruthy()
    expect(screen.getAllByText('智能浏览器').length).toBeGreaterThanOrEqual(1)
  })

  it('offers the Chrome 桥接 tab next to the agent browser', async () => {
    render(<BrowserRail />)
    $browserState.set(ACTIVE)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(screen.getByText('Chrome 桥接')).toBeTruthy()
  })
})
