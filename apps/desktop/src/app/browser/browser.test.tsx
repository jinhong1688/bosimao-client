import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { $browserState, resetBrowserState } from '@/store/browser'

import {
  BrowserPanel,
  browserBackPrompt,
  browserNavigatePrompt,
  browserRefreshPrompt,
  browserSnapshotPrompt
} from './BrowserPanel'

function renderPanel(submitPrompt = vi.fn(async () => undefined)) {
  const view = render(<BrowserPanel submitPrompt={submitPrompt} />)
  return { submitPrompt, view }
}

beforeEach(() => {
  resetBrowserState()
})

afterEach(cleanup)

describe('BrowserPanel (S6)', () => {
  it('renders the current url and snapshot text from the atom', () => {
    $browserState.set({
      url: 'https://example.com/',
      snapshotText: 'Example Domain\n[link @e1]',
      history: [
        { at: 1, success: true, tool: 'browser_navigate', url: 'https://example.com/', title: 'Example' }
      ],
      lastEvent: { at: 1, success: true, tool: 'browser_navigate' },
    screenshotPath: null,
    screenshotAt: 0,
    })
    renderPanel()

    expect(screen.getAllByText('https://example.com/').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByLabelText('浏览器快照文本').textContent).toContain('Example Domain')
    expect(screen.getAllByText('browser_navigate').length).toBeGreaterThanOrEqual(1)
  })

  it('navigates: typing a URL and pressing Navigate submits a browser_navigate prompt', () => {
    const { submitPrompt } = renderPanel()
    fireEvent.change(screen.getByLabelText('网址'), { target: { value: 'https://example.com' } })
    fireEvent.click(screen.getByRole('button', { name: '导航' }))

    expect(submitPrompt).toHaveBeenCalledTimes(1)
    expect(submitPrompt).toHaveBeenCalledWith(browserNavigatePrompt('https://example.com'))
  })

  it('does not submit when the url input is empty', () => {
    const { submitPrompt } = renderPanel()
    fireEvent.click(screen.getByRole('button', { name: '导航' }))
    expect(submitPrompt).not.toHaveBeenCalled()
  })

  it('Snapshot / Back / Refresh buttons submit the corresponding prompts', async () => {
    $browserState.set({ url: 'https://example.com/', snapshotText: '', history: [], lastEvent: null, screenshotPath: null, screenshotAt: 0 })
    const { submitPrompt } = renderPanel()

    fireEvent.click(screen.getByRole('button', { name: '快照' }))
    await waitFor(() => expect(submitPrompt).toHaveBeenCalledTimes(1))
    expect(submitPrompt).toHaveBeenLastCalledWith(browserSnapshotPrompt())

    fireEvent.click(screen.getByRole('button', { name: '后退' }))
    await waitFor(() => expect(submitPrompt).toHaveBeenCalledTimes(2))
    expect(submitPrompt).toHaveBeenLastCalledWith(browserBackPrompt())

    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    await waitFor(() => expect(submitPrompt).toHaveBeenCalledTimes(3))
    expect(submitPrompt).toHaveBeenLastCalledWith(browserRefreshPrompt('https://example.com/'))
  })

  it('shows the submit error state when the prompt submit fails', async () => {
    const { submitPrompt, view } = renderPanel(vi.fn(async () => Promise.reject(new Error('gateway not connected'))))
    fireEvent.change(screen.getByLabelText('网址'), { target: { value: 'https://example.com' } })
    fireEvent.click(screen.getByRole('button', { name: '导航' }))

    await screen.findByRole('status')
    expect(screen.getByRole('status').textContent).toContain('gateway not connected')
    expect(submitPrompt).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('shows the last failed browser event as an error state without a submit', () => {
    $browserState.set({
      url: '',
      snapshotText: '',
      history: [{ at: 1, success: false, tool: 'browser_navigate', url: '' }],
      lastEvent: { at: 1, success: false, tool: 'browser_navigate', error: 'Blocked: private address' },
    screenshotPath: null,
    screenshotAt: 0,
    })
    renderPanel()
    expect(screen.getByRole('status').textContent).toContain('Blocked: private address')
  })

  it('renders the history list newest first', () => {
    $browserState.set({
      url: 'https://b.test/',
      snapshotText: '',
      history: [
        { at: 1, success: true, tool: 'browser_navigate', url: 'https://a.test/' },
        { at: 2, success: true, tool: 'browser_back', url: 'https://b.test/' }
      ],
      lastEvent: null,
    screenshotPath: null,
    screenshotAt: 0,
    })
    renderPanel()
    const history = screen.getByLabelText('历史')
    const rows = history.querySelectorAll('li')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.textContent).toContain('browser_back')
    expect(rows[1]?.textContent).toContain('browser_navigate')
  })
})
