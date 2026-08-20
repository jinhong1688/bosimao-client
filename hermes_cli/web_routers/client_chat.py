"""Customer chat routes.

The router is intentionally self-contained so the integration owner can mount it
with the other customer routers without changing the legacy chat endpoints.
"""
from __future__ import annotations

import asyncio
import json
import logging
import uuid
from datetime import datetime, timezone
from typing import Any, AsyncIterator

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from hermes_cli.web_routers.client_auth import SessionInfo, _connect, require_session

router = APIRouter(tags=["client-chat"])


class ChatRequest(BaseModel):
    message: str = Field(min_length=1)
    workIdentity: str = ""
    sessionId: str | None = None
    conversationId: str | None = None
    turnId: str | None = None
    resumeConversationId: str | None = None
    resumeTurnId: str | None = None
    resumeSequence: int | None = Field(default=None, ge=0)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _envelope(session: SessionInfo, turn_id: str, text: str, *, events: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {
        "ok": True,
        "finalText": text,
        "interactionStatus": "responded",
        "interactionScope": "session_only",
        "sessionId": session.session_id,
        "userId": session.user_id,
        "channel": "client",
        "channelThreadId": f"client:{session.session_id}",
        "businessThreadId": f"business:{session.tenant_id}",
        "modelCallCount": 1,
        "workerActivated": False,
        "checkerActivated": False,
        "turn": {"turnId": turn_id, "events": events or []},
    }


def _run_real_chat(message: str) -> str:
    """Run the existing agent substrate; no fixed or placeholder response."""
    from hermes_cli.oneshot import _run_agent

    text, _result = _run_agent(message, use_config_toolsets=True)
    if not isinstance(text, str) or not text.strip():
        raise RuntimeError("chat runtime returned an empty response")
    return text


async def _chat_text(message: str) -> str:
    return await asyncio.to_thread(_run_real_chat, message)


def _event(conversation_id: str, turn_id: str, sequence: int, event_type: str, data: dict[str, Any], work_identity: str = "") -> dict[str, Any]:
    return {
        "contract": "chat-events.v1",
        "conversationId": conversation_id,
        "turnId": turn_id,
        "workIdentity": work_identity,
        "sequence": sequence,
        "emittedAt": _now(),
        "type": event_type,
        "data": data,
    }


def _sse(event: dict[str, Any]) -> str:
    return f"event: {event['type']}\ndata: {json.dumps(event, ensure_ascii=False, separators=(',', ':'))}\n\n"


class WorkHistoryRequest(BaseModel):
    sessionId: str | None = None
    workIdentity: str = ""


@router.post("/api/client/work-history")
def work_history(payload: WorkHistoryRequest, session: SessionInfo = Depends(require_session)) -> dict[str, Any]:
    conn = _connect()
    try:
        rows = conn.execute("SELECT * FROM client_chat_messages WHERE tenant_id=? AND work_identity=? ORDER BY created_at DESC, id DESC LIMIT 100", (session.tenant_id, payload.workIdentity)).fetchall()
    finally:
        conn.close()
    return {"ok": True, "items": [{"id": row["id"], "sessionId": row["session_id"], "conversationId": row["conversation_id"], "turnId": row["turn_id"], "role": row["role"], "content": row["content"], "createdAt": row["created_at"], "workIdentity": row["work_identity"]} for row in reversed(rows)]}


@router.post("/api/client/chat")
async def client_chat(payload: ChatRequest, session: SessionInfo = Depends(require_session)) -> JSONResponse:
    turn_id = payload.turnId or str(uuid.uuid4())
    try:
        text = await _chat_text(payload.message)
    except Exception as exc:
        logging.exception("client chat failed")
        return JSONResponse(status_code=500, content={"ok": False, "error": {"code": "server", "message": "服务暂时不可用，请稍后再试。"}})
    conn = _connect()
    try:
        stamp = _now()
        conn.execute("INSERT INTO client_chat_messages (tenant_id, session_id, conversation_id, turn_id, role, content, created_at, work_identity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (session.tenant_id, session.session_id, payload.conversationId or session.session_id, turn_id, "user", payload.message, stamp, payload.workIdentity))
        conn.execute("INSERT INTO client_chat_messages (tenant_id, session_id, conversation_id, turn_id, role, content, created_at, work_identity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (session.tenant_id, session.session_id, payload.conversationId or session.session_id, turn_id, "assistant", text, stamp, payload.workIdentity))
        conn.commit()
    finally:
        conn.close()
    return JSONResponse(_envelope(session, turn_id, text))


def _store_messages(session: SessionInfo, conversation_id: str, turn_id: str, message: str, text: str, work_identity: str) -> None:
    conn = _connect()
    try:
        stamp = _now()
        conn.executemany("INSERT INTO client_chat_messages (tenant_id, session_id, conversation_id, turn_id, role, content, created_at, work_identity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [(session.tenant_id, session.session_id, conversation_id, turn_id, "user", message, stamp, work_identity), (session.tenant_id, session.session_id, conversation_id, turn_id, "assistant", text, stamp, work_identity)])
        conn.commit()
    finally:
        conn.close()


async def _stream_events(payload: ChatRequest, session: SessionInfo) -> AsyncIterator[str]:
    conversation_id = payload.conversationId or payload.sessionId or session.session_id
    turn_id = payload.turnId or str(uuid.uuid4())
    sequence = 0
    try:
        yield _sse(_event(conversation_id, turn_id, sequence, "turn.accepted", {"source": "native"}, payload.workIdentity))
        sequence += 1
        yield _sse(_event(conversation_id, turn_id, sequence, "assistant.active", {"source": "native"}, payload.workIdentity))
        sequence += 1
        text = await _chat_text(payload.message)
        yield _sse(_event(conversation_id, turn_id, sequence, "assistant.delta", {"text": text, "source": "native"}, payload.workIdentity))
        sequence += 1
        _store_messages(session, conversation_id, turn_id, payload.message, text, payload.workIdentity)
        yield _sse(_event(conversation_id, turn_id, sequence, "assistant.message", {"text": text, "source": "native"}, payload.workIdentity))
        sequence += 1
        yield _sse(_event(conversation_id, turn_id, sequence, "turn.completed", {"status": "completed", "source": "native"}, payload.workIdentity))
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        yield _sse(_event(conversation_id, turn_id, sequence, "turn.failed", {
            "code": "server", "message": "服务暂时不可用，请稍后再试。", "recoverable": False, "source": "native",
        }, payload.workIdentity))


@router.post("/api/client/chat/stream")
async def client_chat_stream(payload: ChatRequest, session: SessionInfo = Depends(require_session)) -> StreamingResponse:
    return StreamingResponse(_stream_events(payload, session), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


__all__ = ["router", "ChatRequest", "client_chat", "client_chat_stream"]
