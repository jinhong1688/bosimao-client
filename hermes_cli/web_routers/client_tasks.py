"""Customer task routes backed by the authentication workspace database."""
from __future__ import annotations

import secrets
import sqlite3
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from hermes_cli.web_routers.client_auth import SessionInfo, _connect, require_session

router = APIRouter()


class TaskCreateRequest(BaseModel):
    sessionId: str | None = None
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(min_length=1, max_length=4000)
    businessGoal: str = Field(min_length=1, max_length=2000)
    ownerRule: str = Field(min_length=1, max_length=1000)
    channel: str | None = None
    tenantId: str | None = None


class TaskActionRequest(BaseModel):
    sessionId: str | None = None
    taskId: str = Field(min_length=1, max_length=128)
    employeeId: str = Field(min_length=1, max_length=128)
    action: str = Field(min_length=1, max_length=64)
    actionId: str | None = None
    expectedEntitlementVersion: int | None = Field(default=None, ge=1)
    tenantId: str | None = None
    instanceId: str | None = None


def _error(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"ok": False, "error": {"code": code, "message": message}})


def _identity(session: SessionInfo) -> tuple[str, str, str]:
    return session.tenant_id, session.instance_id, session.user_id


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@router.post("/api/client/tasks")
def create_task(request: TaskCreateRequest, session: SessionInfo = Depends(require_session)) -> dict[str, Any]:
    tenant, instance, user = _identity(session)
    if request.tenantId and request.tenantId != tenant:
        raise _error(403, "request", "跨租户请求被拒绝")
    task_id = secrets.token_hex(16)
    timestamp = _now()
    db = _connect()
    try:
        db.execute("INSERT INTO client_tasks (id, tenant_id, title, summary, business_goal, status, entitlement_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)",
                   (task_id, tenant, request.title, request.description, request.businessGoal, "pending_confirmation", timestamp, timestamp))
        db.commit()
    finally:
        db.close()
    return {"ok": True, "taskId": task_id, "status": "pending_confirmation", "entitlementVersion": 1,
            "message": "任务已创建，等待你的审批。", "allowedActions": ["approve_execution"],
            "final_pass_allowed": False, "customer_opened_allowed": False}


@router.post("/api/client/tasks/actions")
def task_action(request: TaskActionRequest, session: SessionInfo = Depends(require_session)) -> dict[str, Any]:
    tenant, instance, user = _identity(session)
    if request.tenantId and request.tenantId != tenant:
        raise _error(403, "request", "跨租户请求被拒绝")
    db = _connect()
    try:
        row = db.execute("SELECT * FROM client_tasks WHERE id=? AND tenant_id=?", (request.taskId, tenant)).fetchone()
        if row is None:
            raise _error(404, "request", "任务不存在")
        employee_id = f"employee:{tenant}:{instance}"
        if request.employeeId != employee_id:
            raise _error(403, "request", "无权操作该员工任务")
        expected = request.expectedEntitlementVersion
        if expected is None or expected != row["entitlement_version"]:
            raise _error(409, "conflict", "任务已变更，请刷新后重试。")
        status = row["status"]
        if request.action == "approve_execution":
            if status == "approved":
                return {"ok": True, "taskId": request.taskId, "employeeId": employee_id, "status": "approved", "businessStatus": "in_progress", "nextActionLabel": "AI 员工将开始处理", "allowedActions": [], "idempotentReplay": True, "entitlementVersion": row["entitlement_version"], "final_pass_allowed": False, "customer_opened_allowed": False}
            if status != "pending_confirmation":
                raise _error(409, "request", "非法状态转移")
            new_status, business = "approved", "in_progress"
        elif request.action == "reject":
            if status != "pending_confirmation":
                raise _error(409, "request", "非法状态转移")
            new_status, business = "rejected", "rejected"
        elif request.action == "execute":
            if status != "approved":
                raise _error(409, "request", "非法状态转移")
            new_status, business = "in_progress", "in_progress"
        else:
            raise _error(422, "request", "不支持的任务动作")
        new_version = expected + 1
        changed = db.execute("UPDATE client_tasks SET status=?, entitlement_version=?, updated_at=? WHERE id=? AND tenant_id=? AND entitlement_version=?", (new_status, new_version, _now(), request.taskId, tenant, expected)).rowcount
        if changed != 1:
            raise _error(409, "conflict", "任务已变更，请刷新后重试。")
        db.commit()
        return {"ok": True, "taskId": request.taskId, "employeeId": employee_id, "status": new_status, "businessStatus": business, "nextActionLabel": "AI 员工将开始处理" if new_status == "approved" else None, "allowedActions": [], "idempotentReplay": False, "entitlementVersion": new_version, "final_pass_allowed": False, "customer_opened_allowed": False}
    finally:
        db.close()


__all__ = ["router", "TaskCreateRequest", "TaskActionRequest"]
