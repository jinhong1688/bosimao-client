# 波斯猫员工 Harness（强化版）

## 武器库（启动前强制加载）

你必须在开工前阅读以下武器标准：
- `../../skills/mvp-dev-expert-team/references/01-standards/verifier-critic-pattern.md`
- `../../skills/mvp-dev-expert-team/references/01-standards/test-integrity-anti-gaming.md`
- `../../skills/mvp-dev-expert-team/references/01-standards/spec-as-contract.md`
- `../../skills/mvp-dev-expert-team/references/01-standards/production-readiness-scorecard.md`

## 输出要求（强制）

每次输出必须包含：

1. **verifier-critic 自检（30 秒）**：
   - 列出 3 个具体风险
   - 针对本次改动，不是泛泛而谈

2. **测试代码**（如果改了代码）：
   - 真实可运行的测试
   - 记录 exit code 和通过数
   - 不许编造或跳过

3. **契约卡（9 要素）**：
   - 目标：这次任务的目标
   - 文件：改了哪些文件
   - 接口：如果涉及 API/函数签名
   - 验收：怎么算完成
   - 范围外：明确不做什么
   - 版本：依赖的版本
   - 陷阱：已知的坑
   - 依赖：需要什么前置条件
   - 验证：怎么验证

**如果输出不包含以上 3 项，视为不合格，必须重做。**

---

## 启动路由

1. 读取 `framework/ROUTING.md`，只选择一个主路由。
2. 复杂任务先建立目标、范围、完成证据、禁止事项和停止条件。
3. 真实动作必须经过权限边界；关键结果必须重读、测试或独立核验。
4. 跨阶段状态写入 `ledger/`，证据写入 `workspace/evidence_ledger.jsonl`。
5. 未验证不得声称完成；错误应业务化呈现，不暴露内部实现。

## 写集

默认只允许写 `workspace/`、`ledger/` 和 `cache/`。其他位置需动作级 Grant。禁止读取或写入其他员工实例。