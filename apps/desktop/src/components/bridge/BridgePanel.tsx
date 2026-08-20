import { useStore } from '@nanostores/react'
import { memo, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import {
  $bridgeBusy,
  $bridgeStatus,
  bridgeConfirm,
  bridgeControl,
  refreshBridgeStatus,
  subscribeBridgeEvents
} from '@/store/e5-bridge'

// ---------------------------------------------------------------------------
// E5 Chrome bridge control panel. Read-only toward the browser kernel: it only
// shows the MCP-server/bridge lifecycle (connection, circuit, whitelist) and
// lets the human start/stop the bridge or approve a pending write operation.
// ---------------------------------------------------------------------------

const STATUS_DOT = {
  connected: 'bg-(--ui-green)',
  stopped: 'bg-(--ui-text-quaternary)',
  error: 'bg-(--dt-destructive)'
} as const

type BridgePhase = 'connected' | 'stopped' | 'error'

function phaseOf(status: ReturnType<typeof $bridgeStatus.get>): BridgePhase {
  if (!status.running) {return 'stopped'}

  if (status.circuit) {return 'error'}

  return 'connected'
}

export const BridgePanel = memo(function BridgePanel() {
  const status = useStore($bridgeStatus)
  const busy = useStore($bridgeBusy)
  const [confirmToken, setConfirmToken] = useState('')
  const [feedback, setFeedback] = useState<string | null>(null)

  // Initial fetch + keep live via main-process lifecycle events.
  useEffect(() => {
    void refreshBridgeStatus()

    return subscribeBridgeEvents()
  }, [])

  const phase = phaseOf(status)

  const onToggle = async () => {
    setFeedback(null)

    if (status.running) {
      const r = await bridgeControl('stop')
      setFeedback(r.ok ? '桥接已停止' : r.error)
    } else {
      const r = await bridgeControl('start')
      setFeedback(r.ok ? '桥接已启动' : r.error)
    }
  }

  const onConfirm = async (approve: boolean) => {
    const token = confirmToken.trim()

    if (!token) {
      setFeedback('请先粘贴确认令牌')

      return
    }

    setFeedback(null)
    const r = await bridgeConfirm(token, approve)
    setFeedback(r.ok ? (approve ? '已确认，写操作已执行' : '已拒绝该写操作') : r.error || '确认失败')
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
      <header className="flex items-center gap-2">
        <Codicon aria-hidden className="text-primary" name="globe" size="1rem" />
        <h1 className="text-sm font-semibold">Chrome 桥接</h1>
        <span
          aria-label={`桥接状态：${phase}`}
          className={cn(
            'ml-auto inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[0.6875rem] font-medium',
            phase === 'connected' && 'bg-(--ui-green)/10 text-(--ui-green)',
            phase === 'stopped' && 'bg-(--ui-bg-quaternary) text-(--ui-text-tertiary)',
            phase === 'error' && 'bg-(--dt-destructive)/10 text-(--dt-destructive)'
          )}
        >
          <span aria-hidden className={cn('size-1.5 rounded-full', STATUS_DOT[phase])} />
          {phase === 'connected' ? '已连接' : phase === 'error' ? '熔断' : '未启动'}
        </span>
      </header>

      <section aria-label="桥接控制">
        <Button disabled={busy} onClick={() => void onToggle()} size="sm" type="button">
          {status.running ? (
            <Codicon aria-hidden name="debug-stop" size="0.8125rem" />
          ) : (
            <Codicon aria-hidden name="play" size="0.8125rem" />
          )}
          {status.running ? '停止桥接' : '启动桥接'}
        </Button>
      </section>

      {status.circuit && (
        <section
          aria-label="风控熔断"
          className="rounded-md border border-destructive/35 bg-[color-mix(in_srgb,var(--dt-card)_96%,var(--dt-destructive)_4%)] px-3 py-2"
        >
          <div className="flex items-center gap-1.5 text-xs font-semibold text-destructive">
            <Codicon aria-hidden name="shield" size="0.8125rem" />
            已熔断，自动操作已停止
          </div>
          <div className="mt-1 text-xs leading-relaxed text-(--ui-text-secondary)">
            原因：{status.circuit.reason}
            <br />
            请人工接管浏览器；冷却后可重新启动桥接恢复。
          </div>
        </section>
      )}

      <section aria-label="连接详情">
        <div className="mb-1 text-[0.6875rem] font-semibold tracking-wide text-(--ui-text-tertiary) uppercase">
          连接详情
        </div>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-md border border-(--ui-stroke-tertiary) bg-(--ui-bg-quaternary) px-3 py-2 text-xs">
          <dt className="text-(--ui-text-tertiary)">桥接进程</dt>
          <dd className="font-mono text-(--ui-text-primary)">{status.running ? '运行中' : '已停止'}</dd>
          <dt className="text-(--ui-text-tertiary)">已连接扩展</dt>
          <dd className="font-mono text-(--ui-text-primary)">{status.connected} 个</dd>
          <dt className="text-(--ui-text-tertiary)">本地端口</dt>
          <dd className="font-mono text-(--ui-text-primary)">{status.port ?? '—'}</dd>
        </dl>
      </section>

      <section aria-label="站点白名单">
        <div className="mb-1 text-[0.6875rem] font-semibold tracking-wide text-(--ui-text-tertiary) uppercase">
          站点白名单
        </div>
        {status.whitelist.length > 0 ? (
          <ul className="flex flex-col gap-1 rounded-md border border-(--ui-stroke-tertiary) bg-(--ui-bg-quaternary) px-3 py-2">
            {status.whitelist.map(pattern => (
              <li className="truncate font-mono text-xs text-(--ui-text-primary)" key={pattern}>
                {pattern}
              </li>
            ))}
          </ul>
        ) : (
          <div className="rounded-md border border-dashed border-(--ui-stroke-tertiary) px-3 py-4 text-center text-xs text-(--ui-text-tertiary)">
            暂无白名单配置
          </div>
        )}
      </section>

      <section aria-label="写操作确认">
        <div className="mb-1 text-[0.6875rem] font-semibold tracking-wide text-(--ui-text-tertiary) uppercase">
          写操作确认
        </div>
        <div className="flex flex-col gap-2">
          <Input
            aria-label="确认令牌"
            className="h-7 font-mono text-xs"
            onChange={event => setConfirmToken(event.currentTarget.value)}
            placeholder="粘贴 PENDING_CONFIRM 返回的令牌"
            spellCheck={false}
            value={confirmToken}
          />
          <div className="flex gap-2">
            <Button
              className="flex-1"
              disabled={busy || !confirmToken.trim()}
              onClick={() => void onConfirm(true)}
              size="sm"
              type="button"
              variant="secondary"
            >
              <Codicon aria-hidden name="check" size="0.8125rem" />
              确认执行
            </Button>
            <Button
              className="flex-1"
              disabled={busy || !confirmToken.trim()}
              onClick={() => void onConfirm(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              <Codicon aria-hidden name="close" size="0.8125rem" />
              拒绝
            </Button>
          </div>
        </div>
      </section>

      {feedback && (
        <div
          aria-live="polite"
          className="rounded-md border border-(--ui-stroke-secondary) bg-(--ui-bg-quaternary) px-3 py-2 text-xs text-(--ui-text-primary)"
          role="status"
        >
          {feedback}
        </div>
      )}
    </div>
  )
})
