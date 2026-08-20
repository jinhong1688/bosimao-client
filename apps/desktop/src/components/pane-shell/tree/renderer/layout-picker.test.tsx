import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Customer-mode layout preset projection (P2-C residual): the picker projects
 * the four core templates (Default/Focus/Terminal deck/Quad) through the
 * fail-closed strip so customers get one-click layouts WITHOUT hermes-native
 * management panes (files/terminal). Admin keeps the original four, panes
 * intact.
 */

const LAYOUTS_AREA = 'layouts'

type AdminWindow = Window & { __BOSIMAO_ADMIN_TOKEN__?: string }

/** The four real core presets (mirrors app/contrib/controller.tsx). */
async function registerCorePresets() {
  const model = await import('@/components/pane-shell/tree/model')
  const { registry } = await import('@/contrib/registry')

  const defaultTree = model.split(
    'row',
    [
      model.group(['sessions'], { id: 'grp-sessions' }),
      model.group(['workspace'], { id: 'grp-main' }),
      model.split(
        'column',
        [
          model.split(
            'row',
            [
              model.group(['review'], { id: 'grp-review' }),
              model.group(['preview'], { id: 'grp-preview' }),
              model.group(['files'], { id: 'grp-files' })
            ],
            [1, 1, 1.2],
            'spl-rail'
          ),
          model.group(['terminal'], { id: 'grp-terminal' })
        ],
        [1.6, 1],
        'spl-right'
      )
    ],
    [1, 3.4, 1.25],
    'spl-root'
  )

  const focusTree = model.split(
    'row',
    [model.group(['sessions']), model.group(['workspace', 'files', 'preview', 'review', 'terminal'])],
    [1, 4.6]
  )

  const terminalTree = model.split(
    'column',
    [
      model.split(
        'row',
        [
          model.group(['sessions']),
          model.group(['workspace']),
          model.group(['files', 'preview', 'review'])
        ],
        [1, 3.2, 1.2]
      ),
      model.group(['terminal'])
    ],
    [3, 1]
  )

  const quadTree = model.split(
    'column',
    [
      model.split(
        'row',
        [model.group(['sessions', 'files']), model.group(['workspace'])],
        [1, 3]
      ),
      model.split(
        'row',
        [model.group(['terminal']), model.group(['preview', 'review', 'logs'])],
        [1.4, 1]
      )
    ],
    [3, 1]
  )

  registry.registerMany([
    { area: LAYOUTS_AREA, data: defaultTree, id: 'default', order: 0, title: 'Default' },
    { area: LAYOUTS_AREA, data: focusTree, id: 'focus', order: 10, title: 'Focus' },
    { area: LAYOUTS_AREA, data: terminalTree, id: 'terminal-deck', order: 20, title: 'Terminal deck' },
    { area: LAYOUTS_AREA, data: quadTree, id: 'quad', order: 30, title: 'Quad' }
  ])

  return model
}

async function setup(customer: boolean) {
  const win = window as AdminWindow

  if (customer) {
    delete win.__BOSIMAO_ADMIN_TOKEN__
  } else {
    win.__BOSIMAO_ADMIN_TOKEN__ = 'test-admin-token'
  }

  // The token is set BEFORE the store module loads, so both the picker's
  // isAdminWindow() and the store's layout gate derive the same mode.
  const { LayoutPicker } = await import('@/components/pane-shell/tree/renderer/layout-picker')
  const store = await import('@/components/pane-shell/tree/store')
  const { I18nProvider } = await import('@/i18n')
  const model = await registerCorePresets()

  render(
    <I18nProvider configClient={null} initialLocale="en">
      <LayoutPicker />
    </I18nProvider>
  )

  return { model, store }
}

beforeEach(() => {
  window.localStorage.clear()
  delete (window as AdminWindow).__BOSIMAO_ADMIN_TOKEN__
  vi.resetModules()
})

afterEach(() => {
  cleanup()
  vi.resetModules()
})

const CORE_TITLES = ['Default', 'Focus', 'Terminal deck', 'Quad']

describe('LayoutPicker customer-mode preset projection', () => {
  it('shows four projected template cards in customer mode', async () => {
    await setup(true)

    // The templates section renders (previously empty: every core preset
    // declared files/terminal and was hidden in customer mode).
    expect(screen.getByText('Templates')).toBeTruthy()

    for (const title of CORE_TITLES) {
      expect(screen.getByText(title)).toBeTruthy()
    }
  })

  it('applying any projected preset leaves files/terminal out of the customer tree', async () => {
    const { model, store } = await setup(true)

    for (const title of CORE_TITLES) {
      fireEvent.click(screen.getByText(title))

      const ids = model.allPaneIds(store.$layoutTree.get()!)

      expect(ids).toContain('sessions')
      expect(ids).toContain('workspace')
      expect(ids).not.toContain('files')
      expect(ids).not.toContain('terminal')
    }
  })

  it('the Quad projection keeps customer content panes (logs/preview) while shedding management panes', async () => {
    const { model, store } = await setup(true)

    fireEvent.click(screen.getByText('Quad'))

    const ids = model.allPaneIds(store.$layoutTree.get()!)

    expect(ids).toContain('logs')
    expect(ids).toContain('preview')
    expect(ids).not.toContain('files')
    expect(ids).not.toContain('terminal')
  })

  it('admin mode still shows the original four templates with management panes intact', async () => {
    const { model, store } = await setup(false)

    for (const title of CORE_TITLES) {
      expect(screen.getByText(title)).toBeTruthy()
    }

    fireEvent.click(screen.getByText('Default'))

    const ids = model.allPaneIds(store.$layoutTree.get()!)

    expect(ids).toContain('sessions')
    expect(ids).toContain('workspace')
    expect(ids).toContain('files')
    expect(ids).toContain('terminal')
  })
})
