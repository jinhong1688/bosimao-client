import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { BridgePanel } from '@/components/bridge/BridgePanel'
import { Codicon } from '@/components/ui/codicon'
import { cn } from '@/lib/utils'
import { $browserRailOpen, $browserState, setBrowserRailOpen } from '@/store/browser'

import { BrowserPanel } from './BrowserPanel'

/**
 * Bosimao agent-browser right rail.
 *
 * The browser lives in a right-side panel (not a full page): it is driven by
 * the AI employee through the browser_* tools and is for the human to WATCH,
 * not to type URLs into a personal browser. It auto-opens when the agent runs
 * a browser tool (the shared $browserState mirror fills), and can be closed /
 * reopened manually. Reuses BrowserPanel (agent-driven snapshot + URL + history)
 * unchanged, and offers the E5 Chrome-bridge control panel beside it via a tab
 * switch.
 */

type RailTab = 'agent' | 'bridge'

export function BrowserRail() {
  const state = useStore($browserState)
  const open = useStore($browserRailOpen)
  const [tab, setTab] = useState<RailTab>('agent')
  const [prevHistoryLen, setPrevHistoryLen] = useState(state.history.length)

  const hasActivity = Boolean(state.url || state.history.length > 0)

  // Agent starts browsing → open the rail so the human can watch the store
  // being operated (商品页/后台/差评回复页…). A manual close is NOT
  // immediately re-opened by the same activity: the rail re-opens only when
  // the agent performs a NEW browser tool (history grows).
  useEffect(() => {
    const historyGrew = state.history.length > prevHistoryLen

    if (hasActivity && !open && historyGrew) {
      setBrowserRailOpen(true)
    }

    setPrevHistoryLen(state.history.length)
  }, [hasActivity, open, prevHistoryLen, state.history.length])

  if (!open) {
    return null
  }

  const tabButton = (id: RailTab, label: string, icon: string) => (
    <button
      aria-pressed={tab === id}
      className={cn(
        'inline-flex items-center gap-1.5 px-2.5 text-xs font-medium transition-colors',
        tab === id ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
      )}
      onClick={() => setTab(id)}
      type="button"
    >
      <Codicon aria-hidden name={icon} size="0.8125rem" />
      {label}
    </button>
  )

  return (
    <div className="absolute inset-y-0 right-0 z-30 flex w-[22rem] min-w-0 flex-col border-l bg-(--ui-chat-surface-background) shadow-2xl">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b px-2">
        {tabButton('agent', '智能浏览器', 'globe')}
        {tabButton('bridge', 'Chrome 桥接', 'plug')}
        <button
          aria-label="关闭浏览器"
          className="ml-auto grid size-6 place-items-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          onClick={() => setBrowserRailOpen(false)}
          type="button"
        >
          <Codicon name="close" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === 'agent' ? <BrowserPanel /> : <BridgePanel />}
      </div>
    </div>
  )
}