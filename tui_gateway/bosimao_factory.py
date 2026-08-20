"""Phase A trial employee factory (员工工厂) - local backend slice (blueprint 4.1 / 8).

Turns 客户资料 + 套餐 (customer profile + package) into a complete local
delivery draft (customer + employee team + capability plan + instance) and
drives the blueprint 4.1 provisioning state machine:

    draft -> validating -> assembling -> security_review -> provisioning
    -> connecting -> smoke_testing -> owner_review -> pilot_ready

Any non-terminal may land in ``rework_required`` (missing profile data) or
``blocked`` (security review failed); ``blocked`` resumes via ``resume`` back
to the last safe checkpoint. Active/suspend/retire transitions are later-phase
gates and intentionally NOT implemented here (see boundaries below).

What this slice really proves (blueprint 8.3): local positive/negative paths,
the query chain, idempotent duplicate-request handling, the security lock, and
trace/state evidence - all backed by automated tests. It is a ``pass_candidate``
only and never opens any of the five gates by itself.

Honest boundaries (blueprint 8.2):
- No real platform API, no real customer connection, no real business actions.
- Team members are generated IDENTITIES (role + identity ref), not live
  runtimes; spawning is the Phase A EmployeeManager's job.
- No payment / invoicing / subscription / auto-billing.
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
import time
import uuid
from typing import Any, Optional

from tui_gateway.bosimao_commercial_ops import (
    CommercialOps,
    CommercialOpsError,
    Conflict as OpsConflict,
    NotFound as OpsNotFound,
    STATE_PROVISIONING as OPS_STATE_PROVISIONING,
    STATE_READY as OPS_STATE_READY,
)

# --- provisioning state machine (blueprint 4.1) ---------------------------
STATE_DRAFT = "draft"
STATE_VALIDATING = "validating"
STATE_ASSEMBLING = "assembling"
STATE_SECURITY_REVIEW = "security_review"
STATE_PROVISIONING = "provisioning"
STATE_CONNECTING = "connecting"
STATE_SMOKE_TESTING = "smoke_testing"
STATE_OWNER_REVIEW = "owner_review"
STATE_PILOT_READY = "pilot_ready"
STATE_ACTIVE_LIMITED = "active_limited"
STATE_ACTIVE_STABLE = "active_stable"
STATE_REWORK_REQUIRED = "rework_required"
STATE_BLOCKED = "blocked"
STATE_RESUME_APPROVED = "resume_approved"
STATE_ERROR = "error"

#: Order of the generation pipeline (ends waiting on owner review).
_PIPELINE = (
    STATE_DRAFT,
    STATE_VALIDATING,
    STATE_ASSEMBLING,
    STATE_SECURITY_REVIEW,
    STATE_PROVISIONING,
    STATE_CONNECTING,
    STATE_SMOKE_TESTING,
    STATE_OWNER_REVIEW,
)

#: Terminal/locked states that ``run`` must never re-enter.
_RUN_LOCKED = frozenset(
    {
        STATE_REWORK_REQUIRED,
        STATE_BLOCKED,
        STATE_RESUME_APPROVED,
        STATE_ERROR,
        STATE_PILOT_READY,
        STATE_ACTIVE_LIMITED,
        STATE_ACTIVE_STABLE,
    }
)

#: Profile keys that are never persisted, hashed into the fingerprint, or
#: returned by projections (F1: plaintext credentials never leave).
_SECRET_KEYS = frozenset({"password"})


def _pkg(package_id: str) -> dict[str, Any]:
    package = PACKAGE_CATALOG.get(package_id)
    if package is None:
        raise FactoryValidationError(f"unknown package: {package_id}")
    return package


#: 套餐目录 (data-driven; the blueprint's Monday demo package is
#: ``amazon_operations`` with customer employee identity
#: ``amazon_operations_employee``).
PACKAGE_CATALOG: dict[str, dict[str, Any]] = {
    "amazon_operations": {
        "name": "Amazon Operations AI Employee",
        "employee_identity": "amazon_operations_employee",
        "instance_name": "amazon-operations-instance",
        "required_fields": ("customer_name", "phone", "platform_account", "region", "language"),
        "team": (
            {"role": "operations_analyst", "identity": "amazon_operations_analyst"},
            {"role": "inventory_manager", "identity": "amazon_inventory_manager"},
            {"role": "listing_optimizer", "identity": "amazon_listing_optimizer"},
        ),
        "capabilities": ("listing_optimization", "inventory_monitoring", "ad_performance"),
        "security_allowlist": ("platform_scope_readonly", "no_billing_access"),
    },
    "shopify_operations": {
        "name": "Shopify Operations AI Employee",
        "employee_identity": "shopify_operations_employee",
        "instance_name": "shopify-operations-instance",
        "required_fields": ("customer_name", "phone", "store_url", "currency", "language"),
        "team": (
            {"role": "catalog_analyst", "identity": "shopify_catalog_analyst"},
            {"role": "order_monitor", "identity": "shopify_order_monitor"},
        ),
        "capabilities": ("catalog_sync", "order_monitoring"),
        "security_allowlist": ("storefront_readonly", "no_payout_access"),
    },
}


class EmployeeFactoryError(Exception):
    """Base error for the employee factory service."""


class FactoryNotFound(EmployeeFactoryError):
    """Job (or referenced customer/instance) does not exist."""


class FactoryValidationError(EmployeeFactoryError):
    """Malformed input: unknown package, non-dict profile, bad state target."""


class FactoryConflict(EmployeeFactoryError):
    """State transition not allowed from the current state."""


def _now() -> int:
    return int(time.time())


def _new_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:16]}"


def _clean(value: Any) -> str:
    """Whitespace-trimmed string form; used for required-field checks."""
    return str(value or "").strip()


def _fingerprint(package_id: str, profile: dict[str, Any], tenant_id: str = "") -> str:
    """Stable request fingerprint (idempotency without an explicit key).

    Excludes secret keys (password) and the request key itself. Two identical
    requests within the SAME tenant collide and reuse the same job; the tenant
    is part of the digest so cross-tenant fingerprints never collide (M1).
    """
    safe = {
        str(k): profile[k]
        for k, v in sorted(profile.items())
        if k not in _SECRET_KEYS and k != "request_key"
    }
    payload = json.dumps(
        {"package": package_id, "profile": safe, "tenant": tenant_id},
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()[:32]


def _missing_fields(package_id: str, profile: dict[str, Any]) -> list[str]:
    """资料校验链: required fields per package + new-customer password."""
    package = _pkg(package_id)
    missing = [f for f in package["required_fields"] if not _clean(profile.get(f))]
    if not _clean(profile.get("customer_id")) and not _clean(profile.get("password")):
        missing.append("password")
    return sorted(set(missing))
class EmployeeFactory:
    """SQLite-backed local employee factory (control-center service layer).

    ``ops`` is the CommercialOps store the factory reuses for the customer,
    instance and entitlement artifacts (复用而非重造) - one shared SQLite DB
    normally, so the generated instance/entitlement rows are the SAME rows the
    control center already reads.
    """

    def __init__(self, db_path: str, ops: CommercialOps) -> None:
        self._lock = threading.RLock()
        self._db_path = db_path
        self._ops = ops
        import os as _os
        _os.makedirs(_os.path.dirname(_os.path.abspath(db_path)), exist_ok=True)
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
            CREATE TABLE IF NOT EXISTS factory_jobs (
              id TEXT PRIMARY KEY,
              request_key TEXT UNIQUE,
              fingerprint TEXT NOT NULL,
              customer_id TEXT,
              package_id TEXT NOT NULL,
              tenant_id TEXT NOT NULL,
              state TEXT NOT NULL,
              instance_id TEXT,
              entitlement_id TEXT,
              profile_json TEXT NOT NULL DEFAULT '{}',
              missing_fields TEXT NOT NULL DEFAULT '[]',
              security_issues TEXT NOT NULL DEFAULT '[]',
              error TEXT,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS factory_trace (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              job_id TEXT NOT NULL,
              ts INTEGER NOT NULL,
              event TEXT NOT NULL,
              state TEXT NOT NULL,
              detail TEXT NOT NULL DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS factory_team (
              id TEXT PRIMARY KEY,
              job_id TEXT NOT NULL,
              role TEXT NOT NULL,
              identity TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS factory_capability_plans (
              id TEXT PRIMARY KEY,
              job_id TEXT NOT NULL,
              package_id TEXT NOT NULL,
              capabilities TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS factory_delivery_drafts (
              id TEXT PRIMARY KEY,
              job_id TEXT NOT NULL,
              package_id TEXT NOT NULL,
              customer_id TEXT,
              content TEXT NOT NULL
            );
            """
        )
        # migration: add profile_json to pre-existing factory_jobs tables
        cols = {r[1] for r in conn.execute("PRAGMA table_info(factory_jobs)").fetchall()}
        if "profile_json" not in cols:
            conn.execute("ALTER TABLE factory_jobs ADD COLUMN profile_json TEXT NOT NULL DEFAULT '{}'")
        conn.commit()

    def _audit(self, *, actor: str, action: str, target_id: str, detail: str = "") -> None:
        # Reuse the commercial-ops audit store (single audit trail).
        self._ops.audit(actor=actor, action=action, target_type="factory_job", target_id=target_id, detail=detail)

    def _trace(self, conn: sqlite3.Connection, job_id: str, event: str, state: str, detail: str = "") -> None:
        conn.execute(
            "INSERT INTO factory_trace (job_id, ts, event, state, detail) VALUES (?,?,?,?,?)",
            (job_id, _now(), event, state, detail),
        )

    def _update_state(
        self, conn: sqlite3.Connection, job_id: str, state: str, *, event: Optional[str] = None, detail: str = ""
    ) -> None:
        conn.execute("UPDATE factory_jobs SET state = ?, updated_at = ? WHERE id = ?", (state, _now(), job_id))
        if event:
            self._trace(conn, job_id, event, state, detail)

    def _get_job_locked(self, job_id: str) -> Optional[sqlite3.Row]:
        with self._connect() as conn:
            return conn.execute("SELECT * FROM factory_jobs WHERE id = ?", (job_id,)).fetchone()

    # -- validation chain ----------------------------------------------------

    def validate(self, *, package_id: str, customer_profile: dict[str, Any]) -> dict[str, Any]:
        """资料校验链 (public): returns ``{valid, missing_fields, package_id}``.

        Never raises for missing data - it reports the checklist so the control
        center can drive 返修 (rework). Raises FactoryValidationError only for a
        truly malformed request (unknown package / non-dict profile).
        """
        if not isinstance(customer_profile, dict):
            raise FactoryValidationError("customer_profile must be an object")
        _pkg(package_id)
        missing = _missing_fields(package_id, customer_profile)
        customer_id = _clean(customer_profile.get("customer_id"))
        if customer_id:
            try:
                self._ops.customer_get(customer_id)
            except OpsNotFound:
                raise FactoryValidationError("customer_id does not exist") from None
        return {"valid": not missing, "missing_fields": missing, "package_id": package_id}

    # -- submit (套餐 -> 员工生成) --------------------------------------------

    def submit(
        self,
        *,
        package: str,
        customer_profile: dict[str, Any],
        request_key: Optional[str] = None,
        tenant_id: Optional[str] = None,
        actor: str = "admin",
    ) -> dict[str, Any]:
        """Submit a generation request.

        Idempotency: an existing job with the same ``request_key`` (or the same
        fingerprint when no key is given) is returned instead of creating a
        duplicate delivery. Validation failures land the job in
        ``rework_required`` with a missing-fields checklist (资料校验链).
        """
        if not isinstance(customer_profile, dict):
            raise FactoryValidationError("customer_profile must be an object")
        package = _clean(package)
        _pkg(package)
        tenant = _clean(tenant_id) or "default"
        key = _clean(request_key) or None
        if key:
            # namespace the key by tenant so cross-tenant keys never collide
            # (M2); the UNIQUE column then holds "<tenant>:<key>".
            key = f"{tenant}:{key}"
        fingerprint = _fingerprint(package, customer_profile, tenant)

        with self._lock:
            # Duplicate-request safety: request_key is the authoritative key;
            # the fingerprint catches identical keyless repeats.
            with self._connect() as conn:
                existing = None
                if key:
                    existing = conn.execute("SELECT * FROM factory_jobs WHERE request_key = ?", (key,)).fetchone()
                if existing is None:
                    existing = conn.execute(
                        "SELECT * FROM factory_jobs WHERE fingerprint = ? AND package_id = ? AND tenant_id = ? ORDER BY created_at",
                        (fingerprint, package, tenant),
                    ).fetchone()
                if existing is not None:
                    self._trace(conn, existing["id"], "submit.idempotent_hit", existing["state"], f"key={key or 'fingerprint'}")
                    conn.commit()
                    self._audit(actor=actor, action="factory.submit", target_id=existing["id"], detail="idempotent_hit")
                    return self._projection_locked(existing["id"])

            missing = _missing_fields(package, customer_profile)
            if missing:
                job_id = _new_id("fj")
                safe_profile = {k: v for k, v in customer_profile.items() if k not in _SECRET_KEYS}
                with self._connect() as conn:
                    conn.execute(
                        "INSERT INTO factory_jobs (id, request_key, fingerprint, package_id, tenant_id, state, profile_json, missing_fields, created_at, updated_at) "
                        "VALUES (?,?,?,?,?,?,?,?,?,?)",
                        (job_id, key, fingerprint, package, tenant, STATE_REWORK_REQUIRED, json.dumps(safe_profile, ensure_ascii=False), json.dumps(missing), _now(), _now()),
                    )
                    self._trace(conn, job_id, "submit.rework", STATE_REWORK_REQUIRED, "missing=" + ",".join(missing))
                    conn.commit()
                self._audit(actor=actor, action="factory.submit", target_id=job_id, detail="rework_required")
                return self._projection_locked(job_id)

            # 生成客户: reuse an existing customer or create one from the profile.
            customer_id = _clean(customer_profile.get("customer_id"))
            if customer_id:
                try:
                    self._ops.customer_get(customer_id)
                except OpsNotFound:
                    raise FactoryValidationError("customer_id does not exist") from None
            else:
                try:
                    created = self._ops.customer_create(
                        name=_clean(customer_profile.get("customer_name")),
                        phone=_clean(customer_profile.get("phone")),
                        password=str(customer_profile.get("password") or ""),
                        actor=actor,
                    )
                except OpsConflict:
                    raise FactoryValidationError(
                        "phone already registered; pass customer_id to reuse the existing customer"
                    ) from None
                customer_id = created["customer_id"]

            job_id = _new_id("fj")
            safe_profile = {k: v for k, v in customer_profile.items() if k not in _SECRET_KEYS}
            if customer_id:
                # backfill the created customer so re-validation does not
                # demand the (unpersisted, secret) password again
                safe_profile["customer_id"] = customer_id
            with self._connect() as conn:
                conn.execute(
                    "INSERT INTO factory_jobs (id, request_key, fingerprint, customer_id, package_id, tenant_id, state, profile_json, created_at, updated_at) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?)",
                    (job_id, key, fingerprint, customer_id, package, tenant, STATE_DRAFT, json.dumps(safe_profile, ensure_ascii=False), _now(), _now()),
                )
                self._trace(conn, job_id, "submit", STATE_DRAFT, f"customer={customer_id}")
                conn.commit()
            self._audit(actor=actor, action="factory.submit", target_id=job_id, detail="draft")
            return self._projection_locked(job_id)
    # -- generation pipeline -------------------------------------------------

    def run(self, job_id: str, actor: str = "admin") -> dict[str, Any]:
        """Execute the pipeline; on any unexpected exception mark the job
        ``error`` (trace + audit, blueprint 4.1) and re-raise so callers see
        the failure instead of silently stopping mid-pipeline."""
        try:
            return self._run_inner(job_id, actor=actor)
        except Exception as exc:
            try:
                self._mark_error(job_id, str(exc))
            except Exception:
                pass
            raise

    def _run_inner(self, job_id: str, actor: str = "admin") -> dict[str, Any]:
        """Execute the generation pipeline to ``owner_review`` (or a failure
        state). No-op when the job is locked/terminal or already waiting."""
        with self._lock:
            job = self._get_job_locked(job_id)
            if job is None:
                raise FactoryNotFound("unknown factory job")
            if job["state"] in _RUN_LOCKED or job["state"] == STATE_OWNER_REVIEW:
                return self._projection_locked(job_id)

            state = job["state"]
            package = _pkg(job["package_id"])
            customer_profile = self._load_profile(job)

            # re-validate at the checkpoint (draft) so rework stays honest.
            if state == STATE_DRAFT:
                missing = _missing_fields(job["package_id"], customer_profile)
                if missing:
                    self._mark_rework(job_id, missing, event="run.rework")
                    return self._projection_locked(job_id)
                self._transition(job_id, STATE_VALIDATING, event="run.step", detail="profile ok")

            if state in (STATE_DRAFT, STATE_VALIDATING):
                self._assemble(job_id, package, customer_profile)
                state = STATE_ASSEMBLING

            if state == STATE_ASSEMBLING:
                issues = self._security_review(package, customer_profile)
                if issues:
                    self._block(job_id, issues)
                    return self._projection_locked(job_id)
                self._transition(job_id, STATE_SECURITY_REVIEW, event="run.step", detail="security ok")
                state = STATE_SECURITY_REVIEW

            if state == STATE_SECURITY_REVIEW:
                # retry-idempotent: an interrupted run may already have created
                # the instance; reuse it instead of duplicating (S2).
                instance_id = job["instance_id"] or ""
                if not instance_id:
                    instance = self._ops.instance_create(
                        customer_id=job["customer_id"],
                        name=package["instance_name"],
                        employee_id=package["employee_identity"],
                        actor=actor,
                    )
                    instance_id = instance["id"]
                    with self._connect() as conn:
                        conn.execute("UPDATE factory_jobs SET instance_id = ? WHERE id = ?", (instance_id, job_id))
                        self._trace(conn, job_id, "run.step", STATE_PROVISIONING, f"instance={instance_id}")
                        conn.commit()
                state = STATE_PROVISIONING

            if state == STATE_PROVISIONING:
                # retry-idempotent: reuse an entitlement created by an earlier
                # interrupted run (S2).
                entitlement_id = job["entitlement_id"] or ""
                if not entitlement_id:
                    entitlement = self._ops.entitlement_create(
                        instance_id=instance_id, plan_id=job["package_id"], actor=actor
                    )
                    entitlement_id = entitlement["entitlement_id"]
                    with self._connect() as conn:
                        conn.execute("UPDATE factory_jobs SET entitlement_id = ? WHERE id = ?", (entitlement_id, job_id))
                        self._trace(conn, job_id, "run.step", STATE_CONNECTING, f"entitlement={entitlement_id}")
                        conn.commit()
                state = STATE_CONNECTING

            if state == STATE_CONNECTING:
                problems = self._smoke_test(job_id, package)
                if problems:
                    self._mark_error(job_id, "; ".join(problems))
                    return self._projection_locked(job_id)
                self._transition(job_id, STATE_SMOKE_TESTING, event="run.step", detail="smoke ok")
                state = STATE_SMOKE_TESTING

            if state == STATE_SMOKE_TESTING:
                self._transition(job_id, STATE_OWNER_REVIEW, event="run.step", detail="waiting for owner review")

            self._audit(actor=actor, action="factory.run", target_id=job_id, detail="pipeline=" + job["state"])
            return self._projection_locked(job_id)

    def _load_profile(self, job: sqlite3.Row) -> dict[str, Any]:
        """Rebuild the profile snapshot: job.profile_json first (submit/rework
        persisted it), falling back to the assembled delivery draft."""
        stored = job["profile_json"] if "profile_json" in job.keys() else None
        if stored:
            try:
                profile = json.loads(stored)
                if isinstance(profile, dict):
                    return profile
            except Exception:
                pass
        with self._connect() as conn:
            row = conn.execute(
                "SELECT content FROM factory_delivery_drafts WHERE job_id = ?", (job["id"],)
            ).fetchone()
        if row is None:
            return {}
        content = json.loads(row["content"])
        profile = content.get("profile") or {}
        # restore customer identity so re-validation stays complete
        if content.get("customer_id") and not profile.get("customer_id"):
            profile["customer_id"] = content["customer_id"]
        return profile

    def _assemble(self, job_id: str, package: dict[str, Any], profile: dict[str, Any]) -> None:
        """assembling: build delivery draft + employee team + capability plan."""
        draft_id = _new_id("fd")
        plan_id = _new_id("fcp")
        content = {
            "package_id": package["name"],
            "customer_id": profile.get("customer_id"),
            "employee_identity": package["employee_identity"],
            # profile snapshot WITHOUT secrets (password never persisted)
            "profile": {k: v for k, v in profile.items() if k not in _SECRET_KEYS},
            "team": list(package["team"]),
            "capabilities": list(package["capabilities"]),
            "security_allowlist": list(package["security_allowlist"]),
        }
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO factory_delivery_drafts (id, job_id, package_id, customer_id, content) VALUES (?,?,?,?,?)",
                (draft_id, job_id, package["name"], profile.get("customer_id"), json.dumps(content)),
            )
            for member in package["team"]:
                conn.execute(
                    "INSERT INTO factory_team (id, job_id, role, identity) VALUES (?,?,?,?)",
                    (_new_id("ft"), job_id, member["role"], member["identity"]),
                )
            conn.execute(
                "INSERT INTO factory_capability_plans (id, job_id, package_id, capabilities) VALUES (?,?,?,?)",
                (plan_id, job_id, package["name"], json.dumps(list(package["capabilities"]))),
            )
            self._trace(conn, job_id, "run.step", STATE_ASSEMBLING, f"draft={draft_id} team={len(package['team'])}")
            conn.commit()

    def _security_review(self, package: dict[str, Any], profile: dict[str, Any]) -> list[str]:
        """security_review: every requested scope must be in the package
        allowlist; team roles must never be privileged."""
        allowlist = set(package["security_allowlist"])
        requested = profile.get("requested_scopes") or []
        if not isinstance(requested, list):
            requested = [requested] if requested else []
        issues = [f"scope not allowed: {s}" for s in requested if str(s) not in allowlist]
        privileged = {"admin", "root", "billing", "superuser"}
        bad_roles = [r for r in (m.get("role", "") for m in package["team"]) if r.lower() in privileged]
        if bad_roles:
            issues.append(f"privileged role in package: {bad_roles}")
        return issues

    def _smoke_test(self, job_id: str, package: dict[str, Any]) -> list[str]:
        """smoke_testing: verify every artifact exists and is linked."""
        problems: list[str] = []
        with self._connect() as conn:
            draft = conn.execute("SELECT id FROM factory_delivery_drafts WHERE job_id = ?", (job_id,)).fetchone()
            team_count = conn.execute("SELECT COUNT(*) FROM factory_team WHERE job_id = ?", (job_id,)).fetchone()[0]
            plan = conn.execute("SELECT id FROM factory_capability_plans WHERE job_id = ?", (job_id,)).fetchone()
        if draft is None:
            problems.append("delivery draft missing")
        if team_count != len(package["team"]):
            problems.append(f"team count {team_count} != {len(package['team'])}")
        if plan is None:
            problems.append("capability plan missing")
        with self._connect() as conn:
            row = conn.execute("SELECT instance_id, entitlement_id FROM factory_jobs WHERE id = ?", (job_id,)).fetchone()
        if not row or not row["instance_id"]:
            problems.append("instance missing")
        else:
            try:
                instance = self._ops.instance_get(row["instance_id"])
                if instance.get("state") != OPS_STATE_PROVISIONING:
                    problems.append("instance not provisioning")
            except OpsNotFound:
                problems.append("instance not found in ops")
        if not row or not row["entitlement_id"]:
            problems.append("entitlement missing")
        elif not self._ops.entitlement_ensure_active(row["instance_id"]):
            problems.append("no active entitlement")
        return problems

    def approve(self, job_id: str, actor: str = "admin") -> dict[str, Any]:
        """owner_review -> pilot_ready (and instance ready in ops)."""
        with self._lock:
            job = self._get_job_locked(job_id)
            if job is None:
                raise FactoryNotFound("unknown factory job")
            if job["state"] != STATE_OWNER_REVIEW:
                raise FactoryConflict(f"approve only allowed from owner_review (state={job['state']})")
            if job["instance_id"]:
                self._ops.instance_set_state(job["instance_id"], OPS_STATE_READY, actor=actor)
            with self._connect() as conn:
                self._update_state(conn, job_id, STATE_PILOT_READY, event="approve", detail=f"actor={actor}")
                conn.commit()
            self._audit(actor=actor, action="factory.approve", target_id=job_id, detail="pilot_ready")
            return self._projection_locked(job_id)
    # -- query chain + rework -------------------------------------------------

    def get(self, job_id: str, tenant_id: Optional[str] = None) -> dict[str, Any]:
        """查询链: job + delivery draft + team + capability plan + instance +
        entitlement. Scoped to ``tenant_id`` when supplied (租户隔离)."""
        with self._lock:
            job = self._get_job_locked(job_id)
            if job is None:
                raise FactoryNotFound("unknown factory job")
            if tenant_id and _clean(tenant_id) != job["tenant_id"]:
                raise FactoryNotFound("unknown factory job")
            return self._projection_locked(job_id)

    def list(self, tenant_id: Optional[str] = None) -> list[dict[str, Any]]:
        with self._lock:
            with self._connect() as conn:
                if tenant_id:
                    rows = conn.execute(
                        "SELECT * FROM factory_jobs WHERE tenant_id = ? ORDER BY created_at", (_clean(tenant_id),)
                    ).fetchall()
                else:
                    rows = conn.execute("SELECT * FROM factory_jobs ORDER BY created_at").fetchall()
            return [self._projection_locked(row["id"]) for row in rows]

    def trace(self, job_id: str) -> list[dict[str, Any]]:
        with self._lock:
            job = self._get_job_locked(job_id)
            if job is None:
                raise FactoryNotFound("unknown factory job")
            with self._connect() as conn:
                rows = conn.execute(
                    "SELECT ts, event, state, detail FROM factory_trace WHERE job_id = ? ORDER BY id", (job_id,)
                ).fetchall()
            return [dict(row) for row in rows]

    def rework(
        self,
        job_id: str,
        customer_profile: dict[str, Any],
        actor: str = "admin",
    ) -> dict[str, Any]:
        """缺资料返修: fill the missing fields, then resume from the last safe
        checkpoint (draft) and re-run the pipeline. Still-missing data keeps
        the job in ``rework_required`` with an updated checklist."""
        if not isinstance(customer_profile, dict):
            raise FactoryValidationError("customer_profile must be an object")
        with self._lock:
            job = self._get_job_locked(job_id)
            if job is None:
                raise FactoryNotFound("unknown factory job")
            _pkg(job["package_id"])
            missing = _missing_fields(job["package_id"], customer_profile)
            if missing:
                with self._connect() as conn:
                    conn.execute(
                        "UPDATE factory_jobs SET missing_fields = ?, error = NULL, updated_at = ? WHERE id = ?",
                        (json.dumps(missing), _now(), job_id),
                    )
                    self._trace(conn, job_id, "rework.rejected", STATE_REWORK_REQUIRED, "missing=" + ",".join(missing))
                    conn.commit()
                self._audit(actor=actor, action="factory.rework", target_id=job_id, detail="still_missing")
                return self._projection_locked(job_id)

            # accepted: reset to the safe checkpoint and regenerate.
            customer_id = _clean(customer_profile.get("customer_id")) or job["customer_id"]
            if not customer_id:
                # the rework path may be the first complete submission: create
                # the customer now so the resumed pipeline can provision
                try:
                    created = self._ops.customer_create(
                        name=_clean(customer_profile.get("customer_name")),
                        phone=_clean(customer_profile.get("phone")),
                        password=str(customer_profile.get("password") or ""),
                        actor=actor,
                    )
                except OpsConflict:
                    raise FactoryValidationError(
                        "phone already registered; pass customer_id to reuse the existing customer"
                    ) from None
                customer_id = created["customer_id"]
            safe_profile = {k: v for k, v in customer_profile.items() if k not in _SECRET_KEYS}
            if customer_id:
                safe_profile["customer_id"] = customer_id
            with self._connect() as conn:
                conn.execute(
                    "UPDATE factory_jobs SET missing_fields = '[]', error = NULL, security_issues = '[]', state = ?, customer_id = ?, profile_json = ?, updated_at = ? WHERE id = ?",
                    (STATE_DRAFT, customer_id, json.dumps(safe_profile, ensure_ascii=False), _now(), job_id),
                )
                conn.execute("DELETE FROM factory_team WHERE job_id = ?", (job_id,))
                conn.execute("DELETE FROM factory_capability_plans WHERE job_id = ?", (job_id,))
                conn.execute("DELETE FROM factory_delivery_drafts WHERE job_id = ?", (job_id,))
                self._trace(conn, job_id, "rework.accepted", STATE_DRAFT, "checkpoint=draft")
                conn.commit()
            self._audit(actor=actor, action="factory.rework", target_id=job_id, detail="resume")
            return self.run(job_id, actor=actor)

    def resume(self, job_id: str, actor: str = "admin") -> dict[str, Any]:
        """blocked -> resume_approved -> last safe checkpoint -> re-run.

        Security issues are deterministic per request, so an unchanged re-run
        re-blocks honestly (no fake success); the operator must first change
        the request (rework / new submit) to clear the block.
        """
        with self._lock:
            job = self._get_job_locked(job_id)
            if job is None:
                raise FactoryNotFound("unknown factory job")
            if job["state"] != STATE_BLOCKED:
                raise FactoryConflict(f"resume only allowed from blocked (state={job['state']})")
            with self._connect() as conn:
                self._update_state(conn, job_id, STATE_RESUME_APPROVED, event="resume", detail="checkpoint=draft")
                self._update_state(conn, job_id, STATE_DRAFT, event="resume.checkpoint", detail="resuming from draft")
                conn.commit()
            self._audit(actor=actor, action="factory.resume", target_id=job_id, detail="checkpoint=draft")
            return self.run(job_id, actor=actor)

    # -- failure helpers ------------------------------------------------------

    def _transition(self, job_id: str, state: str, *, event: str, detail: str = "") -> None:
        with self._connect() as conn:
            self._update_state(conn, job_id, state, event=event, detail=detail)
            conn.commit()

    def _mark_rework(self, job_id: str, missing: list[str], *, event: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE factory_jobs SET state = ?, missing_fields = ?, error = NULL, updated_at = ? WHERE id = ?",
                (STATE_REWORK_REQUIRED, json.dumps(missing), _now(), job_id),
            )
            self._trace(conn, job_id, event, STATE_REWORK_REQUIRED, "missing=" + ",".join(missing))
            conn.commit()

    def _block(self, job_id: str, issues: list[str]) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE factory_jobs SET state = ?, security_issues = ?, error = NULL, updated_at = ? WHERE id = ?",
                (STATE_BLOCKED, json.dumps(issues), _now(), job_id),
            )
            self._trace(conn, job_id, "security.blocked", STATE_BLOCKED, "; ".join(issues))
            conn.commit()
        self._audit(actor="admin", action="factory.securityBlocked", target_id=job_id, detail="; ".join(issues))

    def _mark_error(self, job_id: str, message: str) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE factory_jobs SET state = ?, error = ?, updated_at = ? WHERE id = ?",
                (STATE_ERROR, message, _now(), job_id),
            )
            self._trace(conn, job_id, "run.error", STATE_ERROR, message)
            conn.commit()
        self._audit(actor="admin", action="factory.error", target_id=job_id, detail=message[:200])

    # -- projection -----------------------------------------------------------

    def _projection_locked(self, job_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            job = conn.execute("SELECT * FROM factory_jobs WHERE id = ?", (job_id,)).fetchone()
            if job is None:
                raise FactoryNotFound("unknown factory job")
            team = conn.execute(
                "SELECT role, identity FROM factory_team WHERE job_id = ? ORDER BY rowid", (job_id,)
            ).fetchall()
            plan = conn.execute(
                "SELECT package_id, capabilities FROM factory_capability_plans WHERE job_id = ?", (job_id,)
            ).fetchone()
            draft = conn.execute(
                "SELECT package_id, content FROM factory_delivery_drafts WHERE job_id = ?", (job_id,)
            ).fetchone()

        package_name = PACKAGE_CATALOG.get(job["package_id"], {}).get("name", job["package_id"])
        projection: dict[str, Any] = {
            "id": job["id"],
            "package_id": job["package_id"],
            "package_name": package_name,
            "customer_id": job["customer_id"],
            "tenant_id": job["tenant_id"],
            "state": job["state"],
            "request_key": job["request_key"],
            "created_at": job["created_at"],
            "updated_at": job["updated_at"],
        }
        if job["instance_id"]:
            projection["instance_id"] = job["instance_id"]
        if job["entitlement_id"]:
            projection["entitlement_id"] = job["entitlement_id"]
        missing = json.loads(job["missing_fields"] or "[]")
        if missing:
            projection["missing_fields"] = missing
        issues = json.loads(job["security_issues"] or "[]")
        if issues:
            projection["security_issues"] = issues
        if job["error"]:
            projection["error"] = job["error"]

        if team:
            projection["team"] = [dict(row) for row in team]
        if plan:
            projection["capability_plan"] = {
                "package_id": plan["package_id"],
                "capabilities": json.loads(plan["capabilities"] or "[]"),
            }
        if draft:
            projection["delivery_draft"] = json.loads(draft["content"])
        if job["instance_id"]:
            try:
                projection["instance"] = self._ops.instance_get(job["instance_id"])
            except OpsNotFound:
                projection["instance"] = {"id": job["instance_id"], "missing": True}
        if job["entitlement_id"]:
            for ent in self._ops.entitlement_list(job["instance_id"] or ""):
                if ent["id"] == job["entitlement_id"]:
                    projection["entitlement"] = ent
                    break
        return projection