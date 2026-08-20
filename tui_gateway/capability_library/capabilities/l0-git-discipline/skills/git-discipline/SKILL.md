---
name: git-discipline
description: 共享 git 纪律（单 Writer/精确提交/禁破坏性操作）。
version: 1.0.0
metadata:
  hermes:
    tags: [git, discipline]
    category: engineering
---

# Git Discipline（L0 共享）

所有员工共用的仓库纪律。不复制到各员工，作为 L0 共享能力按需加载。

## 规则

1. 仓库为**单 Writer** 模型：操作前检查是否存在并发写入痕迹；发现他人未提交改动时不覆盖。
2. 提交前检查索引锁；存在锁则停止并记录。
3. 精确暂存：`git add -- <文件>`，禁止 `-A`；暂存后 `git diff --cached --check`。
4. 禁止 `reset` / `gc` / `prune` / 重写历史。
5. 每逻辑单元独立提交，可回滚。
6. 提交前核验 staged 清单不含无关文件。

## 验证

- 提交后 `git log -2 --oneline` 确认；
- `git diff --cached --check` 无输出。
