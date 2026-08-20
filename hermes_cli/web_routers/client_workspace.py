"""Durable customer workspace projections."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends

from hermes_cli.web_routers.client_auth import SessionInfo, require_session, _connect

router = APIRouter(prefix="/api/client", tags=["client-workspace"])


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _employee() -> dict[str, Any]:
    return {"employeeId": "amazon_operations_employee", "employeeKind": "customer_platform_employee", "platformLabel": "亚马逊", "displayTitle": "亚马逊运营 AI 员工", "statusLabel": "正在工作", "businessStatus": "in_progress", "plainSummary": "正在整理今天的运营工作。", "whatHappened": "工作台已准备就绪。", "whyItMatters": "你可以查看今天的工作进展。", "nextActionLabel": None, "ownerLabel": "波斯猫团队", "allowedActions": []}


def _tasks(session: SessionInfo) -> list[dict[str, Any]]:
    conn = _connect()
    try:
        rows = conn.execute("SELECT * FROM client_tasks WHERE tenant_id=? ORDER BY updated_at DESC", (session.tenant_id,)).fetchall()
    finally:
        conn.close()
    return [{"id": f"task:{r['id']}", "displayTitle": r["title"], "plainSummary": r["summary"], "statusLabel": r["status"], "businessStatus": "in_progress", "allowedActions": [], "nextActionLabel": None, "itemType": "customer_task", "actionRequiredFrom": "system", "freshness": "current", "updatedAt": r["updated_at"], "workIdentity": None, "evidenceStatus": "pending", "operatingMode": "active", "attentionLevel": "low", "blockers": []} for r in rows]


@router.post("/status")
def status(session: SessionInfo = Depends(require_session)) -> dict[str, Any]:
    return {"ok": True, "tenantName": session.tenant_name, "instanceId": session.instance_id, "connected": True, "serviceOnline": True, "runtimeReady": True, "modelConfigured": True, "gatewayConnected": True, "feishuConfigured": False, "runtimeStatus": "工作台已连接", "final_pass_allowed": False, "customer_opened_allowed": False}


@router.post("/today")
def today(session: SessionInfo = Depends(require_session)) -> dict[str, Any]:
    now = _now()
    day = now[:10]
    tasks = _tasks(session)
    return {"ok": True, "contractVersion": "business-projection.p0.v1", "mappingVersion": "plain-language.zh-CN.v1", "locale": "zh-CN", "data": {"items": tasks[:1], "dailySummary": {"businessDayKey": day, "goalCount": len(tasks), "byState": {"in_progress": len(tasks)}, "narrativeSummary": "今天的工作已准备好。"}, "goalSummaries": []}, "version": 1, "updatedAt": now, "final_pass_allowed": False, "customer_opened_allowed": False}


@router.post("/loop")
def loop(session: SessionInfo = Depends(require_session)) -> dict[str, Any]:
    now = _now()
    return {"ok": True, "contractVersion": "client-loop.p0.v2", "data": {"employees": [_employee()], "tasks": _tasks(session), "result": {}, "report": {}, "connection": {"tenantId": session.tenant_id, "instanceId": session.instance_id, "status": "connected"}, "rework": {}, "stages": []}, "updatedAt": now, "final_pass_allowed": False, "customer_opened_allowed": False}


__all__ = ["router"]
