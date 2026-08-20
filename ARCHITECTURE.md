# Bosimao Client — 产品架构设计

> 本文档描述波斯猫客户端（Bosimao Client）的整体产品架构。波斯猫客户端是基于上游
> Hermes 桌面端（Hermes Agent Desktop，MIT License，Copyright (c) 2025 Nous Research）
> 的完整移植改造品：**前端 + 后端 + 桌面壳三件一体**。波斯猫团队在保留上游架构的
> 前提下，加入了商业化与岗位化治理能力（员工 Harness、启动门、发布链、品牌与权限
> 治理等）。上游衍生部分版权归上游所有，依据 MIT 许可证使用并保留署名。

## 1. 产品定位

波斯猫客户端是一个面向普通用户和企业的 **Windows 桌面应用**：一个人人可用的岗位化
AI 员工桌面。用户创建、管理和使用具备完整治理机制的岗位 AI 员工（电商运营、内容
创作、数据处理等），数据保存在本机，模型服务由用户自行配置（BYOK）。

关键设计决策：

- **桌面优先**：产品形态是桌面应用（Electron 壳），不是浏览器面板，也不内嵌 TUI。
- **本地优先**：对话、设置、员工知识库、店铺凭证默认保存在本机（`%LOCALAPPDATA%\Bosimao`），
  不上传。
- **岗位化员工**：按岗位模板创建员工（正式中文岗位名），每个员工拥有独立工作区、
  权限边界与交付凭证链。
- **治理内建**：员工启动前自动安装并校验完整运行机制包（Harness），缺失或篡改即
  阻断；客户端与内嵌运行时单包原子更新、绑定版本、重启生效、整体回滚。

## 2. 三件一体：职责边界

桌面应用由三个权威方构成，各自对一件事负责，接缝保持干净：

| 层 | 载体 | 权威职责 |
|---|---|---|
| **桌面壳** | `apps/desktop/electron/`（Electron 主进程） | 进程生命周期、原生文件系统/窗口、安装与更新、类型化能力桥 |
| **前端（渲染层）** | `apps/desktop/src/`（React） | 导航、呈现、临时交互状态 |
| **后端（智能体）** | 根级 Python 运行时包（见 §3） | 会话、工具、模型调用、流式输出 |

接缝规则：

- 渲染层永不直接触碰 Node/Electron；原生能力经由刻意设计的能力桥（capability
  bridge）到达，而不是通用逃生舱。
- 智能体行为只存在于网关（gateway）之后，绝不在 React 中重实现。
- 当某个改动模糊了接缝，那是坏味道——修接缝，不要加宽它。

## 3. 后端运行时构成

内嵌后端即“随包分发的智能体服务”，其顶层目录由 `runtime-file-policy.json`
（`apps/desktop/` 内）权威约束。主要包：

| 包 | 职责 |
|---|---|
| `hermes_cli/` | 后端服务主体（含 web 服务路由、会话、导入导出、客户端路由） |
| `tui_gateway/` | 网关层（员工注册表、工作区绑定、员工机制装配） |
| `gateway/` | 智能体网关（请求路由、模型编排） |
| `agent/` | 智能体核心（会话状态、凭据池、工具执行） |
| `acp_adapter/` | 自动化能力适配 |
| `tools/` | 工具集定义 |
| `providers/` | 模型服务提供方适配 |
| `skills/`、`optional-skills/`、`plugins/` | 员工技能与插件资产（岗位化能力） |
| `cron/`、`locales/` | 定时任务与本地化 |

根级运行时模块（`cli.py`、`run_agent.py`、`toolsets.py`、`utils.py` 等）与
`pyproject.toml` 一同构成 Python 侧的启动与打包入口。

## 4. 启动与就绪链

1. 桌面壳解析内嵌运行时路径并启动后端进程。
2. 后端进程启动 Web 服务并宣告就绪端口（`HERMES_BACKEND_READY`）。
3. 桌面壳等待端口宣告与 JSON-RPC 就绪契约，双保险等待器在挂载前即消费宣告，
   避免流事件被转发器独吞导致超时（见 `apps/desktop/electron/backend-ready.ts`）。
4. 就绪后渲染层进入会话界面。

## 5. 员工机制（Harness）

- 每个员工在启动前默认安装并核验完整 Harness（机制包），缺失或篡改必须阻断，
  禁止“裸员工”。
- 员工记录携带机制清单摘要（manifest sha256），后端按代码内置锚点校验，
  双层约束防版本错位。
- 员工拥有独立工作区、权限边界与交付凭证链（工作单、交付凭证账本）。

## 6. 更新与发布链

- 客户端与内嵌后端运行时**单包原子更新**：绑定版本、重启生效、整体回滚。
- 发布门禁强制：更新地址、运行时来源、清单与签名证书齐备才允许打包（内部构建
  可用跳过签名开关）。
- 更新渠道与回滚链见 `apps/desktop/scripts/`（stage/打包 CLI）。

## 7. 构建与测试

```bash
# 前端/桌面壳依赖
cd apps/desktop && npm install

# 后端运行时来源与清单由发布门禁校验（环境变量注入）
#   BOSIMAO_RUNTIME_SOURCE / BOSIMAO_RUNTIME_MANIFEST / BOSIMAO_RUNTIME_AUTHORITY

# 开发模式
npm run dev

# 测试（前端单测 / 契约 / 桌面壳机制测试）
npm test
```

测试分层：前端单元测试（Vitest）、契约测试、桌面壳后端就绪机制测试
（`backend-ready.test.ts`，真流机制覆盖：修复序 + 反事实钉）、E2E（Playwright）。

## 8. 目录结构

```
apps/
  desktop/              桌面客户端（Electron 壳 + 前端 + 构建链 + 运行时文件策略）
  shared/               共享前端库（@hermes/shared，desktop 依赖）
  control-center/       客户管理界面（admin 表面）
  bootstrap-installer/  签名安装器（上游衍生）
hermes_cli/ … tui_gateway/ … gateway/ … agent/ …   后端运行时包（根级）
cli.py / run_agent.py / toolsets.py / utils.py …   后端根级模块
pyproject.toml / setup.py                           后端打包入口
```

## 9. 许可证与署名

- 本仓库中源自上游 Hermes 的代码：**MIT License**（Copyright (c) 2025 Nous Research），
  见 `LICENSE`。
- 波斯猫改造部分：依据 `LICENSE` 中「波斯猫 AI 使用条款」授权使用。
- 本项目不得被表述为从零原创的桌面客户端实现。
