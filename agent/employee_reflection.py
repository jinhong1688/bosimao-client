"""Bounded employee reflection gate over observable response evidence."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from typing import Any

_EMPLOYEE_FLAG = "BOSIMAO_EMPLOYEE_HARNESS"
_COMPLETION = re.compile(
    r"(?:\b(?:completed|done|delivered|verified|success(?:ful(?:ly)?)?)\b|"
    r"完成|已完成|交付完成|验证通过|测试通过|已通过|通过|成功|可以交付)",
    re.IGNORECASE,
)
_EVIDENCE = re.compile(
    r"(?:\b(?:sha-?256\s*[:=]?\s*[0-9a-f]{64}|exit\s*code\s*[:=]?\s*-?\d+|"
    r"\d+\s+(?:passed|tests?\s+passed)|receipt\s*[#:]\s*\w+|"
    r"not\s+verified|verification\s+pending)\b|"
    r"[0-9a-f]{64}|\d+\s*项?测试通过|退出码\s*[:：]?\s*-?\d+|"
    r"凭证\s*[#：:]\s*\w+|未验证|待验证)",
    re.IGNORECASE,
)
_FAILURE = re.compile(
    r"(?:\b(?:error|failed|failure|exception|timeout|denied|blocked)\b|"
    r"错误|失败|异常|超时|拒绝|阻断)",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class ReflectionDecision:
    action: str  # pass | reflect_once | block
    reason: str
    nudge: str | None = None


def reset_turn(agent: Any) -> None:
    """Reset the one-shot budget at the start of every user turn."""
    agent._employee_reflection_nudges = 0


def enabled() -> bool:
    return os.environ.get(_EMPLOYEE_FLAG, "").strip().lower() in {"1", "true", "yes", "on"}


def _observable_tool_failure(messages: list[dict[str, Any]]) -> bool:
    for message in reversed(messages[-20:]):
        if message.get("role") != "tool":
            continue
        content = message.get("content")
        if isinstance(content, str):
            try:
                structured = json.loads(content)
            except (TypeError, ValueError):
                structured = None
            if isinstance(structured, dict):
                if structured.get("success") is False:
                    return True
                error = structured.get("error")
                if error not in (None, "", False, [], {}):
                    return True
                continue
            text = content
        elif isinstance(content, dict):
            if content.get("success") is False:
                return True
            error = content.get("error")
            if error not in (None, "", False, [], {}):
                return True
            continue
        else:
            text = str(content or "")
        if _FAILURE.search(text):
            return True
    return False


def assess(
    *,
    final_response: str,
    messages: list[dict[str, Any]],
    attempts: int,
) -> ReflectionDecision:
    """Decide from observable facts only; never inspect hidden reasoning."""
    if not enabled():
        return ReflectionDecision("pass", "employee_reflection_disabled")
    text = str(final_response or "").strip()
    claims_completion = bool(_COMPLETION.search(text))
    cites_evidence = bool(_EVIDENCE.search(text))
    tool_failed = _observable_tool_failure(messages)
    reason = None
    if claims_completion and not cites_evidence:
        reason = "completion_without_evidence"
    elif claims_completion and tool_failed and not re.search(r"未验证|待验证|not verified|blocked", text, re.I):
        reason = "completion_conflicts_with_tool_failure"
    if reason is None:
        return ReflectionDecision("pass", "observable_contract_satisfied")
    if attempts >= 1:
        return ReflectionDecision("block", reason)
    nudge = (
        "Re-check the attempted answer against observable tool results and evidence. "
        "Do not repeat external actions or expand authority. Return a corrected business status "
        "that distinguishes attempted, executed, and independently verified work; cite concrete "
        "evidence when available, otherwise state that the result is not verified. Do not reveal "
        "hidden reasoning."
    )
    return ReflectionDecision("reflect_once", reason, nudge)


def blocked_response(reason: str) -> str:
    return (
        "当前结果未通过证据一致性检查，状态为未验证。"
        "已安全停止继续尝试；需要补充可核验业务证据后再继续。"
        f"（原因：{reason}）"
    )
