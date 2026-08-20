# Bosimao Client（波斯猫客户端）

波斯猫客户端——面向普通用户和企业的**岗位化 AI 员工桌面产品**：一个人人可用的 Windows 桌面应用，让你创建、管理和使用具备完整治理机制的岗位 AI 员工（电商运营、内容创作、数据处理等），数据保存在本机，模型服务由你自行配置（BYOK）。

> **身份与来源声明（重要）**
>
> 本项目是基于 **Hermes 桌面端（Hermes Agent Desktop，MIT License，Copyright (c) 2025 Nous Research）** 的完整移植改造品：前端 + 后端 + 桌面壳三件一体。波斯猫团队在其之上进行了商业化与岗位化改造（员工 Harness、启动门、发布链、品牌与权限治理等）。
>
> - 上游衍生部分（桌面壳、前端框架、后端服务框架等）版权归上游所有，依据 MIT 许可证使用并保留署名；
> - 波斯猫改造部分指各模块中由波斯猫团队新增的商业化与治理能力；
> - 本项目不得被表述为从零原创的桌面客户端实现。

## 功能

- **岗位 AI 员工**：按岗位模板创建员工（正式中文岗位名），每个员工拥有独立工作区、权限边界与交付凭证链；
- **完整 Harness 治理**：启动前自动安装并校验完整运行机制包，缺失或篡改即阻断；
- **本地优先**：对话、设置、员工知识库、店铺凭证默认保存在本机（`%LOCALAPPDATA%\Bosimao`），不上传；
- **受控升级**：客户端与内嵌运行时单包原子更新、绑定版本、重启生效、整体回滚；
- **BYOK 模型服务**：模型服务由用户自行配置，框架本身不绑定任何模型供应商。

## 目录结构

```
apps/
  desktop/              桌面客户端（Electron 壳 + 前端 + 构建链）
  shared/               共享前端库（desktop 依赖）
  control-center/       客户管理界面
  bootstrap-installer/  签名安装器（上游衍生）
hermes_cli/ … tui_gateway/ … gateway/ … agent/ …   后端运行时包（根级）
cli.py / run_agent.py / toolsets.py / utils.py …   后端根级模块
pyproject.toml / setup.py                           后端打包入口
```

> 产品为**前端 + 后端 + 桌面壳三件一体**：`apps/desktop` 是桌面壳与前端，
> 根级 Python 包（`hermes_cli`、`tui_gateway`、`gateway`、`agent` 等）是内嵌
> 后端运行时源码，随桌面应用单包发布。架构详见 [`ARCHITECTURE.md`](./ARCHITECTURE.md)。

## 从源码构建

### 前置要求

- Node.js ≥ 20（含 npm）
- Python 3.11（含 venv）
- Windows 10/11

### 步骤

```bash
# 1. 安装前端依赖
cd apps/desktop
npm install

# 2. 准备后端运行时（详见 apps/desktop/scripts/）
#    运行时来源与清单由发布门禁校验，需配置环境变量：
#    BOSIMAO_RUNTIME_SOURCE / BOSIMAO_RUNTIME_MANIFEST / BOSIMAO_RUNTIME_AUTHORITY

# 3. 开发模式启动
npm run dev

# 4. 测试
npm test
```

## 许可证

- 本仓库中源自上游 Hermes 的代码：**MIT License**（Copyright (c) 2025 Nous Research），见 `LICENSE`；
- 波斯猫改造部分：依据 `LICENSE` 中「波斯猫 AI 使用条款」授权使用。

## 免责声明

本软件按「现状」提供，不附带任何明示或默示担保。使用本软件产生的任何后果由使用者自行承担。
