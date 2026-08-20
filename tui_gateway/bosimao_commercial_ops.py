"""Phase C commercial operations core (multi-tenant ops loop).

Layers customer -> instance -> entitlement -> approval queue -> daily report
state on top of the Phase A/B employee + connection-code core. The operator
faces these JSON-RPC surfaces (all admin_token gated, see server.py):

    bosimao.customer.*      create/list/get (password hashed with scrypt)
    bosimao.instance.*      create/list/get (links to a Phase A employee)
    bosimao.entitlement.*   create/list/revoke (per-instance monotonic version)
    bosimao.approval.*      create/decide/list (maker != checker, real evidence)
    bosimao.report.*        daily (server-side aggregation, no client usage)

Security red lines (from the hermes-port audit, must NOT replicate):
- F1: password hashes use scrypt with a per-password salt; plaintext is never
  stored and hashes are never returned to clients.
- F2: only opaque refs (ids) are returned; tokens/digests never leave.
- F3: approval evidence_ref must be a REAL existing report id, never a bare
  literal.
- F5: every method here requires the bosimao admin_token whitelist gate.
- F8: maker != checker is enforced for approvals/decisions.
- B1-B3: no debug prints of tokens/passwords.
- Audit: every commercial mutation writes an audit row (audit_log, PK id).
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import sqlite3
import threading
import time
import uuid
from typing import Any, Optional

#: scrypt cost parameters (Python hashlib defaults; n must be a power of two).
_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32

STATE_PROVISIONING = "provisioning"
STATE_READY = "ready"
STATE_DISABLED = "disabled"

ENTITLEMENT_ACTIVE = "active"
ENTITLEMENT_EXPIRED = "expired"
ENTITLEMENT_REVOKED = "revoked"

APPROVAL_PENDING = "pending"
APPROVAL_APPROVED = "approved"
APPROVAL_REJECTED = "rejected"

REPORT_DRAFT = "draft"
REPORT_NEEDS_REVIEW = "needs_review"
REPORT_APPROVED = "approved"
REPORT_REJECTED = "rejected"


class CommercialOpsError(Exception):
    """Base error for the commercial operations service."""


class NotFound(CommercialOpsError):
    pass


class Conflict(CommercialOpsError):
    pass


class ValidationError(CommercialOpsError):
    pass


def hash_password(password: str) -> str:
    """scrypt hash with a per-password salt; format ``scrypt$<salt-hex>$<digest-hex>``."""
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return f"scrypt${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, salt_hex, digest_hex = stored.split("$", 2)
        if algo != "scrypt":
            return False
        digest = hashlib.scrypt(
            password.encode("utf-8"),
            salt=bytes.fromhex(salt_hex),
            n=_SCRYPT_N,
            r=_SCRYPT_R,
            p=_SCRYPT_P,
            dklen=_SCRYPT_DKLEN,
        )
        return secrets.compare_digest(digest.hex(), digest_hex)
    except Exception:
        return False


def _now() -> int:
    return int(time.time())


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


class CommercialOps:
    """SQLite-backed commercial operations store (control-center service layer)."""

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
            CREATE TABLE IF NOT EXISTS customers (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              phone TEXT NOT NULL UNIQUE,
              password_hash TEXT NOT NULL,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS instances (
              id TEXT PRIMARY KEY,
              customer_id TEXT NOT NULL REFERENCES customers(id),
              name TEXT NOT NULL,
              employee_id TEXT,
              state TEXT NOT NULL DEFAULT 'provisioning',
              created_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS entitlements (
              id TEXT PRIMARY KEY,
              instance_id TEXT NOT NULL REFERENCES instances(id),
              plan_id TEXT NOT NULL,
              version INTEGER NOT NULL,
              issued_at INTEGER NOT NULL,
              expires_at INTEGER,
              status TEXT NOT NULL DEFAULT 'active',
              UNIQUE(instance_id, version)
            );
            CREATE TABLE IF NOT EXISTS approval_queue (
              id TEXT PRIMARY KEY,
              instance_id TEXT NOT NULL REFERENCES instances(id),
              task_ref TEXT NOT NULL,
              maker_id TEXT NOT NULL,
              checker_id TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'pending',
              evidence_ref TEXT,
              decided_at INTEGER,
              decided_by TEXT,
              checker_evidence_ref TEXT,
              work_runner_id TEXT
            );
            CREATE TABLE IF NOT EXISTS daily_reports (
              id TEXT PRIMARY KEY,
              instance_id TEXT NOT NULL REFERENCES instances(id),
              date TEXT NOT NULL,
              summary TEXT,
              usage TEXT,
              evidence_refs TEXT,
              status TEXT NOT NULL DEFAULT 'draft',
              UNIQUE(instance_id, date)
            );
            CREATE TABLE IF NOT EXISTS redemptions (
              id TEXT PRIMARY KEY,
              employee_id TEXT,
              instance_id TEXT,
              customer_id TEXT,
              code_prefix TEXT,
              consumed_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS audit_log (
              id TEXT PRIMARY KEY,
              ts INTEGER NOT NULL,
              actor TEXT NOT NULL,
              action TEXT NOT NULL,
              target_type TEXT,
              target_id TEXT,
              detail TEXT
            );
            """
        )
        conn.commit()
        self._migrate(conn)

    def _migrate(self, conn: sqlite3.Connection) -> None:
        """Idempotent column migrations for existing databases (Phase C v2)."""
        cols = {row[1] for row in conn.execute("PRAGMA table_info(approval_queue)").fetchall()}
        if "checker_evidence_ref" not in cols:
            conn.execute("ALTER TABLE approval_queue ADD COLUMN checker_evidence_ref TEXT")
            conn.commit()
        cols = {row[1] for row in conn.execute("PRAGMA table_info(approval_queue)").fetchall()}
        if "work_runner_id" not in cols:
            conn.execute("ALTER TABLE approval_queue ADD COLUMN work_runner_id TEXT")
            conn.commit()

    def _audit(self, conn: sqlite3.Connection, *, actor: str, action: str, target_type: str, target_id: str, detail: str = "") -> None:
        conn.execute(
            "INSERT INTO audit_log (id, ts, actor, action, target_type, target_id, detail) VALUES (?,?,?,?,?,?,?)",
            (_new_id("audit"), _now(), actor, action, target_type, target_id, detail[:2000]),
        )
    def audit(self, *, actor: str, action: str, target_type: str, target_id: str, detail: str = "") -> None:
        """Public audit entry (telemetry privacy purge leaves a trace here)."""
        with self._lock, self._connect() as conn:
            self._audit(conn, actor=actor, action=action, target_type=target_type, target_id=target_id, detail=detail)


    # -- customers -----------------------------------------------------------

    def customer_create(self, *, name: str, phone: str, password: str, actor: str = "admin") -> dict[str, Any]:
        if not phone or not name or not password:
            raise ValidationError("name/phone/password are required")
        customer_id = _new_id("cust")
        now = _now()
        password_hash = hash_password(password)
        try:
            with self._connect() as conn:
                conn.execute(
                    "INSERT INTO customers (id, name, phone, password_hash, created_at, updated_at) VALUES (?,?,?,?,?,?)",
                    (customer_id, name, phone, password_hash, now, now),
                )
                self._audit(conn, actor=actor, action="customer.create", target_type="customer", target_id=customer_id)
                conn.commit()
        except sqlite3.IntegrityError as exc:
            raise Conflict("phone already exists") from exc
        return {"customer_id": customer_id, "name": name, "phone": phone, "created_at": now}

    def customer_list(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT id, name, phone, created_at, updated_at FROM customers ORDER BY created_at"
            ).fetchall()
        return [dict(row) for row in rows]

    def customer_get(self, customer_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT id, name, phone, created_at, updated_at FROM customers WHERE id = ?", (customer_id,)
            ).fetchone()
        if row is None:
            raise NotFound("unknown customer")
        return dict(row)

    def customer_verify_password(self, customer_id: str, password: str) -> bool:
        """Used by tests / future login; never returns the hash."""
        with self._connect() as conn:
            row = conn.execute("SELECT password_hash FROM customers WHERE id = ?", (customer_id,)).fetchone()
        if row is None:
            raise NotFound("unknown customer")
        return verify_password(password, row["password_hash"])

    # -- instances -----------------------------------------------------------

    def instance_create(self, *, customer_id: str, name: str, employee_id: Optional[str] = None, actor: str = "admin") -> dict[str, Any]:
        self.customer_get(customer_id)
        instance_id = _new_id("inst")
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO instances (id, customer_id, name, employee_id, state, created_at) VALUES (?,?,?,?,?,?)",
                (instance_id, customer_id, name, employee_id, STATE_PROVISIONING, _now()),
            )
            self._audit(conn, actor=actor, action="instance.create", target_type="instance", target_id=instance_id, detail=f"customer={customer_id}")
            conn.commit()
        return self.instance_get(instance_id)

    def instance_get(self, instance_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM instances WHERE id = ?", (instance_id,)).fetchone()
        if row is None:
            raise NotFound("unknown instance")
        return dict(row)

    def instance_list(self, customer_id: Optional[str] = None) -> list[dict[str, Any]]:
        with self._connect() as conn:
            if customer_id:
                rows = conn.execute("SELECT * FROM instances WHERE customer_id = ? ORDER BY created_at", (customer_id,)).fetchall()
            else:
                rows = conn.execute("SELECT * FROM instances ORDER BY created_at").fetchall()
        return [dict(row) for row in rows]

    def instance_set_state(self, instance_id: str, state: str, actor: str = "admin") -> dict[str, Any]:
        if state not in (STATE_PROVISIONING, STATE_READY, STATE_DISABLED):
            raise ValidationError("invalid instance state")
        with self._connect() as conn:
            cur = conn.execute("UPDATE instances SET state = ? WHERE id = ?", (state, instance_id))
            if cur.rowcount == 0:
                raise NotFound("unknown instance")
            self._audit(conn, actor=actor, action="instance.setState", target_type="instance", target_id=instance_id, detail=f"state={state}")
            conn.commit()
        return self.instance_get(instance_id)

    # -- entitlements: plan (员工能力, R3: control-center-only) ------------------

    def instance_set_plan(self, *, instance_id: str, plan_id: str, actor: str = "admin") -> dict[str, Any]:
        """员工能力编辑: replace the instance's active plan.

        Every ACTIVE entitlement for the instance is revoked and a NEW
        entitlement is issued for ``plan_id`` (next monotonic version). The
        instance's plan drives the scopes a later redemption grants (contract
        ?4.2: plan_id -> scopes/capabilities), so changing it changes the
        employee's capability set. Fail-closed: unknown instance or empty
        plan_id raises; the mutation is audited (action ``instance.setPlan``)
        alongside the ``entitlement.create`` row.
        """
        cleaned_plan = (plan_id or "").strip()
        if not cleaned_plan:
            raise ValidationError("plan_id is required")
        self.instance_get(instance_id)
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE entitlements SET status = ? WHERE instance_id = ? AND status = ?",
                (ENTITLEMENT_REVOKED, instance_id, ENTITLEMENT_ACTIVE),
            )
            revoked = int(cur.rowcount)
            self._audit(
                conn,
                actor=actor,
                action="instance.setPlan",
                target_type="instance",
                target_id=instance_id,
                detail=f"plan={cleaned_plan} revoked_active={revoked}",
            )
            conn.commit()
        created = self.entitlement_create(instance_id=instance_id, plan_id=cleaned_plan, actor=actor)
        return {"instance": self.instance_get(instance_id), "entitlement": created}

    # -- entitlements --------------------------------------------------------

    def entitlement_create(self, *, instance_id: str, plan_id: str, expires_at: Optional[int] = None, actor: str = "admin") -> dict[str, Any]:
        self.instance_get(instance_id)
        now = _now()
        # Monotonic per-instance version. The UNIQUE(instance_id, version)
        # constraint is the race-safety backstop: if two concurrent creates
        # both read the same MAX, exactly one INSERT wins and the loser gets
        # an IntegrityError, so we recompute and retry.
        for attempt in range(8):
            entitlement_id = _new_id("ent")
            try:
                with self._connect() as conn:
                    version = conn.execute(
                        "SELECT COALESCE(MAX(version), 0) + 1 FROM entitlements WHERE instance_id = ?", (instance_id,)
                    ).fetchone()[0]
                    conn.execute(
                        "INSERT INTO entitlements (id, instance_id, plan_id, version, issued_at, expires_at, status) VALUES (?,?,?,?,?,?,?)",
                        (entitlement_id, instance_id, plan_id, version, now, expires_at, ENTITLEMENT_ACTIVE),
                    )
                    self._audit(conn, actor=actor, action="entitlement.create", target_type="entitlement", target_id=entitlement_id, detail=f"version={version}")
                    conn.commit()
                return {
                    "entitlement_id": entitlement_id,
                    "instance_id": instance_id,
                    "plan_id": plan_id,
                    "version": version,
                    "issued_at": now,
                    "expires_at": expires_at,
                    "status": ENTITLEMENT_ACTIVE,
                }
            except sqlite3.IntegrityError:
                if attempt == 7:
                    raise Conflict("entitlement version conflict") from None
                continue

    def entitlement_active_version(self, instance_id: str) -> Optional[int]:
        """Return the version of the instance's ACTIVE entitlement, or None.

        Used by the remote-update chain (blueprint 15): a session minted under
        an older entitlement version is stale once setPlan bumps the version.
        """
        with self._connect() as conn:
            row = conn.execute(
                "SELECT version FROM entitlements WHERE instance_id = ? AND status = ? "
                "AND (expires_at IS NULL OR expires_at > ?) ORDER BY version DESC LIMIT 1",
                (instance_id, ENTITLEMENT_ACTIVE, _now()),
            ).fetchone()
        return int(row["version"]) if row else None

    def approve_to_grant(
        self, *, orchestrator: Any, approval_id: str, action_id: str,
        expected_entitlement_version: int, action_class: str, resource: str,
        parameters: dict[str, Any], expires_at: int,
    ) -> dict[str, Any]:
        """Sole production authority for converting an approval into a Grant."""
        approval = self.approval_get(str(approval_id or "").strip())
        if approval["status"] != APPROVAL_APPROVED:
            raise ValidationError("approval is not approved")
        instance = self.instance_get(approval["instance_id"])
        try:
            expected = int(expected_entitlement_version)
        except (TypeError, ValueError):
            raise ValidationError("expected entitlement version is required") from None
        task = orchestrator.status(approval["task_ref"])
        if (
            task.get("team_id") != instance["customer_id"]
            or not instance.get("employee_id")
            or task.get("employee_id") != instance["employee_id"]
        ):
            raise ValidationError("commercial instance customer/employee does not own task")
        active_version = self.entitlement_active_version(instance["id"])
        if active_version is None or expected != active_version:
            raise ValidationError("entitlement version is stale or unavailable")
        return orchestrator._persist_authoritative_grant(
            approval=approval, instance_id=instance["id"], action_id=action_id,
            expected_entitlement_version=active_version,
            task_id=approval["task_ref"], tenant_id=instance["customer_id"],
            employee_id=instance["employee_id"], action_class=action_class,
            resource=resource, parameters=parameters, expires_at=expires_at,
        )

    def entitlement_list(self, instance_id: str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM entitlements WHERE instance_id = ? ORDER BY version", (instance_id,)
            ).fetchall()
        return [dict(row) for row in rows]

    def entitlement_revoke(self, entitlement_id: str, actor: str = "admin") -> dict[str, Any]:
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE entitlements SET status = ? WHERE id = ? AND status != ?",
                (ENTITLEMENT_REVOKED, entitlement_id, ENTITLEMENT_REVOKED),
            )
            if cur.rowcount == 0:
                row = conn.execute("SELECT id FROM entitlements WHERE id = ?", (entitlement_id,)).fetchone()
                if row is None:
                    raise NotFound("unknown entitlement")
                raise Conflict("entitlement already revoked")
            self._audit(conn, actor=actor, action="entitlement.revoke", target_type="entitlement", target_id=entitlement_id)
            conn.commit()
        row = conn.execute("SELECT * FROM entitlements WHERE id = ?", (entitlement_id,)).fetchone()
        return dict(row)

    # -- entitlements: runtime gate (Phase C v2) -------------------------------

    def entitlement_ensure_active(self, instance_id: str, now: Optional[int] = None) -> bool:
        """True when the instance has at least one ACTIVE entitlement whose
        expiry (if any) is still in the future. Revoked/expired plans do not
        satisfy the runtime gate."""
        current = now or _now()
        with self._connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) FROM entitlements "
                "WHERE instance_id = ? AND status = ? AND (expires_at IS NULL OR expires_at > ?)",
                (instance_id, ENTITLEMENT_ACTIVE, current),
            ).fetchone()
        return int(row[0]) > 0

    # -- approvals -----------------------------------------------------------

    def approval_create(
        self,
        *,
        instance_id: str,
        task_ref: str,
        maker_id: str,
        checker_id: str,
        evidence_ref: str,
        work_runner_id: Optional[str] = None,
        actor: str = "admin",
    ) -> dict[str, Any]:
        self.instance_get(instance_id)
        if maker_id == checker_id:
            raise ValidationError("maker and checker must differ")
        if work_runner_id and maker_id == work_runner_id:
            raise ValidationError("maker and work runner must differ")
        if work_runner_id and checker_id == work_runner_id:
            raise ValidationError("checker and work runner must differ")
        if not task_ref.strip() or not maker_id.strip() or not checker_id.strip():
            raise ValidationError("task_ref/maker_id/checker_id are required")
        # F3: evidence must be a REAL existing daily_report id, never a bare literal.
        if not self._evidence_exists(evidence_ref):
            raise ValidationError("evidence_ref must reference an existing report id")
        approval_id = _new_id("apr")
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO approval_queue (id, instance_id, task_ref, maker_id, checker_id, status, evidence_ref, work_runner_id) VALUES (?,?,?,?,?,?,?,?)",
                (approval_id, instance_id, task_ref, maker_id, checker_id, APPROVAL_PENDING, evidence_ref, work_runner_id),
            )
            self._audit(conn, actor=actor, action="approval.create", target_type="approval", target_id=approval_id, detail=f"evidence={evidence_ref} runner={work_runner_id or ''}")
            conn.commit()
        return self.approval_get(approval_id)

    def _evidence_exists(self, evidence_ref: str) -> bool:
        with self._connect() as conn:
            row = conn.execute("SELECT id FROM daily_reports WHERE id = ?", (evidence_ref,)).fetchone()
        return row is not None

    def approval_get(self, approval_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM approval_queue WHERE id = ?", (approval_id,)).fetchone()
        if row is None:
            raise NotFound("unknown approval")
        return dict(row)

    def approval_list(self, instance_id: Optional[str] = None) -> list[dict[str, Any]]:
        with self._connect() as conn:
            if instance_id:
                rows = conn.execute("SELECT * FROM approval_queue WHERE instance_id = ? ORDER BY decided_at, id", (instance_id,)).fetchall()
            else:
                rows = conn.execute("SELECT * FROM approval_queue ORDER BY decided_at, id").fetchall()
        return [dict(row) for row in rows]

    def approval_decide(
        self,
        approval_id: str,
        decision: str,
        decided_by: str,
        evidence_ref: Optional[str] = None,
        checker_evidence_ref: Optional[str] = None,
        actor: str = "admin",
    ) -> dict[str, Any]:
        if decision not in (APPROVAL_APPROVED, APPROVAL_REJECTED):
            raise ValidationError("decision must be approved or rejected")
        # F3: any evidence attached to a decision must be a REAL report id.
        for ref in (evidence_ref, checker_evidence_ref):
            if ref is not None and not self._evidence_exists(ref):
                raise ValidationError("evidence_ref must reference an existing report id")
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM approval_queue WHERE id = ?", (approval_id,)).fetchone()
            if row is None:
                raise NotFound("unknown approval")
            # Phase C v2 independent checker: the decision is made BY the
            # assigned checker (an independent review path, never the maker and
            # never an arbitrary admin). maker != checker holds for the whole
            # lifecycle because create() already rejects maker == checker.
            if decided_by == row["maker_id"]:
                raise ValidationError("maker cannot decide their own approval")
            if decided_by != row["checker_id"]:
                raise ValidationError("decision must be made by the assigned checker")
            if row["status"] != APPROVAL_PENDING:
                raise Conflict("approval already decided")
            conn.execute(
                "UPDATE approval_queue SET status = ?, decided_at = ?, decided_by = ?, "
                "evidence_ref = COALESCE(?, evidence_ref), checker_evidence_ref = COALESCE(?, checker_evidence_ref) "
                "WHERE id = ?",
                (decision, _now(), decided_by, evidence_ref, checker_evidence_ref, approval_id),
            )
            self._audit(
                conn,
                actor=actor,
                action="approval.decide",
                target_type="approval",
                target_id=approval_id,
                detail=f"decision={decision} by={decided_by} evidence={evidence_ref or row['evidence_ref'] or ''} checker_evidence={checker_evidence_ref or ''}",
            )
            conn.commit()
        return self.approval_get(approval_id)

    # -- daily reports -------------------------------------------------------

    def report_daily(self, *, instance_id: str, date: str, employee_home: Optional[str] = None, actor: str = "admin") -> dict[str, Any]:
        """Server-side daily aggregation for one instance on one date.

        Usage is computed from REAL server-side sources only: redemption
        consumption recorded by the service and (when the instance is linked to
        an employee whose HERMES_HOME is reachable) session rows in the
        employee's state.db. Client-supplied usage is never accepted.
        """
        self.instance_get(instance_id)
        if not date or not date.replace("-", "").isdigit():
            raise ValidationError("date must be YYYY-MM-DD")

        redemptions = self.redemption_count(instance_id, date)
        sessions = 0
        usage_tokens = 0
        if employee_home:
            sessions, usage_tokens = self._aggregate_employee_sessions(employee_home, date)

        usage = {
            "redemptions": redemptions,
            "sessions": sessions,
            "tokens": usage_tokens,
            "source": "server-side",
        }
        summary = f"{redemptions} redemption(s), {sessions} session(s), {usage_tokens} token(s) on {date}"
        report_id = _new_id("rep")
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO daily_reports (id, instance_id, date, summary, usage, evidence_refs, status) VALUES (?,?,?,?,?,?,?)",
                (report_id, instance_id, date, summary, json.dumps(usage), json.dumps([]), REPORT_DRAFT),
            )
            self._audit(conn, actor=actor, action="report.daily", target_type="report", target_id=report_id, detail=f"date={date}")
            conn.commit()
        return self.report_get(report_id)

    def _aggregate_employee_sessions(self, employee_home: str, date: str) -> tuple[int, int]:
        """Best-effort: count sessions + usage tokens in the employee's state.db."""
        state_db = os.path.join(employee_home, "state.db")
        if not os.path.isfile(state_db):
            return 0, 0
        try:
            conn = sqlite3.connect(f"file:{state_db}?mode=ro", uri=True, timeout=5)
            try:
                sessions = conn.execute(
                    "SELECT COUNT(*) FROM sessions WHERE substr(created_at, 1, 10) = ?", (date,)
                ).fetchone()[0]
                tokens = 0
                try:
                    # P2-2: tokens must be scoped to the report date, not the
                    # whole state.db - join usage rows to their session's date.
                    tokens = conn.execute(
                        "SELECT COALESCE(SUM(smu.total_tokens), 0) "
                        "FROM session_model_usage smu "
                        "JOIN sessions s ON s.id = smu.session_id "
                        "WHERE substr(s.created_at, 1, 10) = ?",
                        (date,),
                    ).fetchone()[0]
                except sqlite3.Error:
                    tokens = 0
                return int(sessions or 0), int(tokens or 0)
            finally:
                conn.close()
        except sqlite3.Error:
            return 0, 0

    def report_get(self, report_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM daily_reports WHERE id = ?", (report_id,)).fetchone()
        if row is None:
            raise NotFound("unknown report")
        result = dict(row)
        result["usage"] = json.loads(result.get("usage") or "{}")
        result["evidence_refs"] = json.loads(result.get("evidence_refs") or "[]")
        return result

    def report_list(self, instance_id: Optional[str] = None) -> list[dict[str, Any]]:
        with self._connect() as conn:
            if instance_id:
                rows = conn.execute("SELECT * FROM daily_reports WHERE instance_id = ? ORDER BY date", (instance_id,)).fetchall()
            else:
                rows = conn.execute("SELECT * FROM daily_reports ORDER BY date").fetchall()
        return [dict(row) for row in rows]

    def report_set_status(self, report_id: str, status: str, actor: str = "admin") -> dict[str, Any]:
        if status not in (REPORT_DRAFT, REPORT_NEEDS_REVIEW, REPORT_APPROVED, REPORT_REJECTED):
            raise ValidationError("invalid report status")
        with self._connect() as conn:
            cur = conn.execute("UPDATE daily_reports SET status = ? WHERE id = ?", (status, report_id))
            if cur.rowcount == 0:
                raise NotFound("unknown report")
            self._audit(conn, actor=actor, action="report.setStatus", target_type="report", target_id=report_id, detail=f"status={status}")
            conn.commit()
        return self.report_get(report_id)

    # -- redemptions (connection-code consumption) ---------------------------

    def record_redemption(self, *, employee_id: Optional[str], instance_id: Optional[str], customer_id: Optional[str], code_prefix: str, consumed_at: Optional[int] = None, actor: str = "system") -> None:
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO redemptions (id, employee_id, instance_id, customer_id, code_prefix, consumed_at) VALUES (?,?,?,?,?,?)",
                (_new_id("red"), employee_id, instance_id, customer_id, code_prefix[:16], consumed_at or _now()),
            )
            self._audit(conn, actor=actor, action="connectionCode.redeem", target_type="redemption", target_id="", detail=f"instance={instance_id or ''} code={code_prefix[:8]}...")
            conn.commit()

    def redemption_count(self, instance_id: str, date: str) -> int:
        with self._connect() as conn:
            # H1: consumed_at is a unix timestamp; the report date is a LOCAL
            # date, so compare with the same localtime basis.
            row = conn.execute(
                "SELECT COUNT(*) FROM redemptions WHERE instance_id = ? AND strftime('%Y-%m-%d', consumed_at, 'unixepoch', 'localtime') = ?",
                (instance_id, date),
            ).fetchone()
        return int(row[0])

    # -- audit ---------------------------------------------------------------

    def audit_list(self, limit: Optional[int] = 100) -> list[dict[str, Any]]:
        if limit is None:
            limit = 100
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM audit_log ORDER BY ts DESC LIMIT ?", (max(1, min(int(limit), 500)),)
            ).fetchall()
        return [dict(row) for row in rows]