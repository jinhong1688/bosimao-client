"""C-1 project room: TaskMessage RPC core (send / list / transfer + @转交).

TaskMessage schema (Contract §6, six fields):
    from         str        sender (employee id or "owner")
    to           str|None   target employee id; None = 全员广播
    taskId       str|None   optional linked kanban task
    kind         request|handoff|evidence|decision
    body         str        non-empty message body
    evidenceRef  list[str]  optional evidence references

Persistence REUSES ``hermes_cli.kanban_db`` task_events / task_comments
tables (no new tables):
  - every accepted message -> task_events row (kind="task_message" for
    send, kind="handoff" for transfer; payload = full structured message)
  - when taskId is given and the task exists -> task_comments row too
    (human-readable thread on the task)
  - rejected messages -> task_events audit row (kind="task_message_rejected",
    payload = reason), then the error is raised.

This module is the pure core; the admin_token gate lives in server.py
(same pattern as bosimao.kanban.*). It never touches employee HERMES_HOME
data — the room is a read-only aggregate of the public kanban ledger
(isolation non-break, Contract §20.5).
"""
from __future__ import annotations

import json
import hashlib
import time
from pathlib import Path
from typing import Any

from hermes_cli import kanban_db

VALID_KINDS = frozenset({"request", "handoff", "evidence", "decision"})
_MESSAGE_EVENT_KINDS = ("task_message", "handoff")
_REJECTED_EVENT_KIND = "task_message_rejected"
MAX_EVIDENCE_REFS = 20
DEFAULT_LIMIT = 50
MAX_LIMIT = 200
DEFAULT_ROOM_ID = "default"
# Terminal task states (mirrors kanban_db VALID_STATUSES / kanban_watchers
# final-status rule): a task in done/archived can no longer receive messages.
TERMINAL_TASK_STATUSES = frozenset({"done", "archived"})


class TaskMessageError(Exception):
    """Base error for the TaskMessage RPC core."""


class ValidationError(TaskMessageError):
    """Message violates the TaskMessage schema (missing field / bad kind / etc)."""


def _db_path(home: str) -> Path:
    return Path(home) / "kanban.db"


def _connect(home: str):
    """Open the client kanban DB (initializes/migrates on first open)."""
    return kanban_db.connect(db_path=_db_path(home))


def _valid_employee_id(value: str) -> bool:
    """Employee ids are single-segment alphanumeric names (no path separators)."""
    return bool(value) and not any(ch in value for ch in "/\\:\x00") and value not in (".", "..")


def _public_message(payload: dict) -> dict:
    return {
        "messageId": payload.get("messageId"),
        "roomId": payload.get("roomId", DEFAULT_ROOM_ID),
        "sequence": payload.get("sequence"),
        "clientMessageId": payload.get("clientMessageId"),
        "from": payload.get("from"),
        "to": payload.get("to"),
        "taskId": payload.get("taskId"),
        "kind": payload.get("kind"),
        "body": payload.get("body"),
        "evidenceRef": payload.get("evidenceRef") or [],
        "sentAt": payload.get("sentAt"),
    }


def _validate_message(home: str, params: dict) -> dict:
    """Validate + normalize a TaskMessage; raise ValidationError on any violation."""
    if not isinstance(params, dict):
        raise ValidationError("params must be an object")
    sender = params.get("from")
    if not isinstance(sender, str) or not sender.strip():
        raise ValidationError("field 'from' is required (sender id)")
    sender = sender.strip()
    if not _valid_employee_id(sender) and sender != "owner":
        raise ValidationError(f"invalid sender id: {sender!r}")

    target = params.get("to")
    if target is not None:
        if not isinstance(target, str) or not target.strip():
            raise ValidationError("field 'to' must be a non-empty employee id or null")
        target = target.strip()
        if not _valid_employee_id(target):
            raise ValidationError(f"invalid target employee id: {target!r}")
        if target == sender:
            raise ValidationError("cannot transfer a message to its sender")

    task_id = params.get("taskId")
    if task_id is not None:
        if not isinstance(task_id, str) or not task_id.strip():
            raise ValidationError("field 'taskId' must be a non-empty id or null")
        task_id = task_id.strip()

    kind = params.get("kind")
    if kind not in VALID_KINDS:
        raise ValidationError(f"invalid kind {kind!r}; expected one of {sorted(VALID_KINDS)}")

    body = params.get("body")
    if not isinstance(body, str) or not body.strip():
        raise ValidationError("field 'body' is required and must be non-empty")
    body = body.strip()

    refs = params.get("evidenceRef")
    if refs is None:
        refs = []
    if not isinstance(refs, list) or not all(isinstance(r, str) for r in refs):
        raise ValidationError("field 'evidenceRef' must be a list of strings")
    if len(refs) > MAX_EVIDENCE_REFS:
        raise ValidationError(f"evidenceRef too large (max {MAX_EVIDENCE_REFS})")

    room_id = params.get("roomId", DEFAULT_ROOM_ID)
    if not isinstance(room_id, str) or not room_id.strip() or not _valid_employee_id(room_id.strip()):
        raise ValidationError("field 'roomId' must be a valid non-empty room id")
    room_id = room_id.strip()
    client_message_id = params.get("clientMessageId")
    if client_message_id is not None and (
        not isinstance(client_message_id, str) or not client_message_id.strip()
    ):
        raise ValidationError("field 'clientMessageId' must be a non-empty string or null")
    if isinstance(client_message_id, str):
        client_message_id = client_message_id.strip()

    # taskId must reference a real task when provided (rejects dangling refs),
    # and a task in a terminal state (done/archived) must not receive new
    # messages: the room is read-only for finished tasks (Contract terminal rule).
    if task_id is not None:
        conn = _connect(home)
        try:
            row = conn.execute("SELECT status FROM tasks WHERE id = ?", (task_id,)).fetchone()
            if row is None:
                raise ValidationError(f"unknown task {task_id!r}")
            if row["status"] in TERMINAL_TASK_STATUSES:
                raise ValidationError(f"task {task_id!r} is in terminal state {row['status']!r}")
        finally:
            conn.close()

    return {
        "from": sender,
        "to": target,
        "taskId": task_id,
        "kind": kind,
        "body": body,
        "evidenceRef": refs,
        "roomId": room_id,
        "clientMessageId": client_message_id,
        "sentAt": int(time.time()),
    }


def _persist(conn, message: dict, event_kind: str) -> bool:
    """Persist once, returning False for an identical idempotent replay."""
    task_id = message["taskId"]
    room_id = message["roomId"]
    identity = {k: message[k] for k in ("from", "to", "taskId", "kind", "body", "evidenceRef", "roomId")}
    with kanban_db.write_txn(conn):
        rows = conn.execute(
            "SELECT payload FROM task_events WHERE kind IN (?, ?) ORDER BY id ASC",
            _MESSAGE_EVENT_KINDS,
        ).fetchall()
        existing_messages: list[dict[str, Any]] = []
        for row in rows:
            try:
                payload = json.loads(row["payload"]) if row["payload"] else None
            except (TypeError, ValueError, json.JSONDecodeError):
                continue
            if isinstance(payload, dict):
                existing_messages.append(payload)

        client_id = message.get("clientMessageId")
        if client_id:
            existing = next(
                (
                    payload for payload in existing_messages
                    if payload.get("roomId", DEFAULT_ROOM_ID) == room_id
                    and payload.get("clientMessageId") == client_id
                ),
                None,
            )
            if existing is not None:
                if {k: existing.get(k) for k in identity} != identity:
                    raise ValidationError("clientMessageId conflicts with an existing message")
                message.update(existing)
                return False
        sequences = [
            int(payload["sequence"])
            for payload in existing_messages
            if payload.get("roomId", DEFAULT_ROOM_ID) == room_id
            and isinstance(payload.get("sequence"), int)
            and not isinstance(payload.get("sequence"), bool)
        ]
        message["sequence"] = max(sequences, default=0) + 1
        message["messageId"] = hashlib.sha256(
            json.dumps({**identity, "sequence": message["sequence"]}, sort_keys=True, ensure_ascii=False).encode()
        ).hexdigest()

        kanban_db._append_event(conn, task_id or "", event_kind, message)
    if task_id is not None:
        kanban_db.add_comment(conn, task_id, message["from"], f"[{message['kind']}] {message['body']}")
    return True


def _audit_rejected(conn, params: dict, reason: str) -> None:
    try:
        kanban_db._append_event(
            conn,
            (params.get("taskId") or "") if isinstance(params, dict) else "",
            _REJECTED_EVENT_KIND,
            {"reason": reason, "rejectedAt": int(time.time())},
        )
    except Exception:
        pass  # audit must never mask the original rejection


def _with_audit(home: str, params: dict, event_kind: str) -> dict:
    """Validate, persist, and on ValidationError audit the rejection."""
    conn = _connect(home)
    try:
        try:
            message = _validate_message(home, params)
        except ValidationError as exc:
            _audit_rejected(conn, params, str(exc))
            raise
        _persist(conn, message, event_kind)
    finally:
        conn.close()
    return message


def send(home: str, params: dict) -> dict:
    """Send a TaskMessage (to=None broadcasts to the room; to=<emp> directs)."""
    message = _with_audit(home, params, "task_message")
    return {"ok": True, "message": _public_message(message)}


def transfer(home: str, params: dict) -> dict:
    """@转交: same schema as send but 'to' is REQUIRED and event kind = handoff.

    The target employee's inbox (list with inbox=<emp>) then contains the
    handoff — that is the "待办出现" (todo appears) contract.
    """
    if not isinstance(params, dict) or params.get("to") in (None, ""):
        raise ValidationError("transfer requires field 'to' (target employee id)")
    message = _with_audit(home, params, "handoff")
    return {"ok": True, "message": _public_message(message), "handoff": True}


def list_messages(home: str, params: dict) -> dict:
    """List messages from the ledger.

    inbox=<emp>  -> only messages addressed to <emp> or broadcast (todo view)
    taskId=<id>  -> only messages linked to that task
    limit        -> 1..MAX_LIMIT (default DEFAULT_LIMIT)
    """
    if not isinstance(params, dict):
        params = {}
    room_id = params.get("roomId", DEFAULT_ROOM_ID)
    if not isinstance(room_id, str) or not room_id.strip() or not _valid_employee_id(room_id.strip()):
        raise ValidationError("invalid roomId")
    room_id = room_id.strip()
    after = params.get("afterSequence", 0)
    if isinstance(after, bool) or not isinstance(after, (int, str)):
        raise ValidationError("invalid afterSequence")
    try:
        after = int(after)
    except (TypeError, ValueError):
        raise ValidationError("invalid afterSequence") from None
    if after < 0:
        raise ValidationError("invalid afterSequence")
    inbox = params.get("inbox")
    if inbox is not None:
        if not isinstance(inbox, str) or not _valid_employee_id(inbox):
            raise ValidationError(f"invalid inbox employee id: {inbox!r}")
    task_id = params.get("taskId")
    if task_id is not None and (not isinstance(task_id, str) or not task_id.strip()):
        raise ValidationError("invalid taskId filter")
    try:
        limit = int(params.get("limit", DEFAULT_LIMIT))
    except (TypeError, ValueError):
        raise ValidationError("invalid limit") from None
    limit = max(1, min(limit, MAX_LIMIT))

    conn = _connect(home)
    try:
        # Do not call SQLite JSON functions here: a single malformed historic payload
        # must not abort the whole room read before it reaches per-row isolation.
        rows = conn.execute(
            "SELECT id, task_id, kind, payload, created_at FROM task_events "
            "WHERE kind IN (?, ?) ORDER BY id ASC",
            _MESSAGE_EVENT_KINDS,
        ).fetchall()
    finally:
        conn.close()

    candidates: list[tuple[int, int, dict[str, Any]]] = []
    for row in rows:
        try:
            payload = json.loads(row["payload"]) if row["payload"] else None
        except (TypeError, ValueError, json.JSONDecodeError):
            continue
        if not isinstance(payload, dict):
            continue
        if inbox is not None:
            target = payload.get("to")
            if target is not None and target != inbox:
                continue  # not addressed to this employee
        if task_id is not None and payload.get("taskId") != task_id:
            continue
        if payload.get("roomId", DEFAULT_ROOM_ID) != room_id:
            continue
        sequence = payload.get("sequence")
        is_legacy = sequence is None
        if is_legacy:
            # Legacy rows get a deterministic public identity without exposing the ledger id.
            canonical = json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()
            payload = {**payload, "roomId": DEFAULT_ROOM_ID, "sequence": 0,
                       "messageId": hashlib.sha256(canonical).hexdigest()}
            sequence = 0
        try:
            sequence = int(sequence)
        except (TypeError, ValueError):
            continue
        if sequence <= after and not (is_legacy and after == 0):
            continue
        candidates.append((sequence, row["id"], payload))

    candidates.sort(key=lambda candidate: (candidate[0], candidate[1]))
    out = [_public_message(payload) for _, _, payload in candidates[:limit]]
    return {"messages": out, "count": len(out)}
