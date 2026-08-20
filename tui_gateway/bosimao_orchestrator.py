from __future__ import annotations

import hashlib
import json
import re
import time
import uuid
from pathlib import Path
from typing import Any, Callable

from hermes_cli import kanban_db



class OrchestratorError(RuntimeError):
    """Base error for the employee-orchestrator adapter."""


class UnknownTaskError(OrchestratorError):
    """Raised when the canonical task ledger has no matching task."""


class LeaseConflictError(OrchestratorError):
    """Raised when another writer already owns the task lease."""


class StaleEpochError(OrchestratorError):
    """Raised when an old run attempts to write after ownership changed."""


class ReconcilePendingError(OrchestratorError):
    """Raised after an ambiguous external result; direct retry is forbidden."""


class AuthorizationError(OrchestratorError):
    """Raised when an external action lacks a live, matching Grant lineage."""


_EXTERNAL_ACTION_SCHEMA = """
CREATE TABLE IF NOT EXISTS orchestrator_goals (
    goal_id          TEXT PRIMARY KEY,
    tenant_id        TEXT NOT NULL,
    objective        TEXT NOT NULL,
    created_at       INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orchestrator_work_items (
    task_id          TEXT PRIMARY KEY,
    goal_id          TEXT NOT NULL REFERENCES orchestrator_goals(goal_id),
    tenant_id        TEXT NOT NULL,
    created_at       INTEGER NOT NULL,
    FOREIGN KEY(task_id) REFERENCES tasks(id)
);
CREATE TABLE IF NOT EXISTS orchestrator_managed_identities (
    employee_id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    role_id TEXT NOT NULL,
    entitlement_version INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS orchestrator_grants (
    grant_id         TEXT PRIMARY KEY,
    goal_id          TEXT NOT NULL REFERENCES orchestrator_goals(goal_id),
    task_id          TEXT NOT NULL REFERENCES tasks(id),
    tenant_id        TEXT NOT NULL,
    action_class     TEXT NOT NULL,
    resource         TEXT NOT NULL,
    approval_digest  TEXT NOT NULL,
    expires_at       INTEGER NOT NULL,
    revoked_at       INTEGER,
    created_at       INTEGER NOT NULL,
    action_id        TEXT UNIQUE,
    expected_entitlement_version INTEGER,
    employee_id      TEXT,
    identity_hash    TEXT,
    approval_id      TEXT,
    instance_id      TEXT
);
CREATE TABLE IF NOT EXISTS orchestrator_external_actions (
    action_id       TEXT PRIMARY KEY,
    task_id         TEXT NOT NULL,
    epoch           INTEGER NOT NULL,
    goal_id         TEXT,
    grant_id        TEXT,
    writer_id       TEXT,
    request_hash    TEXT,
    state           TEXT NOT NULL,
    receipt_json    TEXT,
    last_error      TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    FOREIGN KEY(task_id) REFERENCES tasks(id)
);
CREATE INDEX IF NOT EXISTS idx_orchestrator_external_task
ON orchestrator_external_actions(task_id, epoch);
CREATE TABLE IF NOT EXISTS orchestrator_checkpoints (
    checkpoint_id   TEXT PRIMARY KEY,
    task_id         TEXT NOT NULL,
    employee_id     TEXT NOT NULL,
    epoch           INTEGER NOT NULL,
    sequence_no     INTEGER NOT NULL,
    cursor_json     TEXT NOT NULL,
    evidence_digest TEXT NOT NULL,
    resume_hint     TEXT,
    created_at      INTEGER NOT NULL,
    FOREIGN KEY(task_id) REFERENCES tasks(id),
    UNIQUE(task_id, epoch, sequence_no)
);
CREATE INDEX IF NOT EXISTS idx_orchestrator_checkpoint_task
ON orchestrator_checkpoints(task_id, sequence_no DESC);
"""


_CHECKPOINT_CURSOR_FIELDS = frozenset({
    "step", "stage", "offset", "item_id", "page", "status",
    "artifact_digest", "pending_verification", "completed_items",
})
_CHECKPOINT_RUNTIME_FIELD_FRAGMENTS = (
    "stack", "pid", "process", "terminal", "buffer", "token", "memory",
    "reasoning", "thought", "traceback", "frame", "call_stack",
)
_CUSTOMER_RECEIPT_FIELDS = frozenset({
    "artifact_digest", "completed_at", "effect_status", "evidence_digest",
    "next_step", "reconcile_state", "risk", "status", "summary",
})
_CUSTOMER_RECEIPT_SENSITIVE_PATTERNS = tuple(re.compile(pattern, re.IGNORECASE) for pattern in (
    r"(?<![a-z0-9_])[a-z]:[\/]",
    r"(?:^|\s)\\+[^\\\s]+\\[^\\\s]+",
    r"(?<![a-z0-9_])/(?:home|users?|etc|var|tmp|opt|root|private|appdata)/",
    r"(?<![a-z0-9_])/(?:srv|mnt|data|workspace|customer)/",
    r"(?:^|\s)[a-z0-9_.-]+/(?:[a-z0-9_.-]+/)*[a-z0-9_.-]+",
    r"(?:^|[\/])\.\.(?:[\/]|$)",
    r"\b(?:command|cmd|shell|terminal)\s*[:=]",
    r"(?:^|\s)(?:run|exec|execute)\s+(?:rm|del|erase|rmdir|curl|wget|bash|sh|powershell|cmd|python|node|git|npm)\b",
    r"(?:^|\s)(?:powershell|pwsh|cmd\.exe|bash|sh|python(?:3)?|node|curl|wget|git|npm|uv|pip)\s+(?:--?\S+|[^\s]+\.(?:py|js|sh|ps1|bat|cmd)\b)",
    r"(?:&&|\|\||[;|]\s*(?:powershell|pwsh|cmd|bash|sh|python|node|curl|wget)\b)",
    r"\b(?:password|passwd|credential|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|secret|token)\s*[:=]",
    r"\bauthorization\s*:\s*[a-z][a-z0-9_-]*\b",
    r"\bbearer\s+[a-z0-9._~+/=-]{8,}",
    r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----",
    r"\b(?:sk|ghp|github_pat)-[a-z0-9_-]{8,}",
    r"\btraceback\s*\(most recent call last\)",
    r"\bstack\s*trace\b",
    r"\bexception\s+in\s+thread\b",
    r"(?:^|\s)at\s+[a-z0-9_.$<>]+\.[a-z0-9_$<>]+\([^)]*\.java:\d+\)",
    r"\bfile\s+[\"'][^\"']+[\"']\s*,\s*line\s+\d+",
    r"(?:^|\s)at\s+[a-z0-9_.$<>]+\s*\([^\n()]+:\d+:\d+\)",
    r"\b[a-z][a-z0-9_-]*[_-]id\s*[:=]",
    r"\binternal[-_ ](?:employee|writer|worker|tenant|owner)\b",
))


def _customer_receipt_string_is_safe(value: str, internal_ids: set[str]) -> bool:
    """Reject customer-visible text containing internal operational material."""
    if any(identifier and identifier in value for identifier in internal_ids):
        return False
    # Backslash-separated locations are operational path material.
    if re.search(r"\\[^\s]+\\[^\s]+", value):
        return False
    return not any(pattern.search(value) for pattern in _CUSTOMER_RECEIPT_SENSITIVE_PATTERNS)


def _validate_sha256(value: Any) -> str:
    digest = str(value or "").strip().lower()
    if len(digest) != 64 or any(ch not in "0123456789abcdef" for ch in digest):
        raise OrchestratorError("checkpoint evidence digest must be sha256")
    return digest


def _validate_business_cursor(cursor: Any) -> dict[str, Any]:
    if not isinstance(cursor, dict) or not cursor:
        raise OrchestratorError("checkpoint cursor is required")
    unknown = sorted(set(cursor) - _CHECKPOINT_CURSOR_FIELDS)
    if unknown:
        raise OrchestratorError("checkpoint cursor contains unsupported fields")
    def inspect(value: Any) -> None:
        if isinstance(value, dict):
            for key, nested in value.items():
                lowered = str(key).lower()
                if any(fragment in lowered for fragment in _CHECKPOINT_RUNTIME_FIELD_FRAGMENTS):
                    raise OrchestratorError("checkpoint cursor contains runtime state")
                inspect(nested)
        elif isinstance(value, list):
            for nested in value:
                inspect(nested)
        elif not isinstance(value, (str, int, float, bool, type(None))):
            raise OrchestratorError("checkpoint cursor contains unsupported value")
    inspect(cursor)
    return cursor


class OrchestratorService:
    """Thin employee-domain adapter over the canonical persistent task ledger.

    This class deliberately owns no task-status cache. Every projection and
    mutation opens the same durable ledger used by workers and the dispatcher,
    so a gateway restart or lost conversation context cannot create a second
    account of task state.
    """

    def __init__(
        self,
        db_path: str | Path | None = None,
        *,
        approval_reader: Callable[[str], dict[str, Any]] | None = None,
        entitlement_version_reader: Callable[[str], int | None] | None = None,
    ) -> None:
        self._db_path = Path(db_path) if db_path is not None else None
        # Canonical approval authority (commercial-ops store). The Grant
        # bridge reads the real approval row and the instance's active
        # entitlement version through these readers at grant time; it never
        # accepts caller-supplied approval evidence or version claims.
        self._approval_reader = approval_reader
        self._entitlement_version_reader = entitlement_version_reader

    def dispatch(
        self,
        *,
        title: str,
        employee_id: str,
        body: str | None = None,
        idempotency_key: str | None = None,
        team_id: str | None = None,
    ) -> dict[str, Any]:
        with kanban_db.connect_closing(self._db_path) as conn:
            task_id = kanban_db.create_task(
                conn,
                title=title,
                body=body,
                assignee=employee_id,
                created_by="bosimao-orchestrator",
                idempotency_key=idempotency_key,
                tenant=team_id,
            )
            task = kanban_db.get_task(conn, task_id)
            if task is None:  # pragma: no cover - defensive DB invariant
                raise UnknownTaskError(task_id)
            return self._project(task)

    def register_managed_identity(
        self, *, employee_id: str, tenant_id: str, role_id: str,
        entitlement_version: int,
    ) -> dict[str, Any]:
        """Persist a server-qualified employee identity in the canonical DB."""
        employee_id = str(employee_id or "").strip()
        tenant_id = str(tenant_id or "").strip()
        role_id = str(role_id or "").strip()
        try:
            version = int(entitlement_version)
        except (TypeError, ValueError):
            raise AuthorizationError("managed identity version is required") from None
        if not employee_id or not tenant_id or not role_id or version < 1:
            raise AuthorizationError("managed identity is incomplete")
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            with kanban_db.write_txn(conn):
                prior = conn.execute(
                    "SELECT * FROM orchestrator_managed_identities WHERE employee_id = ?",
                    (employee_id,),
                ).fetchone()
                if prior is not None and (
                    prior["tenant_id"] != tenant_id or prior["role_id"] != role_id
                ):
                    raise AuthorizationError("managed identity binding cannot change")
                conn.execute(
                    "INSERT INTO orchestrator_managed_identities "
                    "(employee_id, tenant_id, role_id, entitlement_version, created_at) "
                    "VALUES (?, ?, ?, ?, ?) ON CONFLICT(employee_id) DO UPDATE SET "
                    "entitlement_version = excluded.entitlement_version",
                    (employee_id, tenant_id, role_id, version, int(time.time())),
                )
        return {"employee_id": employee_id, "tenant_id": tenant_id,
                "role_id": role_id, "entitlement_version": version}

    def ensure_work_item_lineage(
        self, task_id: str, *, tenant_id: str, objective: str,
    ) -> dict[str, Any]:
        """Create or reread the canonical Goal→WorkItem binding."""
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            row = conn.execute(
                "SELECT goal_id, tenant_id FROM orchestrator_work_items WHERE task_id = ?",
                (task_id,),
            ).fetchone()
        if row is not None:
            if row["tenant_id"] != tenant_id:
                raise AuthorizationError("canonical WorkItem tenant mismatch")
            return {"goal_id": row["goal_id"], "task_id": task_id, "tenant_id": tenant_id}
        goal = self.create_goal(objective=objective, tenant_id=tenant_id)
        return self.bind_work_item(
            task_id, goal_id=goal["goal_id"], tenant_id=tenant_id
        )

    def managed_identity(self, employee_id: str, *, role_id: str | None = None) -> dict[str, Any]:
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            row = conn.execute(
                "SELECT employee_id, tenant_id, role_id, entitlement_version "
                "FROM orchestrator_managed_identities WHERE employee_id = ?",
                (str(employee_id or "").strip(),),
            ).fetchone()
        if row is None or (role_id is not None and row["role_id"] != role_id):
            raise AuthorizationError("managed employee identity is not qualified")
        return dict(row)

    def current_lease(self, task_id: str) -> dict[str, Any]:
        """Return the internal active lease for server-side replay handling."""
        with kanban_db.connect_closing(self._db_path) as conn:
            task = kanban_db.get_task(conn, task_id)
        if task is None:
            raise UnknownTaskError(task_id)
        return {"writer_id": task.claim_lock, "epoch": task.current_run_id,
                "claim_expires": task.claim_expires}

    def authorize_grant(
        self, *, task_id: str, grant_id: str | None,
        action_class: str, resource: str,
    ) -> dict[str, Any]:
        """Expose the live Grant check to narrow domain RPC adapters."""
        goal_id, tenant_id = self._validate_grant(
            task_id=task_id, grant_id=grant_id,
            action_class=action_class, resource=resource,
        )
        with kanban_db.connect_closing(self._db_path) as conn:
            row = conn.execute(
                "SELECT expected_entitlement_version, employee_id "
                "FROM orchestrator_grants WHERE grant_id = ?", (grant_id,),
            ).fetchone()
        return {"goal_id": goal_id, "tenant_id": tenant_id,
                "entitlement_version": int(row["expected_entitlement_version"]),
                "employee_id": str(row["employee_id"])}

    def status(self, task_id: str) -> dict[str, Any]:
        with kanban_db.connect_closing(self._db_path) as conn:
            task = kanban_db.get_task(conn, task_id)
            if task is None:
                raise UnknownTaskError(task_id)
            return self._project(task)

    def acquire(
        self,
        task_id: str,
        *,
        writer_id: str,
        ttl_seconds: int | None = None,
    ) -> dict[str, Any]:
        """Atomically acquire the running lease and return its fencing epoch."""
        writer_id = writer_id.strip()
        if not writer_id:
            raise LeaseConflictError("writer identity is required")
        with kanban_db.connect_closing(self._db_path) as conn:
            if kanban_db.get_task(conn, task_id) is None:
                raise UnknownTaskError(task_id)
            task = kanban_db.claim_task(
                conn,
                task_id,
                claimer=writer_id,
                ttl_seconds=ttl_seconds,
            )
            if task is None:
                raise LeaseConflictError("task lease is already owned")
            if task.current_run_id is None:  # pragma: no cover - DB invariant
                raise OrchestratorError("claimed task has no fencing epoch")
            projected = self._project(task)
            projected["epoch"] = task.current_run_id
            return projected

    def save_checkpoint(
        self,
        task_id: str,
        *,
        epoch: int,
        writer_id: str,
        cursor: dict[str, Any],
        evidence_digest: str,
        resume_hint: str | None = None,
    ) -> dict[str, Any]:
        """Append a verified business cursor for the current fenced owner."""
        self._assert_current_epoch(task_id, epoch, writer_id)
        cursor = _validate_business_cursor(cursor)
        digest = _validate_sha256(evidence_digest)
        encoded = json.dumps(cursor, sort_keys=True, separators=(",", ":"))
        now = int(time.time())
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            with kanban_db.write_txn(conn):
                task = kanban_db.get_task(conn, task_id)
                if (
                    task is None or task.status != "running"
                    or task.current_run_id != int(epoch)
                    or task.claim_lock != writer_id
                    or task.claim_expires is None or task.claim_expires <= now
                ):
                    raise StaleEpochError("stale fencing epoch or expired lease")
                sequence = int(conn.execute(
                    "SELECT COALESCE(MAX(sequence_no), 0) + 1 FROM orchestrator_checkpoints WHERE task_id = ?",
                    (task_id,),
                ).fetchone()[0])
                checkpoint_id = f"checkpoint-{uuid.uuid4().hex}"
                conn.execute(
                    "INSERT INTO orchestrator_checkpoints "
                    "(checkpoint_id, task_id, employee_id, epoch, sequence_no, cursor_json, evidence_digest, resume_hint, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (checkpoint_id, task_id, task.assignee or "", int(epoch), sequence, encoded, digest, resume_hint, now),
                )
        return {
            "checkpoint_id": checkpoint_id, "task_id": task_id,
            "employee_id": task.assignee, "epoch": int(epoch),
            "sequence_no": sequence, "cursor": cursor,
            "evidence_digest": digest, "resume_hint": resume_hint,
        }

    def resume(
        self,
        task_id: str,
        *,
        employee_id: str,
        writer_id: str,
        ttl_seconds: int | None = None,
    ) -> dict[str, Any]:
        """Acquire a fresh epoch and return the latest verified checkpoint."""
        employee_id = employee_id.strip()
        if not employee_id:
            raise LeaseConflictError("employee identity is required")
        now = int(time.time())
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            task = kanban_db.get_task(conn, task_id)
            if task is None:
                raise UnknownTaskError(task_id)
            if task.assignee != employee_id:
                raise AuthorizationError("task belongs to another employee")
            if task.status == "done" or task.status == "archived":
                raise LeaseConflictError("terminal task cannot be resumed")
            if task.status == "running":
                if task.claim_expires is not None and task.claim_expires > now:
                    raise LeaseConflictError("task lease is still active")
                if not kanban_db.reclaim_task(conn, task_id, reason="employee runtime restart"):
                    raise LeaseConflictError("expired task could not be reclaimed")
            checkpoint = conn.execute(
                "SELECT checkpoint_id, employee_id, epoch, sequence_no, cursor_json, evidence_digest, resume_hint, created_at "
                "FROM orchestrator_checkpoints WHERE task_id = ? ORDER BY sequence_no DESC LIMIT 1",
                (task_id,),
            ).fetchone()
            checkpoint_payload = None
            if checkpoint is not None:
                if checkpoint["employee_id"] != employee_id:
                    raise AuthorizationError("checkpoint belongs to another employee")
                try:
                    stored_cursor = json.loads(checkpoint["cursor_json"])
                except (TypeError, ValueError) as exc:
                    raise OrchestratorError("checkpoint cursor is corrupted") from exc
                checkpoint_payload = {
                    "checkpoint_id": checkpoint["checkpoint_id"],
                    "epoch": checkpoint["epoch"],
                    "sequence_no": checkpoint["sequence_no"],
                    "cursor": _validate_business_cursor(stored_cursor),
                    "evidence_digest": _validate_sha256(checkpoint["evidence_digest"]),
                    "resume_hint": checkpoint["resume_hint"],
                    "created_at": checkpoint["created_at"],
                }
        lease = self.acquire(task_id, writer_id=writer_id, ttl_seconds=ttl_seconds)
        lease["checkpoint"] = checkpoint_payload
        return lease

    def complete(
        self,
        task_id: str,
        *,
        epoch: int,
        writer_id: str,
        result: str | None = None,
    ) -> dict[str, Any]:
        """Accept a receipt only from the live lease and current epoch owner."""
        with kanban_db.connect_closing(self._db_path) as conn:
            task = kanban_db.get_task(conn, task_id)
            if task is None:
                raise UnknownTaskError(task_id)
            now = int(time.time())
            if (
                task.status != "running"
                or task.current_run_id != int(epoch)
                or task.claim_lock != writer_id
                or task.claim_expires is None
                or task.claim_expires <= now
            ):
                raise StaleEpochError("stale fencing epoch or expired lease")
            if not kanban_db.complete_task(
                conn,
                task_id,
                result=result,
                expected_run_id=int(epoch),
                expected_claim_lock=writer_id,
                require_unexpired_claim_at=now,
            ):
                raise StaleEpochError("stale fencing epoch")
            canonical = kanban_db.get_task(conn, task_id)
            if canonical is None:  # pragma: no cover - defensive DB invariant
                raise UnknownTaskError(task_id)
            projected = self._project(canonical)
            projected["epoch"] = int(epoch)
            return projected

    def create_goal(
        self, *, objective: str, tenant_id: str, goal_id: str | None = None
    ) -> dict[str, Any]:
        objective = objective.strip()
        tenant_id = tenant_id.strip()
        if not objective or not tenant_id:
            raise AuthorizationError("goal objective and tenant are required")
        goal_id = (goal_id or f"goal-{uuid.uuid4().hex}").strip()
        now = int(time.time())
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            with kanban_db.write_txn(conn):
                conn.execute(
                    "INSERT INTO orchestrator_goals (goal_id, tenant_id, objective, created_at) VALUES (?, ?, ?, ?)",
                    (goal_id, tenant_id, objective, now),
                )
        return {"goal_id": goal_id, "tenant_id": tenant_id, "objective": objective}

    def bind_work_item(self, task_id: str, *, goal_id: str, tenant_id: str) -> dict[str, Any]:
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            task = kanban_db.get_task(conn, task_id)
            goal = conn.execute(
                "SELECT tenant_id FROM orchestrator_goals WHERE goal_id = ?", (goal_id,)
            ).fetchone()
            if task is None:
                raise UnknownTaskError(task_id)
            if goal is None or goal["tenant_id"] != tenant_id or task.tenant != tenant_id:
                raise AuthorizationError("goal, work item, and tenant must match")
            with kanban_db.write_txn(conn):
                conn.execute(
                    "INSERT INTO orchestrator_work_items (task_id, goal_id, tenant_id, created_at) VALUES (?, ?, ?, ?)",
                    (task_id, goal_id, tenant_id, int(time.time())),
                )
        return {"goal_id": goal_id, "task_id": task_id, "tenant_id": tenant_id}

    def _persist_authoritative_grant(
        self, *, approval: dict[str, Any], instance_id: str, action_id: str,
        expected_entitlement_version: int,
        task_id: str, tenant_id: str, employee_id: str, action_class: str,
        resource: str, parameters: dict[str, Any], expires_at: int,
    ) -> dict[str, Any]:
        """Atomically bind one existing APPROVED approval to the Grant lineage.

        Authority is consumed, never caller-supplied: the approval row and
        the instance's active entitlement version are read from the canonical
        commercial-ops store through the injected readers at grant time, and
        ``expected_entitlement_version`` must equal that authoritative value.
        ``action_id`` is the idempotency identity: the complete request
        identity (task, tenant, employee, approval id and digest, the
        authoritative entitlement version, expiry, action class, resource,
        normalized parameters, instance) is persisted beside the Grant row; a
        replay returns the same Grant, while any changed binding is rejected.
        """
        action_id = str(action_id or "").strip()
        approval_id = str(approval.get("id") or "").strip()
        instance_id = str(instance_id or "").strip()
        employee_id, tenant_id = str(employee_id or "").strip(), str(tenant_id or "").strip()
        action_class, resource = str(action_class or "").strip(), str(resource or "").strip()
        if not action_id or not approval_id or not instance_id or not tenant_id or not employee_id or not action_class or not resource:
            raise AuthorizationError("approval grant identity and scope are required")
        try:
            expected = int(expected_entitlement_version)
        except (TypeError, ValueError):
            raise AuthorizationError("expected entitlement version is required") from None
        if expected <= 0:
            raise AuthorizationError("expected entitlement version must be positive")
        if int(expires_at) <= int(time.time()):
            raise AuthorizationError("approved grant expiry must be in the future")

        if approval.get("instance_id") != instance_id:
            raise AuthorizationError("approval instance mismatch")
        if approval.get("task_ref") != task_id:
            raise AuthorizationError("approval task mismatch")
        approval_digest = hashlib.sha256(
            json.dumps(approval, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()

        version = expected

        parameters_json = json.dumps(parameters or {}, sort_keys=True, separators=(",", ":"))
        identity_hash = hashlib.sha256("|".join((
            task_id, tenant_id, employee_id, approval_id, approval_digest,
            str(version), str(int(expires_at)), action_class, resource,
            parameters_json, instance_id,
        )).encode("utf-8")).hexdigest()
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            with kanban_db.write_txn(conn):
                task = kanban_db.get_task(conn, task_id)
                item = conn.execute("SELECT goal_id, tenant_id FROM orchestrator_work_items WHERE task_id = ?", (task_id,)).fetchone()
                if task is None or item is None or task.tenant != tenant_id or task.assignee != employee_id or item["tenant_id"] != tenant_id:
                    raise AuthorizationError("task, tenant, employee, and WorkItem must match")
                prior = conn.execute("SELECT * FROM orchestrator_grants WHERE action_id = ?", (action_id,)).fetchone()
                if prior is not None:
                    if prior["identity_hash"] != identity_hash:
                        raise AuthorizationError("action identity or parameters changed")
                    return {"grant_id": prior["grant_id"], "status": "granted", "idempotentReplay": True}
                grant_id = f"grant-{uuid.uuid4().hex}"
                conn.execute(
                    "INSERT INTO orchestrator_grants (grant_id, goal_id, task_id, tenant_id, action_class, resource, approval_digest, expires_at, created_at, action_id, expected_entitlement_version, employee_id, identity_hash, approval_id, instance_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (grant_id, item["goal_id"], task_id, tenant_id, action_class, resource, approval_digest, int(expires_at), int(time.time()), action_id, version, employee_id, identity_hash, approval_id, instance_id),
                )
        return {"grant_id": grant_id, "status": "granted", "idempotentReplay": False}


    def revoke_grant(self, grant_id: str) -> None:
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            with kanban_db.write_txn(conn):
                cur = conn.execute(
                    "UPDATE orchestrator_grants SET revoked_at = ? WHERE grant_id = ? AND revoked_at IS NULL",
                    (int(time.time()), grant_id),
                )
                if cur.rowcount != 1:
                    raise AuthorizationError("grant is unknown or already revoked")

    def lineage(self, action_id: str) -> dict[str, Any]:
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            row = conn.execute(
                "SELECT a.action_id, a.state, a.receipt_json, a.task_id, a.goal_id, a.grant_id, "
                "g.tenant_id, g.action_class, g.resource "
                "FROM orchestrator_external_actions a JOIN orchestrator_grants g ON g.grant_id = a.grant_id "
                "WHERE a.action_id = ?", (action_id,),
            ).fetchone()
            if row is None:
                raise AuthorizationError("action has no Grant lineage")
            return {
                "goal_id": row["goal_id"], "work_item_id": row["task_id"],
                "grant_id": row["grant_id"], "action_id": row["action_id"],
                "tenant_id": row["tenant_id"], "action_class": row["action_class"],
                "resource": row["resource"], "state": row["state"],
                "receipt": json.loads(row["receipt_json"]) if row["receipt_json"] else None,
            }

    def customer_receipt(self, action_id: str, *, tenant_id: str) -> dict[str, Any]:
        """Project a confirmed receipt through a tenant-bound customer allowlist."""
        tenant_id = str(tenant_id or "").strip()
        if not tenant_id:
            return {"verification_status": "not_verified", "receipt": {}}
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            row = conn.execute(
                "SELECT a.state, a.receipt_json, a.task_id, a.goal_id, a.grant_id, a.writer_id, "
                "g.goal_id AS grant_goal_id, g.task_id AS grant_task_id, "
                "g.tenant_id AS grant_tenant_id, g.approval_id AS grant_approval_id, "
                "g.instance_id AS grant_instance_id, g.employee_id AS grant_employee_id, "
                "w.tenant_id AS work_item_tenant_id, "
                "o.tenant_id AS goal_tenant_id, t.assignee, t.claim_lock "
                "FROM orchestrator_external_actions a "
                "LEFT JOIN orchestrator_grants g ON g.grant_id = a.grant_id "
                "LEFT JOIN orchestrator_work_items w ON w.task_id = a.task_id "
                "LEFT JOIN orchestrator_goals o ON o.goal_id = a.goal_id "
                "LEFT JOIN tasks t ON t.id = a.task_id "
                "WHERE a.action_id = ?", (action_id,),
            ).fetchone()
        lineage_verified = bool(
            row is not None and row["state"] == "confirmed"
            and row["goal_id"] and row["grant_id"]
            and row["grant_goal_id"] == row["goal_id"]
            and row["grant_task_id"] == row["task_id"]
            and row["grant_tenant_id"] == tenant_id
            and row["work_item_tenant_id"] == tenant_id
            and row["goal_tenant_id"] == tenant_id
        )
        if not lineage_verified:
            return {"verification_status": "not_verified", "receipt": {}}
        try:
            receipt = json.loads(row["receipt_json"] or "null")
        except (TypeError, ValueError):
            receipt = None
        if not isinstance(receipt, dict):
            return {"verification_status": "not_verified", "receipt": {}}
        projected = {
            key: receipt[key] for key in _CUSTOMER_RECEIPT_FIELDS
            if key in receipt
            and isinstance(receipt[key], (str, int, float, bool, type(None)))
        }
        internal_ids = {
            str(row[field]) for field in (
                "task_id", "goal_id", "grant_id", "grant_approval_id",
                "grant_instance_id", "grant_employee_id", "grant_tenant_id",
                "assignee", "claim_lock", "writer_id",
            )
            if row[field]
        }
        internal_ids.add(str(action_id))
        internal_ids.update(
            str(value) for key, value in receipt.items()
            if key not in _CUSTOMER_RECEIPT_FIELDS
            and isinstance(value, str) and value
        )
        if any(
            isinstance(value, str)
            and not _customer_receipt_string_is_safe(value, internal_ids)
            for value in projected.values()
        ):
            return {"verification_status": "not_verified", "receipt": {}}
        return {"verification_status": "verified", "receipt": projected}

    def execute_external(
        self,
        task_id: str,
        *,
        epoch: int,
        writer_id: str,
        action_id: str,
        grant_id: str | None = None,
        action_class: str | None = None,
        resource: str | None = None,
        request_payload: dict[str, Any],
        query_fact: Callable[[str], dict[str, Any] | None],
        perform: Callable[[str], dict[str, Any]],
    ) -> dict[str, Any]:
        """Persist intent, acquire one reconciler lease, then query before act."""
        self._assert_current_epoch(task_id, epoch, writer_id)
        goal_id, tenant_id = self._validate_grant(
            task_id=task_id,
            grant_id=grant_id,
            action_class=action_class,
            resource=resource,
        )
        request_json = json.dumps(
            request_payload, sort_keys=True, separators=(",", ":")
        )
        request_hash = hashlib.sha256(request_json.encode("utf-8")).hexdigest()
        owner_token = uuid.uuid4().hex
        now = int(time.time())
        lease_expires = now + 60
        first_attempt = False

        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            with kanban_db.write_txn(conn):
                row = conn.execute(
                    "SELECT task_id, epoch, goal_id, grant_id, state, request_hash, receipt_json, "
                    "reconcile_owner, reconcile_expires "
                    "FROM orchestrator_external_actions WHERE action_id = ?",
                    (action_id,),
                ).fetchone()
                if row and row["state"] == "confirmed":
                    if (
                        row["task_id"] != task_id
                        or int(row["epoch"]) != int(epoch)
                        or row["request_hash"] != request_hash
                        or row["goal_id"] != goal_id
                        or row["grant_id"] != grant_id
                    ):
                        raise StaleEpochError(
                            "external action identity or payload changed"
                        )
                    return json.loads(row["receipt_json"])
                if row is None:
                    first_attempt = True
                    conn.execute(
                        "INSERT INTO orchestrator_external_actions "
                        "(action_id, task_id, epoch, goal_id, grant_id, writer_id, state, request_hash, request_json, "
                        "reconcile_owner, reconcile_expires, created_at, updated_at) "
                        "VALUES (?, ?, ?, ?, ?, ?, 'reconciling', ?, ?, ?, ?, ?, ?)",
                        (
                            action_id, task_id, int(epoch), goal_id, grant_id, writer_id,
                            request_hash, request_json, owner_token, lease_expires, now, now,
                        ),
                    )
                else:
                    if row["task_id"] != task_id or int(row["epoch"]) != int(epoch):
                        raise StaleEpochError("external action belongs to another epoch")
                    if row["request_hash"] != request_hash:
                        raise StaleEpochError(
                            "external action identity or payload changed"
                        )
                    if (
                        row["state"] in {"reconciling", "attempting"}
                        and int(row["reconcile_expires"] or 0) > now
                    ):
                        raise ReconcilePendingError("another reconciler owns the action")
                    cur = conn.execute(
                        "UPDATE orchestrator_external_actions "
                        "SET state = 'reconciling', reconcile_owner = ?, "
                        "reconcile_expires = ?, updated_at = ? "
                        "WHERE action_id = ? AND ("
                        "state = 'reconcile_required' OR reconcile_expires <= ?)",
                        (owner_token, lease_expires, now, action_id, now),
                    )
                    if cur.rowcount != 1:
                        raise ReconcilePendingError("another reconciler owns the action")

        observed = query_fact(action_id)
        if observed is not None:
            return self._confirm_external(
                action_id, observed, state="reconciled", owner_token=owner_token
            )
        if not first_attempt:
            self._release_reconciler(action_id, owner_token, "external fact is absent")
            raise ReconcilePendingError(
                "external fact is still absent; direct retry is forbidden"
            )

        with kanban_db.connect_closing(self._db_path) as conn:
            with kanban_db.write_txn(conn):
                cur = conn.execute(
                    "UPDATE orchestrator_external_actions SET state = 'attempting', "
                    "updated_at = ? WHERE action_id = ? AND reconcile_owner = ? "
                    "AND reconcile_expires > ? AND state = 'reconciling'",
                    (int(time.time()), action_id, owner_token, int(time.time())),
                )
                if cur.rowcount != 1:
                    raise ReconcilePendingError("reconciler lease was lost before action")

        # Fact lookup is a race boundary: reclaim may rotate the task epoch.
        # Recheck the live owner and Grant before crossing into the external side effect.
        self._assert_current_epoch(task_id, epoch, writer_id)
        self._validate_grant(
            task_id=task_id,
            grant_id=grant_id,
            action_class=action_class,
            resource=resource,
        )

        try:
            receipt = perform(action_id)
        except Exception as exc:
            self._release_reconciler(
                action_id, owner_token, f"{type(exc).__name__}: {exc}"
            )
            raise ReconcilePendingError(
                "external response was ambiguous; reconcile before retry"
            ) from exc
        return self._confirm_external(
            action_id, receipt, state="confirmed", owner_token=owner_token
        )

    def cancel(self, task_id: str) -> dict[str, Any]:
        with kanban_db.connect_closing(self._db_path) as conn:
            task = kanban_db.get_task(conn, task_id)
            if task is None:
                raise UnknownTaskError(task_id)
            if task.status != "archived" and not kanban_db.archive_task(conn, task_id):
                raise OrchestratorError("task cancellation was not persisted")
            canonical = kanban_db.get_task(conn, task_id)
            if canonical is None:  # pragma: no cover - defensive DB invariant
                raise UnknownTaskError(task_id)
            return self._project(canonical)

    def _validate_grant(
        self,
        *,
        task_id: str,
        grant_id: str | None,
        action_class: str | None,
        resource: str | None,
    ) -> tuple[str, str]:
        if not grant_id or not action_class or not resource:
            raise AuthorizationError("a scoped Grant is required")
        now = int(time.time())
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            row = conn.execute(
                "SELECT g.goal_id, g.task_id, g.tenant_id, g.action_class, g.resource, "
                "g.expires_at, g.revoked_at, g.instance_id, g.expected_entitlement_version, "
                "w.goal_id AS work_goal, w.tenant_id AS work_tenant "
                "FROM orchestrator_grants g JOIN orchestrator_work_items w ON w.task_id = g.task_id "
                "WHERE g.grant_id = ?",
                (grant_id,),
            ).fetchone()
            if (
                row is None
                or row["task_id"] != task_id
                or row["goal_id"] != row["work_goal"]
                or row["tenant_id"] != row["work_tenant"]
                or row["action_class"] != action_class
                or row["resource"] != resource
                or row["revoked_at"] is not None
                or int(row["expires_at"]) <= now
            ):
                raise AuthorizationError("Grant is missing, expired, revoked, or out of scope")
            # Live entitlement re-check: the Grant was minted against an
            # authoritative entitlement version; before every external effect
            # the current active version must still match it. A plan bump or
            # downgrade invalidates the Grant at execution time, not only at
            # grant time.
            if self._entitlement_version_reader is not None and row["instance_id"]:
                active_version = self._entitlement_version_reader(str(row["instance_id"]))
                if active_version is None or int(row["expected_entitlement_version"]) != int(active_version):
                    raise AuthorizationError("Grant entitlement version is stale or unavailable")
            return str(row["goal_id"]), str(row["tenant_id"])

    def _assert_current_epoch(
        self,
        task_id: str,
        epoch: int,
        writer_id: str,
    ) -> None:
        with kanban_db.connect_closing(self._db_path) as conn:
            task = kanban_db.get_task(conn, task_id)
            if task is None:
                raise UnknownTaskError(task_id)
            now = int(time.time())
            if (
                task.status != "running"
                or task.current_run_id != int(epoch)
                or task.claim_lock != writer_id
                or task.claim_expires is None
                or task.claim_expires <= now
            ):
                raise StaleEpochError("stale fencing epoch or expired lease")

    def _confirm_external(
        self,
        action_id: str,
        receipt: dict[str, Any],
        *,
        state: str,
        owner_token: str,
    ) -> dict[str, Any]:
        persisted_receipt = {**receipt, "reconcile_state": state}
        encoded = json.dumps(
            persisted_receipt, sort_keys=True, separators=(",", ":")
        )
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            with kanban_db.write_txn(conn):
                cur = conn.execute(
                    "UPDATE orchestrator_external_actions "
                    "SET state = 'confirmed', receipt_json = ?, last_error = NULL, "
                    "reconcile_owner = NULL, reconcile_expires = NULL, updated_at = ? "
                    "WHERE action_id = ? AND reconcile_owner = ?",
                    (encoded, int(time.time()), action_id, owner_token),
                )
                if cur.rowcount != 1:
                    raise ReconcilePendingError("reconciler lease was lost before receipt")
        return persisted_receipt

    def _release_reconciler(
        self, action_id: str, owner_token: str, error: str
    ) -> None:
        with kanban_db.connect_closing(self._db_path) as conn:
            self._ensure_external_schema(conn)
            with kanban_db.write_txn(conn):
                conn.execute(
                    "UPDATE orchestrator_external_actions "
                    "SET state = 'reconcile_required', last_error = ?, "
                    "reconcile_owner = NULL, reconcile_expires = NULL, updated_at = ? "
                    "WHERE action_id = ? AND reconcile_owner = ?",
                    (error, int(time.time()), action_id, owner_token),
                )

    @staticmethod
    def _ensure_external_schema(conn: Any) -> None:
        conn.executescript(_EXTERNAL_ACTION_SCHEMA)
        columns = {
            row["name"] for row in conn.execute(
                "PRAGMA table_info(orchestrator_external_actions)"
            )
        }
        additions = {
            "writer_id": "TEXT",
            "request_hash": "TEXT",
            "request_json": "TEXT",
            "reconcile_owner": "TEXT",
            "reconcile_expires": "INTEGER",
        }
        grant_columns = {row["name"] for row in conn.execute("PRAGMA table_info(orchestrator_grants)")}
        for name, kind in {
            "action_id": "TEXT",
            "expected_entitlement_version": "INTEGER",
            "employee_id": "TEXT",
            "identity_hash": "TEXT",
            "approval_id": "TEXT",
            "instance_id": "TEXT",
        }.items():
            if name not in grant_columns:
                conn.execute(f"ALTER TABLE orchestrator_grants ADD COLUMN {name} {kind}")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_orchestrator_grants_action ON orchestrator_grants(action_id) WHERE action_id IS NOT NULL")
        for name, kind in additions.items():
            if name not in columns:
                conn.execute(
                    f"ALTER TABLE orchestrator_external_actions ADD COLUMN {name} {kind}"
                )
        conn.commit()

    @staticmethod
    def _project(task: kanban_db.Task) -> dict[str, Any]:
        return {
            "task_id": task.id,
            "title": task.title,
            "employee_id": task.assignee,
            "team_id": task.tenant,
            "status": task.status,
            "run_id": task.current_run_id,
            "created_at": task.created_at,
            "started_at": task.started_at,
            "completed_at": task.completed_at,
        }
