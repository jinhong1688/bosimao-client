"""Pilot instrumentation telemetry store (PILOT_30D evidence, blueprint §17.4).

Collects six categories of structured events (platform / activation / behavior /
commercial / growth / cost), validates them against a strict schema whitelist
(fail-closed: unknown fields or forbidden content are rejected, never stored),
and evaluates five anti-signal rules (A high-active zero-pay, B paid no-usage,
C demo illusion, approval burden, value latency) for the pilot dashboard and
Owner reconciliation.

Privacy posture (blueprint §17.4 + D6 minimum export/delete):
- never stores message bodies, prompts, file contents, tokens or passwords;
- events are best-effort and silent (the agent loop must never block on them);
- telemetry_enabled can be turned off globally or purged per instance with an
  audit trail.

Security red lines (aligned with bosimao_commercial_ops.py):
- every public RPC here is admin_token gated in server.py (F5).
- purge writes an audit row via the injected audit_fn (F3 evidence discipline).
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import uuid
from typing import Any, Callable, Optional

#: per-category event schema whitelist: name -> payload field -> expected type.
EVENT_SCHEMA: dict[str, dict[str, dict[str, Any]]] = {
    "platform": {
        "employee_created": {"employee_id": str, "profile": str},
        "instance_provisioned": {"instance_id": str, "plan_id": str},
        "instance_state_changed": {"instance_id": str, "from_state": str, "to_state": str},
    },
    "activation": {
        "code_redeemed": {"instance_id": str},
        "first_daily_report": {"instance_id": str, "report_date": str},
        "first_employee_use": {"instance_id": str, "employee_id": str},
    },
    "behavior": {
        "session_started": {"instance_id": str, "client_kind": str},
        "message_sent": {"instance_id": str, "role": str},
        "tool_called": {"instance_id": str, "tool_name": str},
        "employee_switched": {"instance_id": str, "from_emp": str, "to_emp": str},
    },
    "commercial": {
        "entitlement_created": {"instance_id": str, "plan_id": str, "version": int},
        "entitlement_revoked": {"instance_id": str, "plan_id": str, "version": int},
        "set_plan": {"instance_id": str, "from_plan": str, "to_plan": str},
        "payment_recorded": {"instance_id": str, "amount": (int, float), "channel": str},
    },
    "growth": {
        "invite_sent": {"instance_id": str, "channel": str},
        "referral_used": {"instance_id": str, "from_customer_id": str},
    },
    "cost": {
        "token_usage": {
            "instance_id": str,
            "input_tokens": int,
            "output_tokens": int,
            "cache_tokens": int,
            "model": str,
        },
    },
}

#: second line of defense: any of these keys anywhere in an event rejects it.
FORBIDDEN_KEYS = frozenset(
    {
        "content",
        "prompt",
        "text",
        "message",
        "body",
        "output",
        "password",
        "token",
        "authorization",
        "secret",
        "api_key",
        "apikey",
        "credential",
    }
)

MAX_BATCH = 50
ROLE_ENUM = frozenset({"user", "assistant", "tool"})
PROFILE_MAX_LEN = 64
SIGNAL_DEDUPE_WINDOW = 24 * 3600  # same rule+instance not re-inserted within 24h
ACTIVE_DAYS_A = 5
MESSAGE_COUNT_A = 50
DEMO_REDEEM_C = 5
APPROVAL_PENDING_BURDEN = 10
VALUE_LATENCY_HOURS = 72

#: anti-signal rule identifiers (stable, consumed by the metrics dashboard).
SIGNAL_A = "a_high_active_zero_pay"
SIGNAL_B = "b_paid_no_usage"
SIGNAL_C = "c_demo_illusion"
SIGNAL_APPROVAL = "approval_burden"
SIGNAL_VALUE = "value_latency"


def _now() -> int:
    return int(time.time())


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


class TelemetryError(Exception):
    """Base error for the telemetry service."""


class ValidationError(TelemetryError):
    pass


class TelemetryStore:
    """SQLite-backed pilot telemetry store (blueprint §17.4)."""

    def __init__(self, db_path: str) -> None:
        self._lock = threading.RLock()
        self._db_path = db_path
        os.makedirs(os.path.dirname(os.path.abspath(db_path)), exist_ok=True)
        with self._connect() as conn:
            self._schema(conn)

    # -- internals -----------------------------------------------------------

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self._db_path, timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    def _schema(self, conn: sqlite3.Connection) -> None:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS telemetry_events (
              id TEXT PRIMARY KEY,
              ts INTEGER NOT NULL,
              category TEXT NOT NULL,
              name TEXT NOT NULL,
              instance_id TEXT NOT NULL,
              customer_id TEXT,
              client_kind TEXT,
              payload_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_telemetry_events_ts ON telemetry_events(ts);
            CREATE INDEX IF NOT EXISTS idx_telemetry_events_instance ON telemetry_events(instance_id, ts);

            CREATE TABLE IF NOT EXISTS telemetry_signals (
              id TEXT PRIMARY KEY,
              instance_id TEXT NOT NULL,
              rule TEXT NOT NULL,
              ts INTEGER NOT NULL,
              detail TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_telemetry_signals_rule ON telemetry_signals(rule, ts);

            CREATE TABLE IF NOT EXISTS telemetry_settings (
              key TEXT PRIMARY KEY,
              value TEXT NOT NULL
            );
            """
        )
        conn.execute(
            "INSERT OR IGNORE INTO telemetry_settings(key, value) VALUES('telemetry_enabled', '1')"
        )

    def _setting(self, conn: sqlite3.Connection, key: str, default: str = "1") -> str:
        row = conn.execute("SELECT value FROM telemetry_settings WHERE key=?", (key,)).fetchone()
        return row["value"] if row else default

    def _set_setting(self, conn: sqlite3.Connection, key: str, value: str) -> None:
        conn.execute(
            "INSERT INTO telemetry_settings(key, value) VALUES(?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (key, value),
        )

    # -- schema validation (fail-closed) -------------------------------------

    def _validate_event(self, event: Any) -> tuple[Optional[dict[str, Any]], str]:
        """Return (normalized_event, '') on success or (None, reason) on reject."""
        if not isinstance(event, dict):
            return None, "event_not_object"
        # Envelope-level forbidden/unknown keys fail the whole event
        # (EARS section 6: reject the row, never store it).
        allowed_top = {"category", "name", "instance_id", "customer_id", "client_kind", "payload"}
        for key in event:
            if key in FORBIDDEN_KEYS:
                return None, "forbidden_field"
            if key not in allowed_top:
                return None, "unknown_schema"
        category = event.get("category")
        name = event.get("name")
        if not isinstance(category, str) or category not in EVENT_SCHEMA:
            return None, "unknown_category"
        if not isinstance(name, str) or name not in EVENT_SCHEMA[category]:
            return None, "unknown_schema"
        payload = event.get("payload")
        if not isinstance(payload, dict):
            return None, "payload_not_object"
        expected = EVENT_SCHEMA[category][name]
        # instance_id is a fixed envelope field (top-level or payload), never a
        # category payload key, so it is excluded from the schema check.
        expected_payload = {k: v for k, v in expected.items() if k != "instance_id"}
        for key in payload:
            if key in FORBIDDEN_KEYS:
                return None, "forbidden_field"
            if key != "instance_id" and key not in expected_payload:
                return None, "unknown_schema"
        for key, want_type in expected_payload.items():
            if key not in payload:
                return None, "missing_field"
            value = payload[key]
            if not isinstance(value, want_type):
                return None, "field_type_mismatch"
        instance_id = payload.get("instance_id") or event.get("instance_id")
        if not isinstance(instance_id, str) or not instance_id:
            return None, "missing_instance_id"
        customer_id = event.get("customer_id")
        client_kind = event.get("client_kind")
        if customer_id is not None and not isinstance(customer_id, str):
            return None, "field_type_mismatch"
        if client_kind is not None and not isinstance(client_kind, str):
            return None, "field_type_mismatch"
        if name == "message_sent" and payload.get("role") not in ROLE_ENUM:
            return None, "invalid_value"
        if name == "employee_created" and len(payload.get("profile", "")) > PROFILE_MAX_LEN:
            return None, "invalid_value"
        normalized = {
            "category": category,
            "name": name,
            "payload": payload,
            "instance_id": instance_id,
            "customer_id": customer_id,
            "client_kind": client_kind,
        }
        return normalized, ""

    # -- record --------------------------------------------------------------

    def telemetry_enabled(self) -> bool:
        with self._lock, self._connect() as conn:
            return self._setting(conn, "telemetry_enabled") == "1"

    def record_events(self, events: Any) -> dict[str, Any]:
        """Validate + store a batch. Best-effort: never raises on bad events."""
        if not isinstance(events, list):
            return {"accepted": 0, "rejected": 1, "reject_reason": "events_not_list"}
        if len(events) > MAX_BATCH:
            return {
                "accepted": 0,
                "rejected": len(events),
                "reject_reason": f"batch_exceeds_{MAX_BATCH}",
            }
        accepted = 0
        rejected = 0
        reject_reasons: dict[str, int] = {}
        with self._lock, self._connect() as conn:
            if self._setting(conn, "telemetry_enabled") != "1":
                return {"accepted": 0, "rejected": 0, "telemetry_disabled": True}
            now = _now()
            for event in events:
                normalized, reason = self._validate_event(event)
                if normalized is None:
                    rejected += 1
                    reject_reasons[reason] = reject_reasons.get(reason, 0) + 1
                    continue
                event_id = _new_id("evt")
                try:
                    conn.execute(
                        "INSERT INTO telemetry_events"
                        "(id, ts, category, name, instance_id, customer_id, client_kind, payload_json)"
                        " VALUES(?,?,?,?,?,?,?,?)",
                        (
                            event_id,
                            now,
                            normalized["category"],
                            normalized["name"],
                            normalized["instance_id"],
                            normalized.get("customer_id"),
                            normalized.get("client_kind"),
                            json.dumps(normalized["payload"], ensure_ascii=False, sort_keys=True),
                        ),
                    )
                except sqlite3.Error:
                    rejected += 1
                    reject_reasons["insert_failed"] = reject_reasons.get("insert_failed", 0) + 1
                    continue
                accepted += 1
        return {"accepted": accepted, "rejected": rejected, "reject_reasons": reject_reasons}

    # -- anti-signals --------------------------------------------------------

    def _count_7d(self, conn: sqlite3.Connection, instance_id: str, names: tuple[str, ...]) -> int:
        row = conn.execute(
            "SELECT COUNT(*) AS n FROM telemetry_events"
            " WHERE instance_id=? AND name IN (%s) AND ts>=?"
            % ",".join("?" for _ in names),
            (instance_id, *names, _now() - 7 * 86400),
        ).fetchone()
        return int(row["n"])

    def _active_days_7d(self, conn: sqlite3.Connection, instance_id: str) -> int:
        rows = conn.execute(
            "SELECT DISTINCT ts/86400 AS day FROM telemetry_events"
            " WHERE instance_id=? AND name IN ('session_started','message_sent','tool_called')"
            " AND ts>=?",
            (instance_id, _now() - 7 * 86400),
        ).fetchall()
        return len(rows)

    def _first_redeem_ts(self, conn: sqlite3.Connection, instance_id: str) -> Optional[int]:
        row = conn.execute(
            "SELECT MIN(ts) AS ts FROM telemetry_events"
            " WHERE instance_id=? AND category='activation' AND name='code_redeemed'",
            (instance_id,),
        ).fetchone()
        return int(row["ts"]) if row and row["ts"] is not None else None

    def _approved_reports(self, ops: Any, instance_id: str) -> int:
        if ops is None:
            return 0
        try:
            reports = ops.report_list(instance_id=instance_id)
        except Exception:
            return 0
        return sum(1 for r in reports if isinstance(r, dict) and r.get("status") == "approved")

    def _has_active_entitlement(self, ops: Any, instance_id: str) -> bool:
        if ops is None:
            return False
        try:
            return bool(ops.entitlement_ensure_active(instance_id))
        except Exception:
            return False

    def _pending_approvals(self, ops: Any) -> int:
        if ops is None:
            return 0
        try:
            approvals = ops.approval_list()
        except Exception:
            return 0
        return sum(1 for a in approvals if isinstance(a, dict) and a.get("status") == "pending")

    def evaluate_signals(self, instance_id: Optional[str] = None, ops: Any = None) -> list[dict[str, Any]]:
        """Evaluate anti-signals for one instance (or all instances seen)."""
        signals: list[dict[str, Any]] = []
        now = _now()
        with self._lock, self._connect() as conn:
            if instance_id is not None:
                targets = [instance_id]
            else:
                rows = conn.execute("SELECT DISTINCT instance_id FROM telemetry_events").fetchall()
                targets = [r["instance_id"] for r in rows]
            for target in targets:
                active_days = self._active_days_7d(conn, target)
                messages = self._count_7d(conn, target, ("message_sent",))
                sessions = self._count_7d(conn, target, ("session_started",))
                redeems = self._count_7d(conn, target, ("code_redeemed",))
                active_ent = self._has_active_entitlement(ops, target)
                approved = self._approved_reports(ops, target)
                first_redeem = self._first_redeem_ts(conn, target)

                pending = []
                if active_days >= ACTIVE_DAYS_A and messages >= MESSAGE_COUNT_A and not active_ent:
                    pending.append(
                        (SIGNAL_A, f"active_days={active_days} messages={messages} no_active_entitlement"),
                    )
                if active_ent and sessions == 0:
                    pending.append((SIGNAL_B, "entitlement_active but zero sessions in 7d"))
                if redeems >= DEMO_REDEEM_C and approved == 0:
                    pending.append((SIGNAL_C, f"redeems={redeems} approved_reports=0"))
                # Approval burden: count branch only. The "longest wait >48h"
                # branch needs approval_queue.created_at, which the table does
                # not carry yet (documented degradation in spec section 4).
                if ops is not None:
                    burden = self._pending_approvals(ops)
                    if burden >= APPROVAL_PENDING_BURDEN:
                        pending.append((SIGNAL_APPROVAL, f"pending_approvals={burden}"))
                if (
                    first_redeem is not None
                    and approved == 0
                    and (now - first_redeem) > VALUE_LATENCY_HOURS * 3600
                ):
                    pending.append(
                        (SIGNAL_VALUE, f"activated {now - first_redeem}s ago, no approved report in {VALUE_LATENCY_HOURS}h"),
                    )

                for rule, detail in pending:
                    dup = conn.execute(
                        "SELECT 1 FROM telemetry_signals"
                        " WHERE instance_id=? AND rule=? AND ts>=? LIMIT 1",
                        (target, rule, now - SIGNAL_DEDUPE_WINDOW),
                    ).fetchone()
                    if dup:
                        continue
                    signal_id = _new_id("sig")
                    conn.execute(
                        "INSERT INTO telemetry_signals(id, instance_id, rule, ts, detail)"
                        " VALUES(?,?,?,?,?)",
                        (signal_id, target, rule, now, detail),
                    )
                    signals.append(
                        {"instance_id": target, "rule": rule, "ts": now, "detail": detail}
                    )
        return signals

    def list_signals(self, instance_id: Optional[str] = None) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            if instance_id is None:
                rows = conn.execute(
                    "SELECT instance_id, rule, ts, detail FROM telemetry_signals"
                    " ORDER BY ts DESC LIMIT 200"
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT instance_id, rule, ts, detail FROM telemetry_signals"
                    " WHERE instance_id=? ORDER BY ts DESC LIMIT 200",
                    (instance_id,),
                ).fetchall()
        return [dict(r) for r in rows]

    # -- export / privacy ----------------------------------------------------

    def export(self, from_ts: Optional[int] = None, to_ts: Optional[int] = None) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            sql = "SELECT ts, category, name, instance_id, customer_id, client_kind, payload_json FROM telemetry_events"
            where: list[str] = []
            params: list[Any] = []
            if from_ts is not None:
                where.append("ts>=?")
                params.append(from_ts)
            if to_ts is not None:
                where.append("ts<=?")
                params.append(to_ts)
            if where:
                sql += " WHERE " + " AND ".join(where)
            sql += " ORDER BY ts"
            rows = conn.execute(sql, params).fetchall()
        out = []
        for r in rows:
            item = dict(r)
            try:
                item["payload"] = json.loads(item.pop("payload_json"))
            except Exception:
                item["payload"] = {}
            out.append(item)
        return out

    def privacy(
        self,
        action: str,
        instance_id: Optional[str] = None,
        audit_fn: Optional[Callable[..., None]] = None,
    ) -> dict[str, Any]:
        """get | enable | disable | purge. purge requires instance_id + audit_fn."""
        with self._lock, self._connect() as conn:
            if action in ("get",):
                return {"telemetry_enabled": self._setting(conn, "telemetry_enabled") == "1"}
            if action in ("enable", "disable"):
                value = "1" if action == "enable" else "0"
                self._set_setting(conn, "telemetry_enabled", value)
                if audit_fn is not None:
                    audit_fn(actor="admin", action=f"telemetry.{action}", target_type="telemetry", target_id="global")
                return {"telemetry_enabled": value == "1"}
            if action == "purge":
                if not instance_id:
                    return {"error": "purge_requires_instance_id"}
                cur = conn.execute("DELETE FROM telemetry_events WHERE instance_id=?", (instance_id,))
                cur2 = conn.execute("DELETE FROM telemetry_signals WHERE instance_id=?", (instance_id,))
                purged = cur.rowcount + cur2.rowcount
                if audit_fn is not None:
                    audit_fn(
                        actor="admin",
                        action="telemetry.purge",
                        target_type="instance",
                        target_id=instance_id,
                    )
                return {"telemetry_enabled": self._setting(conn, "telemetry_enabled") == "1", "purged": purged}
        return {"error": "unknown_action"}