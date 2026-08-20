import { beforeEach, describe, expect, it } from 'vitest'

import { emitGatewayEvent } from '@/contrib/events'

import {
  $browserState,
  emptyBrowserState,
  ingestBrowserToolComplete,
  resetBrowserState,
  subscribeBrowserToolEvents
} from './browser'

describe('browser state (S6)', () => {
  beforeEach(() => {
    resetBrowserState()
  })

  it('ignores tool.complete frames whose tool is not browser_*', () => {
    ingestBrowserToolComplete({ name: 'terminal', result: { success: true, output: 'ls' } })
    ingestBrowserToolComplete({ name: 'read_file', result: '{"success": true}' })
    ingestBrowserToolComplete({ name: 'browser' }) // prefix must be browser_ (underscore)
    expect($browserState.get()).toEqual(emptyBrowserState())
  })

  it('records browser_navigate success: url, snapshot text, history, lastEvent', () => {
    ingestBrowserToolComplete({
      name: 'browser_navigate',
      result: { success: true, url: 'https://example.com/', title: 'Example', snapshot: 'Example Domain\n[link @e1]' }
    })

    const state = $browserState.get()
    expect(state.url).toBe('https://example.com/')
    expect(state.snapshotText).toBe('Example Domain\n[link @e1]')
    expect(state.history).toHaveLength(1)
    expect(state.history[0]).toMatchObject({ tool: 'browser_navigate', url: 'https://example.com/', success: true })
    expect(state.lastEvent).toMatchObject({ tool: 'browser_navigate', success: true })
    expect(state.lastEvent?.error).toBeUndefined()
  })

  it('accepts a JSON-string result defensively', () => {
    ingestBrowserToolComplete({
      name: 'browser_navigate',
      result: '{"success": true, "url": "https://a.test/"}'
    })
    expect($browserState.get().url).toBe('https://a.test/')
  })

  it('keeps the previous url when browser_snapshot carries no url', () => {
    ingestBrowserToolComplete({ name: 'browser_navigate', result: { success: true, url: 'https://a.test/' } })
    ingestBrowserToolComplete({ name: 'browser_snapshot', result: { success: true, snapshot: 'Hello page' } })

    const state = $browserState.get()
    expect(state.url).toBe('https://a.test/')
    expect(state.snapshotText).toBe('Hello page')
    expect(state.history.at(-1)?.tool).toBe('browser_snapshot')
  })

  it('updates the url on browser_back success', () => {
    ingestBrowserToolComplete({ name: 'browser_navigate', result: { success: true, url: 'https://a.test/' } })
    ingestBrowserToolComplete({ name: 'browser_back', result: { success: true, url: 'https://previous.test/' } })
    expect($browserState.get().url).toBe('https://previous.test/')
  })

  it('records errors without mutating the url or snapshot', () => {
    ingestBrowserToolComplete({ name: 'browser_navigate', result: { success: true, url: 'https://a.test/' } })
    ingestBrowserToolComplete({
      name: 'browser_navigate',
      result: { success: false, error: 'Blocked: URL targets a private or internal address' }
    })

    const state = $browserState.get()
    expect(state.url).toBe('https://a.test/')
    expect(state.lastEvent).toMatchObject({ success: false, tool: 'browser_navigate' })
    expect(state.lastEvent?.error).toContain('Blocked')
    expect(state.history.at(-1)?.success).toBe(false)
  })

  it('tolerates unparseable results with an error lastEvent', () => {
    ingestBrowserToolComplete({ name: 'browser_snapshot', result: 'not json at all' })
    const state = $browserState.get()
    expect(state.lastEvent).toMatchObject({ success: false, tool: 'browser_snapshot' })
    expect(state.lastEvent?.error).toBeTruthy()
    expect(state.snapshotText).toBe('')
  })

  it('caps history at 50 entries', () => {
    for (let index = 0; index < 60; index += 1) {
      ingestBrowserToolComplete({ name: 'browser_navigate', result: { success: true, url: `https://a.test/${index}` } })
    }
    expect($browserState.get().history).toHaveLength(50)
    expect($browserState.get().history[0]?.url).toBe('https://a.test/10')
  })

  it('subscribes to the gateway tap: live events update the atom until disposed', () => {
    const dispose = subscribeBrowserToolEvents()
    emitGatewayEvent({
      type: 'tool.complete',
      payload: { name: 'browser_navigate', result: { success: true, url: 'https://live.test/' } }
    })
    expect($browserState.get().url).toBe('https://live.test/')

    emitGatewayEvent({
      type: 'tool.complete',
      payload: { name: 'terminal', result: { success: true, output: 'x' } }
    })
    // Non-browser frames must not pollute the atom.
    expect($browserState.get().history).toHaveLength(1)

    dispose()
    emitGatewayEvent({
      type: 'tool.complete',
      payload: { name: 'browser_navigate', result: { success: true, url: 'https://late.test/' } }
    })
    expect($browserState.get().url).toBe('https://live.test/')
  })

  it('shares one underlying tap across concurrent subscribers (refcounted)', () => {
    const first = subscribeBrowserToolEvents()
    const second = subscribeBrowserToolEvents()

    first()
    emitGatewayEvent({
      type: 'tool.complete',
      payload: { name: 'browser_navigate', result: { success: true, url: 'https://still.test/' } }
    })
    expect($browserState.get().url).toBe('https://still.test/')

    second()
    emitGatewayEvent({
      type: 'tool.complete',
      payload: { name: 'browser_navigate', result: { success: true, url: 'https://gone.test/' } }
    })
    expect($browserState.get().url).toBe('https://still.test/')
  })
})


  it('captures screenshot_path from browser_screenshot (meta path)', () => {
    ingestBrowserToolComplete({
      name: 'browser_screenshot',
      result: { success: true, meta: { screenshot_path: 'C:/hermes/cache/screenshots/browser_screenshot_x.png' } }
    })
    const state = $browserState.get()
    expect(state.screenshotPath).toBe('C:/hermes/cache/screenshots/browser_screenshot_x.png')
    expect(state.screenshotAt).toBeGreaterThan(0)
  })

  it('captures screenshot path from data.path (classic path)', () => {
    ingestBrowserToolComplete({
      name: 'browser_screenshot',
      result: { success: true, data: { path: 'C:/hermes/cache/screenshots/browser_screenshot_y.png' } }
    })
    expect($browserState.get().screenshotPath).toBe('C:/hermes/cache/screenshots/browser_screenshot_y.png')
  })

  it('keeps previous screenshot when a later non-screenshot browser tool completes', () => {
    ingestBrowserToolComplete({
      name: 'browser_screenshot',
      result: { success: true, meta: { screenshot_path: 'C:/s.png' } }
    })
    ingestBrowserToolComplete({ name: 'browser_navigate', result: { success: true, url: 'https://b.test/' } })
    const state = $browserState.get()
    expect(state.screenshotPath).toBe('C:/s.png')
    expect(state.url).toBe('https://b.test/')
  })
