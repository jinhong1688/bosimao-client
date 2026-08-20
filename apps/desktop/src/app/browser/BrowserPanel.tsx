import { useStore } from '@nanostores/react'
import { memo, type FormEvent, useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { $browserState, subscribeBrowserToolEvents } from '@/store/browser'
import { $gateway } from '@/store/gateway'
import { $activeSessionId } from '@/store/session'

// ---------------------------------------------------------------------------
// Prompt construction — the panel is read-only toward the browser kernel. It
// never calls browser_* itself (and can't bypass the backend's SSRF / private-
// address / secret-in-URL guards); it just instructs the agent, whose turn then
// runs the real tool through the normal tool pipeline.
// ---------------------------------------------------------------------------

export function browserNavigatePrompt(url: string): string {
  return `请使用 browser_navigate 打开 ${url.trim()}，然后获取页面快照并汇报。`
}

export function browserSnapshotPrompt(): string {
  return '请使用 browser_snapshot 获取当前页面的快照并汇报。'
}

export function browserBackPrompt(): string {
  return '请使用 browser_back 后退一页，然后获取快照并汇报。'
}

export function browserRefreshPrompt(url: string): string {
  const trimmed = url.trim()

  return trimmed
    ? `请使用 browser_navigate 重新加载 ${trimmed}，然后获取页面快照并汇报。`
    : browserSnapshotPrompt()
}

export function browserScreenshotPrompt(): string {
  return '请使用 browser_screenshot 获取当前页面的截图（真实画面），然后汇报。'
}

/** Default prompt.submit door: target the active chat runtime session; mint a
 *  minimal desktop session when the user opens the panel without one. */
export async function submitBrowserPrompt(text: string): Promise<void> {
  const gateway = $gateway.get()

  if (!gateway) {
    throw new Error('网关不可用')
  }

  let sessionId = $activeSessionId.get()

  if (!sessionId) {
    const created = await gateway.request<{ session_id?: string }>('session.create', { source: 'desktop' })
    sessionId = created?.session_id || null
  }

  if (!sessionId) {
    throw new Error('没有可用于运行浏览器指令的活动会话')
  }

  await gateway.request('prompt.submit', { session_id: sessionId, text })
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export interface BrowserPanelProps {
  /** Submit an instruction for the agent to run a browser tool. Injectable for
   *  tests; defaults to {@link submitBrowserPrompt}. */
  submitPrompt?: (text: string) => Promise<unknown>
}

const ACTION_BUTTON =
  'h-7 gap-1.5 rounded-[2.5px] px-2.5 text-xs font-medium text-(--ui-text-secondary) hover:bg-(--ui-control-hover-background) hover:text-foreground'

export const BrowserPanel = memo(function BrowserPanel({ submitPrompt = submitBrowserPrompt }: BrowserPanelProps) {
  const state = useStore($browserState)
  const [urlInput, setUrlInput] = useState('')
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<null | string>(null)
  const [screenshotDataUrl, setScreenshotDataUrl] = useState<string | null>(null)
  const [screenshotError, setScreenshotError] = useState<string | null>(null)
  const submitRef = useRef(submitPrompt)

  useEffect(() => {
    submitRef.current = submitPrompt
  }, [submitPrompt])

  // Load the real page screenshot whenever the agent produces a new one.
  const screenshotPath = state.screenshotPath
  const screenshotAt = state.screenshotAt
  useEffect(() => {
    if (!screenshotPath) {
      setScreenshotDataUrl(null)
      return
    }
    const desktop = (window as { hermesDesktop?: { readFileDataUrl?: (p: string) => Promise<string> } }).hermesDesktop
    if (!desktop?.readFileDataUrl) {
      setScreenshotDataUrl(null)
      setScreenshotError('当前环境不支持读取截图')
      return
    }
    let cancelled = false
    desktop
      .readFileDataUrl(screenshotPath)
      .then(url => {
        if (!cancelled) {
          setScreenshotDataUrl(url)
          setScreenshotError(null)
        }
      })
      .catch(error => {
        if (!cancelled) {
          setScreenshotDataUrl(null)
          setScreenshotError(`截图读取失败：${String(error)}`)
        }
      })
    return () => {
      cancelled = true
    }
  }, [screenshotPath, screenshotAt])

  // Mirror the agent's browser_* completions while the panel is mounted; the
  // shared tap is refcounted, so a remount never double-ingests a frame.
  useEffect(() => subscribeBrowserToolEvents(), [])

  const run = async (text: string) => {
    setSending(true)
    setSendError(null)

    try {
      await submitRef.current(text)
    } catch (error) {
      setSendError(error instanceof Error ? error.message : String(error))
    } finally {
      setSending(false)
    }
  }

  const onNavigate = (event: FormEvent) => {
    event.preventDefault()
    const url = urlInput.trim()

    if (url) {
      setUrlInput('')
      void run(browserNavigatePrompt(url))
    }
  }

  const lastEvent = state.lastEvent
  const lastError = lastEvent && !lastEvent.success ? lastEvent.error ?? '浏览器工具执行失败' : null

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
      <header className="flex items-center gap-2">
        <Codicon aria-hidden className="text-primary" name="globe" size="1rem" />
        <h1 className="text-sm font-semibold">智能浏览器</h1>
        {lastEvent && (
          <span
            aria-label={`最近浏览器事件：${lastEvent.tool}`}
            className={cn(
              'ml-auto inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.6875rem] font-medium',
              lastEvent.success ? 'bg-(--ui-green)/10 text-(--ui-green)' : 'bg-(--dt-destructive)/10 text-(--dt-destructive)'
            )}
          >
            <Codicon aria-hidden name={lastEvent.success ? 'check' : 'error'} size="0.6875rem" />
            {lastEvent.tool}
          </span>
        )}
      </header>

      <form className="flex items-center gap-2" onSubmit={onNavigate}>
        <Input
          aria-label="网址"
          className="h-7 flex-1 text-xs"
          onChange={event => setUrlInput(event.currentTarget.value)}
          placeholder="https://example.com"
          spellCheck={false}
          value={urlInput}
        />
        <Button disabled={sending || !urlInput.trim()} size="sm" type="submit">
          导航
        </Button>
      </form>

      <div className="flex flex-wrap items-center gap-1.5">
        <button
          className={cn(ACTION_BUTTON, 'inline-flex items-center')}
          disabled={sending}
          onClick={() => void run(browserSnapshotPrompt())}
          type="button"
        >
          <Codicon aria-hidden name="file-code" size="0.8125rem" />
          快照
        </button>
        <button
          className={cn(ACTION_BUTTON, 'inline-flex items-center')}
          disabled={sending}
          onClick={() => void run(browserScreenshotPrompt())}
          type="button"
        >
          <Codicon aria-hidden name="camera" size="0.8125rem" />
          截图
        </button>
        <button
          className={cn(ACTION_BUTTON, 'inline-flex items-center')}
          disabled={sending}
          onClick={() => void run(browserBackPrompt())}
          type="button"
        >
          <Codicon aria-hidden name="arrow-left" size="0.8125rem" />
          后退
        </button>
        <button
          className={cn(ACTION_BUTTON, 'inline-flex items-center')}
          disabled={sending}
          onClick={() => void run(browserRefreshPrompt(state.url))}
          type="button"
        >
          <Codicon aria-hidden name="refresh" size="0.8125rem" />
          刷新
        </button>
        {sending && (
          <span className="ml-1 inline-flex items-center gap-1 text-[0.6875rem] text-(--ui-text-tertiary)">
            <Codicon aria-hidden className="codicon-modifier-spin" name="sync" size="0.6875rem" />
            正在指示代理…
          </span>
        )}
      </div>

      {(sendError ?? lastError) && (
        <div
          aria-live="polite"
          className="rounded-md border border-destructive/35 bg-[color-mix(in_srgb,var(--dt-card)_96%,var(--dt-destructive)_4%)] px-3 py-2 text-xs text-destructive"
          role="status"
        >
          {sendError ?? lastError}
        </div>
      )}

      <section aria-label="当前网址">
        <div className="mb-1 text-[0.6875rem] font-semibold tracking-wide text-(--ui-text-tertiary) uppercase">
          当前网址
        </div>
        <div className="truncate rounded-md border border-(--ui-stroke-tertiary) bg-(--ui-bg-quaternary) px-3 py-2 font-mono text-xs text-(--ui-text-primary)">
          {state.url || '— 尚无页面 —'}
        </div>
      </section>

      <section aria-label="真实画面">
        <div className="mb-1 flex items-center justify-between">
          <div className="text-[0.6875rem] font-semibold tracking-wide text-(--ui-text-tertiary) uppercase">
            真实画面
          </div>
          {screenshotDataUrl && (
            <span className="text-[0.6875rem] text-(--ui-text-tertiary)">代理最近一次截图</span>
          )}
        </div>
        {screenshotDataUrl ? (
          <img
            alt="浏览器当前真实画面"
            className="w-full rounded-md border border-(--ui-stroke-tertiary) bg-(--ui-bg-quaternary)"
            src={screenshotDataUrl}
          />
        ) : (
          <div className="rounded-md border border-dashed border-(--ui-stroke-tertiary) px-3 py-4 text-center text-xs text-(--ui-text-tertiary)">
            {screenshotError ?? '暂无画面 — 点「截图」让代理截取当前页面真实画面。'}
          </div>
        )}
      </section>

      <section aria-label="快照" className="flex min-h-0 flex-1 flex-col">
        <div className="mb-1 text-[0.6875rem] font-semibold tracking-wide text-(--ui-text-tertiary) uppercase">
          快照
        </div>
        <Textarea
          aria-label="浏览器快照文本"
          className="min-h-40 flex-1 resize-none font-mono text-xs leading-relaxed"
          placeholder="暂无快照 — 点击快照（或让代理打开网址），页面无障碍快照会显示在这里。"
          readOnly
          value={state.snapshotText}
        />
      </section>

      {state.history.length > 0 && (
        <section aria-label="历史">
          <div className="mb-1 text-[0.6875rem] font-semibold tracking-wide text-(--ui-text-tertiary) uppercase">
            历史
          </div>
          <ol className="flex flex-col gap-1">
            {state.history
              .slice()
              .reverse()
              .map((entry, index) => (
                <li
                  className="flex items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-(--ui-control-hover-background)"
                  key={`${entry.at}-${entry.tool}-${index}`}
                >
                  <Codicon
                    aria-hidden
                    className={entry.success ? 'text-(--ui-green)' : 'text-(--dt-destructive)'}
                    name={entry.success ? 'check' : 'error'}
                    size="0.75rem"
                  />
                  <span className="shrink-0 font-medium text-(--ui-text-secondary)">{entry.tool}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-(--ui-text-tertiary)">{entry.url}</span>
                  <span className="shrink-0 text-[0.6875rem] text-(--ui-text-tertiary)">
                    {new Date(entry.at).toLocaleTimeString()}
                  </span>
                </li>
              ))}
          </ol>
        </section>
      )}
    </div>
  )
})
