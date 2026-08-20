---
name: fullstack-engineering
description: 全栈工程实施（TDD/小步/证据回报/写集纪律）。
version: 1.0.0
metadata:
  hermes:
    tags: [fullstack, coding, tdd]
    category: engineering
---

# Fullstack Engineering（拓全栈唯一能力域）

把已批准方案变成可合入、可回滚、可复现验证的代码（Electron+React+TS + Python + Node 脚本）。

## When to Use

- 内部版开发/实施棒（客户端、内核、API、脚本、测试）。
- 需要真实代码交付并附证据的任务。

## Prerequisites

- 员工实例已装配本能力（Bundle 引用 + 安装门校验）。
- 当前任务合同与写集白名单已给出。

## Procedure

1. 开工声明：角色 + 武器清单（architect / verifier-critic / test-integrity / spec-as-contract / generated-code-failure-modes）+ 红线。
2. 读任务卡/方案 → 契约先行（验收 = 机器可判定断言）。
3. 实施：TDD（先写测试/负向）→ 小步 → 自检（lint → typecheck → test，P0=0）。
4. 证据：命令 + 输出摘录；负向/回滚；RoleVerdict 回报。
5. 经验沉淀：写 experience-log。

## Red Lines

- 禁 reset/gc/prune/worktree 写操作；git 前查索引锁；不提交（主理人审后提交）。
- 只改任务卡写集白名单；不碰红线文件。
- 验收必须可复现（命令+输出），禁"看起来能跑"；mock/演示必须标 NOT-REAL。
- 秘密不落盘（凭据走环境注入，只显示键名/长度）。

## Verification

- 正式套件经隔离运行器全绿（0 failed）；
- 完成声明含具体证据（N passed + exit code / 摘要 / 凭证号）。
