import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { $cronJobs } from '@/store/cron'
import { CRON_ROUTE } from '@/app/routes'

/**
 * Bosimao 自动化 customer page (波斯猫风格客户页).
 * Lists the scheduled automation jobs (自动化/cron) in plain Chinese; the
 * Hermes-native cron surface remains for advanced scheduling.
 */
export function BosimaoAutomationPage() {
  const jobs = useStore($cronJobs)

  return (
    <div className="mx-auto flex h-full w-full max-w-3xl flex-col gap-4 overflow-y-auto p-6">
      <div className="flex items-center gap-2">
        <Codicon name="clock" />
        <h1 className="text-lg font-semibold">自动化</h1>
      </div>
      <p className="text-xs text-muted-foreground">
        自动化任务让员工定时干活：每日日报、定时抓取、定时提醒等。到点自动运行，不用你盯着。
      </p>

      <div className="rounded-lg border p-4">
        <h2 className="mb-2 text-sm font-semibold">任务（{jobs.length}）</h2>
        {jobs.length === 0 ? (
          <div className="rounded-md bg-accent/30 px-3 py-2 text-xs text-muted-foreground">
            还没有自动化任务。点击「管理自动化」去创建。
          </div>
        ) : (
          <div className="flex flex-col gap-2 text-xs">
            {jobs.map(job => (
              <div key={job.id} className="flex items-center justify-between rounded-md bg-accent/30 px-3 py-2">
                <span className="truncate">{job.name || job.id}</span>
                <span className="ml-2 shrink-0 text-muted-foreground">{job.schedule_display || job.schedule?.display || job.schedule?.expr || ''}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <Button
          size="sm"
          type="button"
          onClick={() => {
            window.location.hash = `#${CRON_ROUTE}`
          }}
        >
          管理自动化（定时任务）
        </Button>
      </div>
    </div>
  )
}
