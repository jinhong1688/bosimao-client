import type * as React from 'react'

import { Codicon } from '@/components/ui/codicon'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '@/components/ui/context-menu'
import { KbdGroup } from '@/components/ui/kbd'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'
import { TipKeybindLabel } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

import type { AppView } from '../../routes'
import type { SidebarNavItem } from '../../types'
import type { SplitDir } from '@/store/session-states'

import { CONTEXT_SPLIT_KIT, SplitSubmenu } from './split-submenu'

interface SidebarNavProps {
  items: SidebarNavItem[]
  currentView: AppView
  pathname: string
  navLabels: Record<string, string>
  openInSplitLabel: string
  onNavigate: (item: SidebarNavItem) => void
  /** New-session intent (clears the pending profile swap before navigating). */
  onNewSessionIntent: () => void
  /** Disconnect intent (clears the persisted connection before navigating). */
  onDisconnectIntent: () => void
  onNewSessionSplit: (dir: SplitDir) => void
  onOpenRouteSplit: (route: string, dir: SplitDir) => void
  newSessionKbd: string[]
  newSessionKbdFlash: boolean
}

/**
 * The sidebar's top navigation rows (New session / Skills / Messaging /
 * Artifacts / Control Center / Commercial / Connect or Disconnect, plus
 * contributed rows).
 *
 * I1: the label span is purely presentational — it carries `pointer-events-none`
 * so its truncation box can NEVER be the hit-test target that intercepts a
 * click on an adjacent row (a Playwright-packaged-app finding: the Artifacts
 * "产物" span occluded the Control Center row). Clicks anywhere over a row
 * land on the row's button; if a label box ever spills over a neighbor, the
 * event falls through to the intended button below instead of being swallowed.
 */
export function SidebarNav({
  items,
  currentView,
  pathname,
  navLabels,
  openInSplitLabel,
  onNavigate,
  onNewSessionIntent,
  onDisconnectIntent,
  onNewSessionSplit,
  onOpenRouteSplit,
  newSessionKbd,
  newSessionKbdFlash
}: SidebarNavProps) {
  const label = (item: SidebarNavItem): string => navLabels[item.id] ?? item.label

  return (
    <SidebarMenu className="gap-px">
      {items.map(item => {
        const isInteractive =
          Boolean(item.action) || Boolean(item.route) || item.id === 'admin'

        const active =
          (item.id === 'skills' && currentView === 'skills') ||
          (item.id === 'messaging' && currentView === 'messaging') ||
          (item.id === 'artifacts' && currentView === 'artifacts') ||
          // Contributed rows light up at their own route.
          (Boolean(item.route) && pathname === item.route)

        const isNewSession = item.id === 'new-session'

        const button = (
          <SidebarMenuButton
            aria-disabled={!isInteractive}
            className={cn(
              // no-drag: these rows sit directly under the titlebar's
              // [-webkit-app-region:drag] strips (app-shell.tsx), with only
              // 6px of clearance. Drag regions win hit-testing over DOM
              // (pointer-events can't override), and on Linux/WSLg the
              // resolved region has been observed to swallow clicks on the
              // top rows. Same carve-out as USER_BUBBLE_BASE_CLASS in
              // thread.tsx.
              'flex h-7 w-full justify-start gap-3 rounded-lg border border-transparent px-2 text-left text-[0.8125rem] font-medium text-(--ui-text-secondary) transition-colors duration-150 ease-out [-webkit-app-region:no-drag] hover:bg-[color-mix(in_srgb,var(--ui-base)_8%,transparent)] hover:text-foreground hover:transition-none',
              active &&
                'border-(--ui-stroke-tertiary) border-l-2 border-l-(--bm-primary) bg-(--ui-control-active-background) text-foreground shadow-none hover:border-(--ui-stroke-tertiary)!',
              !isInteractive &&
                'cursor-default hover:border-transparent hover:bg-transparent hover:text-inherit'
            )}
            onClick={() => {
              // A plain new session lands in whatever profile the live
              // gateway is on (= the active switcher context). null —>
              // no swap. The switcher header is the single place to
              // change which profile that is.
              if (isNewSession) {
                onNewSessionIntent()
              }

              if (item.id === 'disconnect') {
                onDisconnectIntent()
              }

              onNavigate(item)
            }}
            tooltip={
              item.keybindActionId
                ? {
                    children: (
                      <TipKeybindLabel actionId={item.keybindActionId} text={label(item)} />
                    )
                  }
                : label(item)
            }
            type="button"
          >
            <item.icon className="size-4 shrink-0 text-(--ui-text-tertiary)" />
            {/* I1: pointer-events-none — the label must never intercept clicks. */}
            <span className="pointer-events-none min-w-0 flex-1 truncate">{label(item)}</span>
            {isNewSession && (
              <KbdGroup
                className={cn('ml-auto opacity-55', newSessionKbdFlash && 'opacity-100!')}
                keys={newSessionKbd}
                size="sm"
              />
            )}
          </SidebarMenuButton>
        )

        // New session + route-backed pages can open in a split —>
        // right-click for the directional "Open in split" submenu.
        return (
          <SidebarMenuItem key={item.id}>
            {isNewSession || item.route ? (
              <ContextMenu>
                <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
                <ContextMenuContent aria-label={label(item)}>
                  <SplitSubmenu
                    kit={CONTEXT_SPLIT_KIT}
                    label={openInSplitLabel}
                    onSplit={dir => {
                      if (isNewSession) {
                        onNewSessionSplit(dir)
                      } else if (item.route) {
                        onOpenRouteSplit(item.route, dir)
                      }
                    }}
                  />
                </ContextMenuContent>
              </ContextMenu>
            ) : (
              button
            )}
          </SidebarMenuItem>
        )
      })}
    </SidebarMenu>
  )
}
