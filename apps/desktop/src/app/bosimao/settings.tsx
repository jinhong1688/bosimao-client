import { useNavigate } from 'react-router-dom'

import { IntegrationSettings } from '@/app/bosimao/integration-settings'
import { Codicon } from '@/components/ui/codicon'

/**
 * Bosimao 模型与集成设置：模型（所有员工继承）+ 社交平台连接（飞书/微信等）。
 * 员工知识库已移出到「员工」页（每员工独立档案，更贴近使用场景）。
 *
 * 模型配置统一走 Hermes 原生完整设置（42 个服务商 + 就地填 Key / 接口地址 +
 * 辅助模型 / 压缩），不再维护一份自创的、硬编码几个模型商的简化表单。
 */
export function BosimaoSettingsPage() {
  const navigate = useNavigate()

  return (
    <div className="mx-auto flex h-full w-full max-w-4xl flex-col gap-4 overflow-y-auto p-6">
      <div className="flex items-center gap-2">
        <Codicon name="settings-gear" />
        <h1 className="text-lg font-semibold">模型与集成设置</h1>
      </div>
      <p className="text-xs text-muted-foreground">
        模型配置一次，所有员工自动继承；连接社交平台后，员工就能通过平台收发消息、推送日报。
      </p>

      <section className="rounded-lg border p-4">
        <h2 className="mb-2 text-sm font-semibold">模型设置</h2>
        <p className="mb-3 text-xs text-muted-foreground">
          配置主模型、辅助任务模型（副模型）、压缩参数，以及各服务商的 API Key 与接口地址。
          支持 40+ 服务商；未配置的服务商可就地粘贴 Key 或填写自定义接口地址激活。
        </p>
        <button
          className="rounded-md bg-primary px-3 py-1.5 text-xs text-primary-foreground"
          onClick={() => navigate('/settings')}
          type="button"
        >
          打开模型设置
        </button>
      </section>

      <section className="rounded-lg border p-4">
        <h2 className="mb-2 text-sm font-semibold">连接社交平台</h2>
        <p className="mb-3 text-xs text-muted-foreground">
          连接飞书、微信、钉钉等平台，员工就能通过平台收发消息、推送日报。填好凭证后点“保存”，可先“测试连接”确认。
        </p>
        <IntegrationSettings />
      </section>
    </div>
  )
}
