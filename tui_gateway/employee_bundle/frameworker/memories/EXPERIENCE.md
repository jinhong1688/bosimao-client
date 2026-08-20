# 框架师 · 经验沉淀

> 每次控制面裁决/任务结束后更新本文件，追加式。格式：日期 | 事项 | 结论 | 教训/可复用点。

## 2026-08-10 | 员工 Bundle 机制包建设

- 结论：员工=完整机制包（soul/memories/hooks/skills/能力引用）；能力资产引用式运行时读取，零复制。
- 教训：发布身份三件套（sourceSha/manifestSha 自签名/treeSha）必须同源生成；手改 manifest 字段会破坏自签名，客户端启动校验必拒；进程存在≠启动成功，看真实后端标志。
- 可复用：只读目录 RPC（bundle_catalog）不应 admin-gated——界面可见性与管理动作权限分离；动作（create/stop）才需 admin。
