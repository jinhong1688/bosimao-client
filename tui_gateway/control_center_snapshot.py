from __future__ import annotations

from typing import Any


CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION = 1
MESSAGING_SNAPSHOT_EVENT = "control-center.messaging.snapshot.v1"
WEBHOOKS_SNAPSHOT_EVENT = "control-center.webhooks.snapshot.v1"

_MAX_ID_LENGTH = 512
_PLATFORM_FIELDS = (
    "platform_id",
    "display_name",
    "enabled",
    "status",
    "session_count",
    "pending_count",
    "last_event_at",
)
_WEBHOOK_FIELDS = (
    "webhook_id",
    "display_name",
    "enabled",
    "status",
    "delivery_count",
    "failure_count",
    "last_delivery_at",
)


def _identity(value: str, name: str) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > _MAX_ID_LENGTH:
        raise ValueError(f"{name} required")
    return value


def _optional_identity(value: str | None, name: str) -> str | None:
    if value is None:
        return None
    return _identity(value, name)


def _copy_allowed_summary(raw: dict[str, Any], fields: tuple[str, ...], required: str) -> dict[str, Any]:
    summary = {key: raw[key] for key in fields if key in raw and raw[key] is not None}
    _identity(summary.get(required, ""), required)
    return summary


class ControlCenterSnapshotProducer:
    def __init__(
        self,
        *,
        profile_id: str,
        connection_id: str,
        runtime_session_id: str | None = None,
        stored_session_id: str | None = None,
        project_id: str | None = None,
    ) -> None:
        self._profile_id = _identity(profile_id, "profile_id")
        self._connection_id = _identity(connection_id, "connection_id")
        self._runtime_session_id = _optional_identity(runtime_session_id, "runtime_session_id")
        self._stored_session_id = _optional_identity(stored_session_id, "stored_session_id")
        self._project_id = _optional_identity(project_id, "project_id")
        self._sequence = 0

    def messaging_snapshot(self, platforms: list[dict[str, Any]]) -> dict[str, Any]:
        return self._event(
            MESSAGING_SNAPSHOT_EVENT,
            {"platforms": [_copy_allowed_summary(item, _PLATFORM_FIELDS, "platform_id") for item in platforms]},
        )

    def webhooks_snapshot(self, webhooks: list[dict[str, Any]]) -> dict[str, Any]:
        return self._event(
            WEBHOOKS_SNAPSHOT_EVENT,
            {"webhooks": [_copy_allowed_summary(item, _WEBHOOK_FIELDS, "webhook_id") for item in webhooks]},
        )

    def _event(self, event_type: str, payload: dict[str, Any]) -> dict[str, Any]:
        self._sequence += 1
        params: dict[str, Any] = {
            "type": event_type,
            "protocol_version": CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION,
            "profile_id": self._profile_id,
            "connection_id": self._connection_id,
            "sequence": self._sequence,
            "payload": payload,
        }
        if self._runtime_session_id is not None:
            params["runtime_session_id"] = self._runtime_session_id
        if self._stored_session_id is not None:
            params["stored_session_id"] = self._stored_session_id
        if self._project_id is not None:
            params["project_id"] = self._project_id
        return {"jsonrpc": "2.0", "method": "event", "params": params}
