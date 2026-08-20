"""PM-Board W1: bosimao.kanban.* RPC core (single source = client kanban.db).

Every read/write goes through ``hermes_cli.kanban_db`` (WAL + BEGIN IMMEDIATE
+ CAS), so the client backend process is the only writer when the desktop
client is running. Handlers in ``tui_gateway/server.py`` gate every method
with the admin_token whitelist (F5 red line).

State machine (P1 decision: narrow set_status + CAS + audit):
    complete   : todo|ready|running -> review   (待审计)
    audit_pass : review            -> done      (已通过)
    audit_fail : review            -> running   (打回)
    archive    : todo|ready|running|review|done -> archived (归档隐藏)

Each transition is a compare-and-swap UPDATE plus a ``task_events`` audit row,
so a concurrent status change fails with a 409-style error instead of silently
overwriting.
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any, Optional

from hermes_cli import kanban_db

VALID_ACTIONS = frozenset({"complete", "audit_pass", "audit_fail", "archive"})

# action -> (allowed current statuses, target status)
TRANSITIONS: dict[str, tuple[tuple[str, ...], str]] = {
    "complete": (("todo", "ready", "running"), "review"),
    "audit_pass": (("review",), "done"),
    "audit_fail": (("review",), "running"),
    "archive": (("todo", "ready", "running", "review", "done"), "archived"),
}

_EVENT_KINDS = {
    "complete": "pm_board_complete",
    "audit_pass": "pm_board_audit_pass",
    "audit_fail": "pm_board_audit_fail",
}


class KanbanRpcError(Exception):
    """Base error for the kanban RPC core."""


class TaskNotFound(KanbanRpcError):
    pass


class ValidationError(KanbanRpcError):
    pass


class ClaimConflict(KanbanRpcError):
    """Task exists but is not claimable right now (already claimed / not ready)."""


class IllegalTransition(ValidationError):
    pass


def _db_path(home: str) -> Path:
    return Path(home) / "kanban.db"


def _connect(home: str):
    """Open the client kanban DB (initializes/migrates on first open)."""
    return kanban_db.connect(db_path=_db_path(home))


def _task_public(task: Any) -> dict:
    """Safe public projection of a kanban task (no lock/claim/tenant fields)."""
    return {
        "id": task.id,
        "title": task.title,
        "body": task.body,
        "status": task.status,
        "assignee": task.assignee,
        "priority": task.priority,
        "created_at": task.created_at,
        "started_at": task.started_at,
        "completed_at": task.completed_at,
    }


def list_tasks(home: str, params: dict) -> dict:
    include_archived = bool(params.get("include_archived"))
    conn = _connect(home)
    try:
        tasks = kanban_db.list_tasks(
            conn,
            include_archived=include_archived,
            order_by="created-desc",
        )
        return {"tasks": [_task_public(t) for t in tasks]}
    finally:
        conn.close()


def create(home: str, params: dict) -> dict:
    title = str(params.get("title") or "").strip()
    if not title:
        raise ValidationError("title required")
    body = str(params.get("body") or "").strip() or None
    assignee = str(params.get("assignee") or "").strip() or None
    conn = _connect(home)
    try:
        task_id = kanban_db.create_task(
            conn,
            title=title,
            body=body,
            assignee=assignee,
            priority=int(params.get("priority") or 0),
            initial_status="running",
            created_by="pm-board",
        )
        conn.commit()
        task = kanban_db.get_task(conn, task_id)
        status = task.status if task is not None else "running"
        return {"id": task_id, "status": status}
    finally:
        conn.close()


def _apply_status(conn, task_id: str, action: str) -> Optional[dict]:
    if action not in TRANSITIONS:
        raise ValidationError(f"invalid action: {action}")
    allowed, target = TRANSITIONS[action]
    row = conn.execute("SELECT status FROM tasks WHERE id = ?", (task_id,)).fetchone()
    if row is None:
        return None
    current = str(row[0])
    if current not in allowed:
        raise IllegalTransition(
            f"task {task_id} is {current!r}; {action} only applies from {sorted(allowed)}"
        )
    with kanban_db.write_txn(conn):
        cur = conn.execute(
            "UPDATE tasks SET status = ? WHERE id = ? AND status = ?",
            (target, task_id, current),
        )
        if cur.rowcount != 1:
            raise IllegalTransition(f"task {task_id} changed concurrently")
        kind = _EVENT_KINDS.get(action)
        if kind:
            conn.execute(
                "INSERT INTO task_events (task_id, run_id, kind, payload, created_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (
                    task_id,
                    None,
                    kind,
                    json.dumps(
                        {"action": action, "from": current, "to": target},
                        ensure_ascii=False,
                    ),
                    int(time.time()),
                ),
            )
    return {"id": task_id, "status": target}


def set_status(home: str, params: dict) -> dict:
    task_id = str(params.get("id") or "").strip()
    action = str(params.get("action") or "").strip()
    if not task_id:
        raise ValidationError("id required")
    if action not in VALID_ACTIONS:
        raise ValidationError(f"invalid action: {action}")
    conn = _connect(home)
    try:
        result = _apply_status(conn, task_id, action)
        if result is None:
            raise TaskNotFound(task_id)
        return result
    finally:
        conn.close()


def complete(home: str, params: dict) -> dict:
    params = dict(params or {})
    params["action"] = "complete"
    return set_status(home, params)


def claim(home: str, params: dict) -> dict:
    """Worker claims a ready task: atomically ready -> running with a claim lock.

    Returns the public projection of the claimed task. Raises TaskNotFound if
    the task id does not exist and ClaimConflict when it is not claimable right
    now (already claimed by someone else, or not in 'ready' status).
    """
    task_id = str(params.get("id") or "").strip()
    if not task_id:
        raise ValidationError("id required")
    ttl_seconds = params.get("ttl_seconds")
    if ttl_seconds is not None:
        try:
            ttl_seconds = int(ttl_seconds)
        except (TypeError, ValueError):
            raise ValidationError("ttl_seconds must be an integer") from None
        if ttl_seconds < 1:
            raise ValidationError("ttl_seconds must be >= 1")
    claimer = str(params.get("claimer") or "").strip() or None
    conn = _connect(home)
    try:
        if kanban_db.get_task(conn, task_id) is None:
            raise TaskNotFound(task_id)
        task = kanban_db.claim_task(conn, task_id, ttl_seconds=ttl_seconds, claimer=claimer)
        if task is None:
            raise ClaimConflict(f"task {task_id} is not claimable (already claimed or not ready)")
        return _task_public(task)
    finally:
        conn.close()


def heartbeat(home: str, params: dict) -> dict:
    """Extend a running claim. Returns {"id": task_id, "owned": bool}.

    ``owned=False`` means the claim was lost (expired and reclaimed, or the
    task left 'running') — the worker should stop and re-check board state.
    """
    task_id = str(params.get("id") or "").strip()
    if not task_id:
        raise ValidationError("id required")
    ttl_seconds = params.get("ttl_seconds")
    if ttl_seconds is not None:
        try:
            ttl_seconds = int(ttl_seconds)
        except (TypeError, ValueError):
            raise ValidationError("ttl_seconds must be an integer") from None
        if ttl_seconds < 1:
            raise ValidationError("ttl_seconds must be >= 1")
    claimer = str(params.get("claimer") or "").strip() or None
    conn = _connect(home)
    try:
        if kanban_db.get_task(conn, task_id) is None:
            raise TaskNotFound(task_id)
        owned = kanban_db.heartbeat_claim(conn, task_id, ttl_seconds=ttl_seconds, claimer=claimer)
        return {"id": task_id, "owned": bool(owned)}
    finally:
        conn.close()


def audit(home: str, params: dict) -> dict:
    verdict = str(params.get("verdict") or "pass").strip()
    params = dict(params or {})
    params["action"] = "audit_pass" if verdict == "pass" else "audit_fail"
    return set_status(home, params)


def archive(home: str, params: dict) -> dict:
    params = dict(params or {})
    params["action"] = "archive"
    return set_status(home, params)


def assign(home: str, params: dict) -> dict:
    task_id = str(params.get("id") or "").strip()
    assignee = str(params.get("assignee") or "").strip()
    if not task_id or not assignee:
        raise ValidationError("id and assignee required")
    conn = _connect(home)
    try:
        row = conn.execute("SELECT status FROM tasks WHERE id = ?", (task_id,)).fetchone()
        if row is None:
            raise TaskNotFound(task_id)
        with kanban_db.write_txn(conn):
            conn.execute("UPDATE tasks SET assignee = ? WHERE id = ?", (assignee, task_id))
            conn.execute(
                "INSERT INTO task_events (task_id, run_id, kind, payload, created_at)"
                " VALUES (?, ?, ?, ?, ?)",
                (
                    task_id,
                    None,
                    "pm_board_assign",
                    json.dumps({"assignee": assignee}, ensure_ascii=False),
                    int(time.time()),
                ),
            )
        return {"id": task_id, "assignee": assignee}
    finally:
        conn.close()


def copy(home: str, params: dict) -> dict:
    task_id = str(params.get("id") or "").strip()
    if not task_id:
        raise ValidationError("id required")
    conn = _connect(home)
    try:
        task = kanban_db.get_task(conn, task_id)
        if task is None:
            raise TaskNotFound(task_id)
        body = (task.body or "").strip()
        text = (
            f"# {task.title}\n\n"
            f"跟进人：{task.assignee or '待指派'}\n\n"
            f"{body}\n\n"
            f"---\n[PM-Board] 卡 id={task.id} · 完成后请更新状态："
            f"python scripts/pm-board/task.py complete {task.id}（或经客户端管理页 RPC）"
        )
        return {"id": task.id, "text": text}
    finally:
        conn.close()


def _next_action_path() -> Path:
    explicit = os.environ.get("BOSIMAO_NEXT_ACTION_PATH", "").strip()
    if explicit:
        return Path(explicit)
    return Path(__file__).resolve().parent.parent / "deliverables" / "governance" / "NEXT_ACTION.json"


def next_action(home: str, params: dict) -> dict:
    path = _next_action_path()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"next_action": None, "error": "next action unavailable"}
    if not isinstance(raw, dict):
        return {"next_action": None, "error": "next action unavailable"}
    return {
        "next_action": {
            key: raw.get(key)
            for key in ("window", "next", "progress", "updated")
        }
    }