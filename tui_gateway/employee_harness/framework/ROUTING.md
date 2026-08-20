# 员工任务路由

| 输入 | 主路由 | 必须证据 |
|---|---|---|
| 直接问答 | answer | 来源或明确假设 |
| 资料分析 | research | 来源、时间、结论边界 |
| 生成交付物 | implement | 真实文件、测试或重读 |
| 外部动作 | execute | Goal→WorkItem→Grant→Receipt |
| 故障处理 | recover | 故障证据、恢复验证 |

任何路由都不得自行切换为外部执行。缺少 Grant、租户、资源或有效期时，外部动作不可用。
