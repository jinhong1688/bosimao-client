# 波斯猫桌面端（bosimao-desktop）更新日志

本文件记录波斯猫桌面端（apps/desktop）的版本变更。版本对齐
docs/operations/2026-08-03-versioning-release-policy.md（SemVer）。

> E5 正式卡采用「先记录条目、版本号由 PM/Owner 集成节点统一 bump」策略：
> 本文件记录 E5 收编内容，desktop package.json 版本号保持 0.1.1 不动。

## [0.1.5-rc] - 2026-08-13

### 修复
- **群聊修复链合并**（P1/P2 两线合一）：终态任务拒绝消息；项目室投影统一收敛到
  apps/shared（去重+双适配链共享排序）；员工准备仅创建 stopped 状态、bundle 声明工具
  缺失时权限收敛空集（fail-closed）
- **e5-bridge ESM 修复**：__dirname 在 ESM 上下文替换为 MODULE_DIR，桥接模块路径
  随打包目录解析
- **control-center 项目室只读**：readOnly 视图，不开放写入

### 变更
- 发布权威（release authority）按契约推进：0.1.4-rc authority 冻结归档，
  0.1.5-rc 新 authority epoch1/local 起步

## [E5 0.5.0-rc] - 2026-08-07（收编条目，版本号待集成节点 bump）

### 新增
- **E5 Chrome 桥接模块收编**（`e5-bridge/`，39 文件，自 e5-proto 搬迁）：
  - MV3 扩展（extension/）：登录态接管、快照/截图/受限操作，无云端透传，验证码/风控自动熔断
  - 自研 MCP server（mcp-server/）：127.0.0.1 ephemeral + per-run secret（0600）、
    站点白名单、高危词硬拦截、三层审计日志、读写限频（读≤30/写≤6 每分钟 + 5s±30% 抖动）
  - native-host（SEA 打包 exe + install.js）：Chrome/Edge NativeMessaging 注册
    （含 Wow6432Node/Chromium 覆盖），host-manifest 安装时按实际目录重生成
  - 安装器链路：Edge 受管理策略 force-install（edge-policy-install.js）+
    stage-e5-bridge.mjs 构建期收编 + electron-builder extraResources 随安装器分发
  - 零运行时依赖；`"type":"commonjs"` 供 Electron 主进程直接 require
- **主进程 MCP bridge manager**（electron/e5-bridge-manager.ts）：
  spawn MCP server（ELECTRON_RUN_AS_NODE=1）、lockfile 读 port+secret
  （secret 不落日志/不过 IPC/不渲染）、stdio JSON-RPC 查 browser_status、
  SIGTERM→force-kill 双保险清理；IPC：hermes:e5-bridge:{status,control,confirm,event}
- **UI 桥接面板**（src/components/bridge/BridgePanel.tsx）：
  状态徽章（已连接/熔断/未启动）、启停、熔断横幅、白名单/限流展示、
  写操作人审确认卡（确认/拒绝）
- **浏览器右侧栏双 tab**（src/app/browser/rail.tsx）：智能浏览器 / Chrome 桥接

### 安全（封店红线零削弱）
- 凭据不落盘 / 仅 127.0.0.1 / 无外呼 / 频率上限实测
- 白名单拒绝 / 写人审 + 高危拦截 + 三层日志（P5 安全六项全部实测 PASS）

### 质量门
- typecheck：E5 文件 0 错误（仅保留基线 use-prompt-actions TS2345，主仓库同报）
- test:ui：11/11 PASS（rail 5 + BridgePanel 6）
- 单元测试：e5-bridge-manager 14/14 PASS
- e2e：27/27 PASS（P1-P6 全量复跑，0 FAIL）
- lint：E5 新增文件 0 错误 0 警告（main.ts 4 个 sort-imports 为基线遗留，非 E5 引入）
