# 拓全栈 · 经验沉淀

> 每次任务结束后更新本文件，追加式（不覆盖旧条目）。格式：日期 | 任务 | 结论 | 教训/可复用点。

## 2026-08-10 | 员工 Bundle 机制包建设

- 结论：员工=完整机制包（soul/memories/hooks/skills/能力引用），能力资产按引用运行时读取，不复制不固化。
- 教训：manifest 自签名（canonical unsigned hash）不可手改——改任何身份字段必须重算三件套并同步锚；Windows 下目录 rename 被锁时用 cp 覆盖。
- 可复用：发布身份一致性 = sourceSha + manifestSha(自签名) + treeSha 三件套同源生成；验证客户端启动必须看真实后端标志（install stamp），进程存在≠启动成功。
