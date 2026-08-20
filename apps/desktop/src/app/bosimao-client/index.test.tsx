import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { BosimaoClientView } from './index'
import { $connection } from '@/store/session'

afterEach(() => {
  cleanup()
  $connection.set(null)
})

describe('BosimaoClientView (S4a renderer groundwork)', () => {
  it('renders an iframe pointed at the embedded client build', () => {
    const { container } = render(<BosimaoClientView />)

    const frame = container.querySelector<HTMLIFrameElement>('iframe[data-surface="bosimao-client-frame"]')
    expect(frame).not.toBeNull()
    expect(frame?.getAttribute('src')).toBe('/client/')
  })

  it('points the iframe at the client settings page for the 连接与设置 target', () => {
    const { container } = render(<BosimaoClientView target="settings" />)
    const frame = container.querySelector<HTMLIFrameElement>('iframe[data-surface="bosimao-client-frame"]')
    expect(frame?.getAttribute('data-target')).toBe('settings')
    expect(frame?.getAttribute('src')).toBe('/client/settings')
  })

  it('honors a host-injected client URL override', () => {
    const previous = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = { __BOSIMAO_CLIENT_URL__: 'https://example.test/client/' }
    try {
      const { container } = render(<BosimaoClientView />)
      const frame = container.querySelector<HTMLIFrameElement>('iframe[data-surface="bosimao-client-frame"]')
      expect(frame?.getAttribute('src')).toBe('https://example.test/client/')
    } finally {
      if (previous === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = previous
    }
  })
  it('points the iframe at the backend HTTP origin once the gateway is connected', () => {
    $connection.set({ wsUrl: 'ws://127.0.0.1:4100/api/ws' } as never)
    const { container } = render(<BosimaoClientView />)
    const frame = container.querySelector<HTMLIFrameElement>('iframe[data-surface="bosimao-client-frame"]')
    expect(frame?.getAttribute('src')).toBe('http://127.0.0.1:4100/client/')
  })

  it('points the settings iframe at the backend origin too', () => {
    $connection.set({ wsUrl: 'ws://127.0.0.1:4100/api/ws' } as never)
    const { container } = render(<BosimaoClientView target="settings" />)
    const frame = container.querySelector<HTMLIFrameElement>('iframe[data-surface="bosimao-client-frame"]')
    expect(frame?.getAttribute('src')).toBe('http://127.0.0.1:4100/client/settings')
  })

  it('keeps the host-injected URL override above the derived backend URL', () => {
    $connection.set({ wsUrl: 'ws://127.0.0.1:4100/api/ws' } as never)
    const previous = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = { __BOSIMAO_CLIENT_URL__: 'https://example.test/client/' }
    try {
      const { container } = render(<BosimaoClientView />)
      const frame = container.querySelector<HTMLIFrameElement>('iframe[data-surface="bosimao-client-frame"]')
      expect(frame?.getAttribute('src')).toBe('https://example.test/client/')
    } finally {
      if (previous === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = previous
    }
  })
})
