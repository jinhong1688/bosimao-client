# 员工工作证据格式

每条 JSONL 记录至少包含：

- `result`：业务结果或状态；
- `evidence`：可核验摘要或文件；
- `risk`：剩余风险；
- `reproduce`：复现或复核步骤；
- `created_at`：带时区时间。

不得写入凭据、原始私密日志或隐藏推理。
