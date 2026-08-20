import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SidebarProvider } from '@/components/ui/sidebar'

import type { SidebarNavItem } from '../../types'

import { SidebarNav } from './nav'

const icon = () => <span aria-hidden data-testid="nav-icon" />

const ITEMS: SidebarNavItem[] = [
  { id: 'new-session', label: '', icon, action: 'new-session', keybindActionId: 'session.new' },
  { id: 'skills', label: '', icon, route: '/skills', keybindActionId: 'nav.skills' },
  { id: 'messaging', label: '', icon, route: '/messaging', keybindActionId: 'nav.messaging' },
  { id: 'artifacts', label: '', icon, route: '/artifacts', keybindActionId: 'nav.artifacts' },
  { id: 'control-center', label: 'Control Center', icon, route: '/admin/employees' },
  { id: 'agents', label: 'Agents', icon, route: '/agents', keybindActionId: 'nav.agents' },
  { id: 'cron', label: 'Cron', icon, route: '/cron', keybindActionId: 'nav.cron' },
  { id: 'connect', label: 'Connect', icon, route: '/connect' }
]

function renderNav() {
  const onNavigate = vi.fn()
  const onNewSessionIntent = vi.fn()
  const onDisconnectIntent = vi.fn()
  const onNewSessionSplit = vi.fn()
  const onOpenRouteSplit = vi.fn()

  const view = render(
    <SidebarProvider>
      <SidebarNav
        currentView="chat"
        items={ITEMS}
        navLabels={{ artifacts: 'Artifacts' }}
        newSessionKbd={['Ctrl', 'N']}
        newSessionKbdFlash={false}
        onDisconnectIntent={onDisconnectIntent}
        onNavigate={onNavigate}
        onNewSessionIntent={onNewSessionIntent}
        onNewSessionSplit={onNewSessionSplit}
        onOpenRouteSplit={onOpenRouteSplit}
        openInSplitLabel="Open in split"
        pathname="/"
      />
    </SidebarProvider>
  )

  return { onNavigate, onNewSessionIntent, onDisconnectIntent, onNewSessionSplit, onOpenRouteSplit, view }
}

afterEach(cleanup)

describe('SidebarNav (I1: adjacent rows must not overlap or intercept clicks)', () => {
  it('renders every nav item as a sibling row inside the stacked menu', () => {
    const { view } = renderNav()
    const menu = view.container.querySelector<HTMLElement>('[data-sidebar="menu"]')
    expect(menu).not.toBeNull()
    // Structural stacking: a flex column stacks its children without overlap.
    expect(menu?.classList.contains('flex')).toBe(true)
    expect(menu?.classList.contains('flex-col')).toBe(true)

    const rows = view.container.querySelectorAll('[data-sidebar="menu-item"]')
    expect(rows.length).toBe(ITEMS.length)
    // Adjacent rows are siblings of the same parent (not nested/overlapping).
    const parents = new Set(Array.from(rows).map(row => row.parentElement))
    expect(parents.size).toBe(1)
    expect(parents.has(menu)).toBe(true)
  })

  it('keeps the label span pointer-events-none so it can never intercept a click', () => {
    const { view } = renderNav()
    const buttons = view.container.querySelectorAll('[data-sidebar="menu-button"]')
    expect(buttons.length).toBe(ITEMS.length)
    for (const button of Array.from(buttons)) {
      const label = button.querySelector<HTMLElement>('span.truncate')
      expect(label).not.toBeNull()
      expect(label?.classList.contains('pointer-events-none')).toBe(true)
    }
  })

  it('clips row content inside each fixed-height button (no spill onto the neighbor)', () => {
    const { view } = renderNav()
    const buttons = view.container.querySelectorAll('[data-sidebar="menu-button"]')
    for (const button of Array.from(buttons)) {
      expect(button.classList.contains('overflow-hidden')).toBe(true)
      const hasFixedHeight = button.classList.contains('h-7') || button.classList.contains('h-8')
      expect(hasFixedHeight).toBe(true)
    }
  })

  it('positions nothing absolutely inside a row that could overlay its neighbor', () => {
    const { view } = renderNav()
    const rows = view.container.querySelectorAll('[data-sidebar="menu-item"]')
    for (const row of Array.from(rows)) {
      const positioned = row.querySelector('[class*="absolute"], [class*="fixed"], [style*="position"]')
      expect(positioned).toBeNull()
    }
  })

  it('clicking the Control Center row fires its navigate handler (click not swallowed)', () => {
    const { onNavigate, view } = renderNav()
    const controlCenter = Array.from(view.container.querySelectorAll('[data-sidebar="menu-button"]')).find(button =>
      button.textContent?.includes('Control Center')
    )
    expect(controlCenter).toBeDefined()
    fireEvent.click(controlCenter!)

    expect(onNavigate).toHaveBeenCalledTimes(1)
    expect(onNavigate).toHaveBeenCalledWith(ITEMS[4])
    expect(screen.queryAllByTestId('nav-icon').length).toBe(ITEMS.length)
  })

  it('agents and cron rows fire their navigate handler with the overlay routes (Q1)', () => {
    const { onNavigate, view } = renderNav()
    const buttons = view.container.querySelectorAll('[data-sidebar=\"menu-button\"]')
    const agents = Array.from(buttons).find(b => b.textContent?.includes('Agents'))
    const cron = Array.from(buttons).find(b => b.textContent?.includes('Cron'))
    expect(agents).toBeDefined()
    expect(cron).toBeDefined()

    fireEvent.click(agents!)
    expect(onNavigate).toHaveBeenLastCalledWith(ITEMS[5])
    fireEvent.click(cron!)
    expect(onNavigate).toHaveBeenLastCalledWith(ITEMS[6])
  })

  it('new-session row fires the new-session intent and disconnect row fires disconnect', () => {
    const { view, onNewSessionIntent, onDisconnectIntent, onNavigate } = renderNav()
    const buttons = view.container.querySelectorAll('[data-sidebar="menu-button"]')
    fireEvent.click(buttons[0])
    expect(onNewSessionIntent).toHaveBeenCalled()
    expect(onNavigate).toHaveBeenCalledWith(ITEMS[0])

    // Re-render with a disconnect row and click it.
    render(
      <SidebarProvider>
        <SidebarNav
          currentView="chat"
          items={[{ id: 'disconnect', label: 'Disconnect', icon, route: '/connect' }]}
          navLabels={{}}
          newSessionKbd={[]}
          newSessionKbdFlash={false}
          onDisconnectIntent={onDisconnectIntent}
          onNavigate={vi.fn()}
          onNewSessionIntent={onNewSessionIntent}
          onNewSessionSplit={vi.fn()}
          onOpenRouteSplit={vi.fn()}
          openInSplitLabel="Open in split"
          pathname="/connect"
        />
      </SidebarProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(onDisconnectIntent).toHaveBeenCalled()
  })
})
