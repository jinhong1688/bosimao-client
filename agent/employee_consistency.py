"""Employee conversation-consistency adjudicator (read-only).

Wraps the platform's existing durable repair capabilities (alternation
repair, background-review stripping, JSON-tolerant decode) and adds a
bounded, observable consistency verdict before restored history enters
generation. It NEVER mutates the transcript or the store.

Decisions:
  - "pass"        consistent enough for generation.
  - "not_verified" inconsistent in a way that must not silently continue;
                   the caller reports the state and asks for intervention.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Any

_EMPLOYEE_FLAG = "BOSIMAO_EMPLOYEE_HARNESS"

# Role alternation contract: user <-> assistant strictly alternating.
# Tool/function rows are invisible to the model surface; they never break it.
_MODEL_ROLES = {"user", "assistant"}


@dataclass(frozen=True)
class ConsistencyVerdict:
    verdict: str  # pass | not_verified
    reason: str | None = None
    details: str | None = None


def enabled() -> bool:
    return os.environ.get(_EMPLOYEE_FLAG, "").strip().lower() in {"1", "true", "yes", "on"}


def _is_visible_role(message: dict[str, Any]) -> bool:
    return message.get("role") in _MODEL_ROLES


def _adjacent_visible_duplicate(messages: list[dict[str, Any]]) -> bool:
    """Return True when two visible user-role turns are adjacent,
    or two assistant-role turns are adjacent in the visible stream.
    Tool/function turns are invisible and do not break alternation."""
    visible = [m.get("role") for m in messages if m.get("role") in _MODEL_ROLES]
    for i in range(len(visible) - 1):
        if visible[i] == visible[i + 1]:
            return True
    return False


def _structural_inconsistency(messages: list[dict[str, Any]]) -> str | None:
    """Return a reason when restored history is structurally inconsistent."""
    for index, message in enumerate(messages):
        role = message.get("role")
        content = message.get("content")
        if role not in {"user", "assistant", "tool", "function"}:
            return f"unknown role {role!r} at {index}"
        if role in {"user", "assistant"} and not isinstance(content, str):
            return f"{role} content not text at {index}"
        if role in {"tool", "function"}:
            if isinstance(content, str):
                try:
                    json.loads(content)
                except (TypeError, ValueError):
                    return f"tool content not json at {index}"
            elif content is None:
                return f"tool message without content at {index}"
    return None


def _critical_content_missing(messages: list[dict[str, Any]]) -> bool:
    """True when a restored conversation has no user-role intent at all."""
    return not any(message.get("role") == "user" for message in messages)


def adjudicate(
    messages: list[dict[str, Any]],
    *,
    store_health: str | None = None,
) -> ConsistencyVerdict:
    """Return a read-only consistency verdict for restored history."""
    if not enabled():
        return ConsistencyVerdict("pass", "employee_consistency_disabled")
    if store_health:
        return ConsistencyVerdict(
            "not_verified", "store_unhealthy", store_health,
        )
    if _critical_content_missing(messages):
        return ConsistencyVerdict("not_verified", "no_user_intent")
    reason = _structural_inconsistency(messages)
    if reason:
        return ConsistencyVerdict("not_verified", "structural", reason)
    if _adjacent_visible_duplicate(messages):
        return ConsistencyVerdict("not_verified", "alternation")
    return ConsistencyVerdict("pass", "consistent")


def not_verified_response(reason: str | None, details: str | None = None) -> str:
    prefix = "会话历史存在一致性风险，当前状态为未验证。"
    detail = f"（{details or reason or 'unknown'}）"
    return prefix + detail + "已停止继续生成，请由人工或可靠快照确认后恢复。"
