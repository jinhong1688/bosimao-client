"""Employee prompt-cache guard (prefix-cache discipline).

DeepSeek pricing makes the provider prompt-prefix cache the primary cost
lever: a byte-identical prefix is ~1/50 the price of a cache miss. This
module records a stable "cache prefix identity" (system prompt + toolset +
schema version) per employee instance, detects drift that would invalidate
the provider prefix cache, and exposes a bounded stale-tool-result pruner
so old tool payloads can be dropped before compaction/request without
breaking tool-call pairing or message alternation.

Wiring rule: the identity is recorded on the first employee turn; every
later turn checks stability. A change is logged as an event (append-only
sidecar) and reported to the caller, which decides policy (warn or block).
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any


def prefix_identity(
    system_prompt: str, toolset: tuple[str, ...], schema_version: str = "1"
) -> str:
    canonical = json.dumps(
        {
            "system_prompt": str(system_prompt or ""),
            "toolset": sorted(toolset or ()),
            "schema_version": schema_version,
        },
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def load_record(path: str | Path) -> str | None:
    try:
        with open(path, "rb") as handle:
            raw = json.loads(handle.read().decode("utf-8"))
        value = raw.get("prefix_identity")
        return value if isinstance(value, str) and len(value) == 64 else None
    except (OSError, ValueError, TypeError):
        return None


def save_record(path: str | Path, identity: str) -> None:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(
        {"prefix_identity": identity}, ensure_ascii=False, sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    tmp = target.with_name(target.name + ".tmp")
    with open(tmp, "wb") as handle:
        handle.write(payload)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, target)


def turn_check(
    *,
    hermes_home: str | Path,
    system_prompt: str,
    toolset: tuple[str, ...],
    schema_version: str = "1",
) -> tuple[bool, str | None]:
    """Record on first turn, then verify stability.

    Returns ``(stable, changed_identity)``. On the first turn the identity
    is recorded and ``(True, None)`` is returned (no baseline yet). On later
    turns a mismatch records a cache-drift event and returns
    ``(False, identity)``; an identical prefix returns ``(True, None)``.
    """
    record_path = Path(hermes_home) / "cache_prefix.json"
    current = prefix_identity(system_prompt, toolset, schema_version)
    recorded = load_record(record_path)
    if recorded is None:
        save_record(record_path, current)
        return True, None
    if recorded == current:
        return True, None
    _append_event(Path(hermes_home) / "cache_events.jsonl", recorded, current)
    save_record(record_path, current)
    return False, current


def _append_event(path: Path, before: str, after: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(
            json.dumps(
                {
                    "event": "cache_prefix_changed",
                    "before": before,
                    "after": after,
                },
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            )
            + "\n"
        )


def prune_stale_tool_results(
    messages: list[dict[str, Any]], keep_fraction: float = 0.6
) -> tuple[list[dict[str, Any]], int, int]:
    """Return ``(pruned_messages, pruned_count, tokens_estimate)``.

    Tool results are pruned by whole ROUNDS: an assistant message carrying
    ``tool_calls`` plus all consecutive tool results that follow it form one
    round, and a round is either kept or dropped as a unit (parallel tool
    results in the same round never get partially pruned). The most recent
    ``keep_fraction`` of rounds are kept, the oldest are dropped, and the
    final (possibly open) round is always kept. The input list is not
    mutated.
    """
    if not 0.0 < keep_fraction <= 1.0:
        raise ValueError("keep_fraction must be in (0, 1]")
    rounds: list[list[int]] = []
    current: list[int] | None = None
    for i, message in enumerate(messages):
        role = message.get("role") if isinstance(message, dict) else None
        if role == "assistant" and message.get("tool_calls"):
            # The assistant tool-call message is part of the round. Dropping
            # only its results would leave orphaned tool_calls and break role
            # alternation, so prune both together.
            current = [i]
            rounds.append(current)
        elif role == "tool":
            if current is None:
                current = []
                rounds.append(current)
            current.append(i)
        else:
            current = None
    tool_indexes = [i for rnd in rounds for i in rnd]
    if not tool_indexes:
        return list(messages), 0, 0
    keep_count = max(1, int(len(rounds) * keep_fraction))
    non_empty_rounds = [rnd for rnd in rounds if rnd]
    keep_rounds = set(
        id(rnd) for rnd in non_empty_rounds[-keep_count:]
    )
    drop_indexes = {
        i for rnd in rounds for i in rnd if id(rnd) not in keep_rounds
    }
    pruned = [m for i, m in enumerate(messages) if i not in drop_indexes]
    pruned_count = len(messages) - len(pruned)
    tokens_estimate = 0
    for i, m in enumerate(messages):
        if i in drop_indexes:
            text = m.get("content") or ""
            if not isinstance(text, str):
                text = str(text)
            tokens_estimate += max(1, len(text) // 4)
    return pruned, pruned_count, tokens_estimate
