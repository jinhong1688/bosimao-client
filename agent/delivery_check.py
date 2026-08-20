"""Employee delivery-check gate (persistent, user-driven).

Mirrors the delivery-check discipline observed in external coding harnesses:
content being generated is NOT delivery. When an employee would end a turn
with a completion claim that fails the observable-evidence gate, the
employee enters a persistent "delivery check" state listing the remaining
items (verification, evidence, change review). The user advances the check
with a "continue check" intent; each continuation re-runs the real checks
and, once every item passes, the delivery may be reported as complete.

This module is pure logic + atomic sidecar persistence. The conversation
loop only calls ``apply_delivery_check`` at the existing employee reflection
block branch; it never creates a second conversation loop.
"""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

_ITEMS = ("verification", "evidence", "review")
_STATUSES = ("pending", "done", "blocked")


def new_state() -> dict[str, Any]:
    return {
        "items": {item: "pending" for item in _ITEMS},
        "updated_at": _now(),
        "completion_reported": False,
    }


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def validate(state: dict[str, Any]) -> bool:
    if not isinstance(state, dict) or not isinstance(state.get("items"), dict):
        return False
    items = state["items"]
    return set(items) == set(_ITEMS) and all(
        items.get(item) in _STATUSES for item in _ITEMS
    )


def mark(state: dict[str, Any], item: str, status: str) -> dict[str, Any]:
    if item not in _ITEMS or status not in _STATUSES:
        raise ValueError(f"invalid delivery item {item!r} or status {status!r}")
    state = dict(state)
    items = dict(state["items"])
    items[item] = status
    state["items"] = items
    state["updated_at"] = _now()
    return state


def remaining(state: dict[str, Any]) -> list[str]:
    return [item for item in _ITEMS if state["items"].get(item) != "done"]


def all_pass(state: dict[str, Any]) -> bool:
    return not remaining(state)


def render_panel(state: dict[str, Any]) -> str:
    if all_pass(state):
        return (
            "交付检查已完成：内容已通过验证、证据核验与变更复审，可以呈报完成。"
        )
    labels = {
        "verification": "验证",
        "evidence": "证据核验",
        "review": "变更复审",
    }
    todo = "、".join(labels[item] for item in remaining(state))
    return (
        "交付检查尚未完成：内容已经生成，但验证和复审步骤尚未完成。"
        f"仍需完成：{todo}。请点击继续检查，逐项完成后再呈报完成。"
    )


def continuation_intent(text: str | None) -> bool:
    if not text:
        return False
    lowered = text.strip().lower()
    if "continue check" in lowered:
        return True
    return "继续" in lowered and "检查" in lowered


def save(state: dict[str, Any], path: str | Path) -> None:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(
        state, ensure_ascii=False, sort_keys=True, separators=(",", ":")
    ).encode("utf-8")
    tmp = target.with_name(target.name + ".tmp")
    with open(tmp, "wb") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, target)


def load(path: str | Path) -> dict[str, Any]:
    """Load persisted state; raise on missing or invalid state (fail-closed)."""
    with open(path, "rb") as handle:
        raw = json.loads(handle.read().decode("utf-8"))
    if not validate(raw):
        raise ValueError("delivery check state is invalid")
    return raw


def _review_marker(state_path: str | Path) -> bool:
    return Path(state_path).with_name("delivery_review.done").exists()


def run_checks(
    state: dict[str, Any],
    *,
    verification_pass: bool,
    evidence_pass: bool,
    review_pass: bool | None = None,
) -> dict[str, Any]:
    """Advance items from real signals; never downgrade 'done' items."""
    if verification_pass:
        state = mark(state, "verification", "done")
    if evidence_pass:
        state = mark(state, "evidence", "done")
    if review_pass is True:
        state = mark(state, "review", "done")
    elif review_pass is False:
        state = mark(state, "review", "blocked")
    return state


def apply_delivery_check(
    *,
    blocked: bool,
    final_response: str,
    messages: list[dict[str, Any]],
    state_path: str | Path,
    continuation_text: str | None = None,
) -> tuple[str, str]:
    """Apply the delivery gate at the employee reflection block branch.

    Returns ``(final_response, outcome)`` where outcome is one of
    ``"delivery_check_passed"``, ``"delivery_check_pending"`` or
    ``"delivery_check_unavailable"``. On ``delivery_check_passed`` the
    caller must NOT overwrite the candidate (delivery may be reported).
    """
    if not blocked:
        return final_response, "delivery_check_passed"
    if continuation_text is None:
        # Fall back to the last real user message when the caller did not
        # extract it explicitly (the conversation loop always passes it).
        for message in reversed(messages):
            if message.get("role") != "user":
                continue
            if any(
                message.get(flag)
                for flag in (
                    "_employee_reflection_synthetic",
                    "_verification_stop_synthetic",
                    "_pre_verify_synthetic",
                    "_empty_recovery_synthetic",
                )
            ):
                continue
            _content = message.get("content") or ""
            continuation_text = (
                _content if isinstance(_content, str) else str(_content)
            )
            break
    try:
        state = load(state_path) if Path(state_path).exists() else new_state()
        if continuation_intent(continuation_text):
            from agent.employee_reflection import assess as assess_employee_reflection

            verdict = assess_employee_reflection(
                final_response=final_response, messages=messages, attempts=0
            )
            verification_pass = verdict.action == "pass"
            evidence_pass = bool(
                verdict.action == "pass" or _has_evidence_text(final_response)
            )
            state = run_checks(
                state,
                verification_pass=verification_pass,
                evidence_pass=evidence_pass,
                review_pass=True if _review_marker(state_path) else None,
            )
        else:
            # A fresh completion claim that failed the gate: reset the
            # candidate-scoped items to pending; a previously completed
            # change review stays done.
            state = mark(state, "verification", "pending")
            state = mark(state, "evidence", "pending")
        save(state, state_path)
        if all_pass(state):
            return final_response, "delivery_check_passed"
        return render_panel(state), "delivery_check_pending"
    except Exception:
        return (
            "交付检查暂时不可用，当前状态为未验证；已安全停止，请稍后重试。",
            "delivery_check_unavailable",
        )


def _has_evidence_text(text: str) -> bool:
    import re

    return bool(
        re.search(
            r"[0-9a-f]{64}|exit\s*code\s*[:=]?\s*-?\d+|\d+\s+(?:passed|tests?\s+passed)"
            r"|凭证\s*[#：:]?\s*\w+|未验证|待验证",
            text,
            re.IGNORECASE,
        )
    )
