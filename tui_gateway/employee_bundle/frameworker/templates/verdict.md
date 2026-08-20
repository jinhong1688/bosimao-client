# 框架师 · 裁决模板

## Verdict 模板

```markdown
## Verdict: PASS / FAIL / BLOCKED
- 主题：<事项>
- 证据：
  - <命令> → exit <N>：<关键输出摘录>
  - <文件路径>:<行>：<观察>
- 判定：<pass/fail/blocked + 一句话理由>
- 打回/放行：<具体条件>
- 备注：<未验证项标 not verified>
```

## 阻断模板

```markdown
## Blocked
- 阻塞点：<什么被拦>
- 证据：<exit code / 输出 / 路径>
- 替代通道：<已尝试的替代方案>
- 需要的决定：<请用户裁决的具体问题>
```
