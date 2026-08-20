import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Customer-surface layout gate (contract 8 residual): the customer window's
// layout tree must never host hermes-native management panes (files/terminal),
// and layout editing (default declaration, preset apply, live adoption,
// reveals) must not be able to reopen them. The gate derives from the
// admin-window discriminator; these tests pin it via
// setCustomerSurfaceModeForTest so both modes are exercised deterministically.

const STORAGE_KEY = 'hermes.desktop.layoutTree.v2'

describe('customer surface layout gate (contract 8 residual)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.resetModules()
  })

  afterEach(() => {
    vi.resetModules()
  })

  async function setup(customer: boolean) {
    const tree = await import('@/components/pane-shell/tree/store')
    const model = await import('@/components/pane-shell/tree/model')
    const { registry } = await import('@/contrib/registry')

    tree.setCustomerSurfaceModeForTest(customer)

    for (const [id, data] of [
      ['sessions', { placement: 'left' }],
      ['workspace', { placement: 'main' }],
      ['files', { placement: 'right' }],
      ['terminal', { placement: 'bottom' }],
      ['preview', { placement: 'right' }]
    ] as const) {
      registry.register({ area: 'panes', data, id, render: () => null, title: id })
    }

    const fullTree = model.split(
      'row',
      [
        model.group(['sessions'], { id: 'grp-sessions' }),
        model.group(['workspace'], { id: 'grp-main' }),
        model.group(['files', 'preview'], { id: 'grp-right' }),
        model.group(['terminal'], { id: 'grp-terminal' })
      ],
      [1, 3, 1.25, 0.75]
    )

    const paneIds = (): string[] => {
      const treeValue = tree.$layoutTree.get()

      return treeValue ? model.allPaneIds(treeValue) : []
    }

    return { model, paneIds, registry, tree, fullTree }
  }

  it('strips files/terminal from the declared default in customer mode', async () => {
    const { paneIds, tree, fullTree } = await setup(true)

    tree.declareDefaultTree(fullTree)

    expect(paneIds()).toEqual(['sessions', 'workspace', 'preview'])
  })

  it('keeps files/terminal in admin mode', async () => {
    const { paneIds, tree, fullTree } = await setup(false)

    tree.declareDefaultTree(fullTree)

    expect(paneIds()).toContain('files')
    expect(paneIds()).toContain('terminal')
    expect(paneIds()).toContain('preview')
  })

  it('strips files/terminal from a preset before it enters the tree (fail-closed)', async () => {
    const { model, paneIds, tree, fullTree } = await setup(true)

    tree.declareDefaultTree(
      model.split('row', [
        model.group(['sessions'], { id: 'grp-sessions' }),
        model.group(['workspace'], { id: 'grp-main' })
      ])
    )
    // Apply a full hermes preset tree as layout editing would.
    tree.applyTree(fullTree, 'terminal-deck')

    expect(paneIds()).not.toContain('files')
    expect(paneIds()).not.toContain('terminal')
  })

  it('never adopts a forbidden pane registered later (customer mode)', async () => {
    const { registry, tree } = await setup(true)
    const model = await import('@/components/pane-shell/tree/model')

    // Declare a minimal tree BEFORE files/terminal exist as contributions.
    tree.declareDefaultTree(
      model.split('row', [
        model.group(['sessions'], { id: 'grp-sessions' }),
        model.group(['workspace'], { id: 'grp-main' })
      ])
    )
    tree.watchContributedPanes()

    // files/terminal were already registered by setup() -- the subscription
    // runs adoption on registry changes and must skip them.
    const ids = model.allPaneIds(tree.$layoutTree.get()!)

    expect(ids).toContain('preview')
    expect(ids).not.toContain('files')
    expect(ids).not.toContain('terminal')
  })

  it('revealTreePane is a no-op for a forbidden pane (customer mode)', async () => {
    const { paneIds, tree, fullTree } = await setup(true)

    tree.declareDefaultTree(fullTree)
    tree.revealTreePane('files')
    tree.revealTreePane('terminal')

    expect(paneIds()).toEqual(['sessions', 'workspace', 'preview'])
  })

  it('still reveals customer content panes (preview) in customer mode', async () => {
    const { model, tree, fullTree } = await setup(true)

    tree.declareDefaultTree(fullTree)
    tree.setTreePaneHidden('preview', true)
    tree.revealTreePane('preview')

    expect(tree.$hiddenTreePanes.get().has('preview')).toBe(false)
    expect(model.findGroupOfPane(tree.$layoutTree.get()!, 'preview')?.active).toBe('preview')
  })

  it('strips a persisted (shared-origin) tree on load in customer mode', async () => {
    // Seed the SHARED storage with a full layout (as the admin window or a
    // previous hermes session would have written) BEFORE the store loads.
    const seeded = JSON.stringify({
      type: 'group',
      id: 'grp-main',
      panes: ['workspace', 'files'],
      active: 'workspace'
    })
    window.localStorage.setItem(STORAGE_KEY, seeded)

    const tree = await import('@/components/pane-shell/tree/store')
    tree.setCustomerSurfaceModeForTest(true)
    const model = await import('@/components/pane-shell/tree/model')

    expect(model.allPaneIds(tree.$layoutTree.get()!)).toEqual(['workspace'])
  })

  it('does not write the customer tree into shared origin storage', async () => {
    const { tree, fullTree } = await setup(true)

    tree.declareDefaultTree(fullTree)
    // A structural edit would normally persist through commit().
    tree.moveTreePane('preview', { groupId: 'grp-main', pos: 'center' })

    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('stripCustomerForbiddenPanes projects a core template for the customer palette', async () => {
    const storeApi = await import('@/components/pane-shell/tree/store')
    const model = await import('@/components/pane-shell/tree/model')

    // A core-template shape (Default): sessions | workspace | review | preview
    // | files | terminal. The picker projects each template through this strip
    // before offering it in the customer palette.
    const full = model.split(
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

    const projected = storeApi.stripCustomerForbiddenPanes(full)
    const ids = model.allPaneIds(projected)

    expect(ids).toContain('sessions')
    expect(ids).toContain('workspace')
    expect(ids).toContain('preview')
    expect(ids).not.toContain('files')
    expect(ids).not.toContain('terminal')
  })
})
