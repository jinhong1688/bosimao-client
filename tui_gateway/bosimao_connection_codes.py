"""Phase A connection-code service (连接码服务).

Issues single-use, short-TTL codes bound to one employee and an optional
client. Redemption consumes the code immediately (anti-replay: a second
redemption with the same value is refused), then mints a scoped session token
plus a single-use WS ticket via ``hermes_cli.dashboard_auth.ws_tickets`` - the
same mechanism the dashboard uses for gated WS upgrades, so this service never
bypasses the existing auth boundary.

Security invariants:
- Codes live in memory only and are never written to disk.
- Error/log messages truncate the code to its first 8 characters, so the
  plaintext never leaks through logs or RPC errors.
- Session tokens are bound to one employee; ``authorize_employee_session``
  refuses to use employee A's token against employee B's identity.
- Expired codes are refused; revoked codes are removed and refused.
- ``redeem`` returns ``gateway_url`` = the employee worker's configured WS
  gateway address (``ws://127.0.0.1:<port>/api/ws``, from the employee record's
  allocated port). The address is the worker's CONFIGURED listener: it is
  live once the worker has finished booting (the real-process smoke test
  proves the returned URL plus the ws_ticket opens the worker gateway).
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import threading
import time
from dataclasses import dataclass
from typing import Any, Callable, Optional

from hermes_cli.dashboard_auth import ws_tickets as _ws_tickets_store
from hermes_cli.dashboard_auth.ws_tickets import mint_ticket

#: Default code lifetime (seconds). Short by design: a leaked code is
#: uninteresting once it expires.
DEFAULT_CODE_TTL_SECONDS = 120

#: Claims format version bound into every issued code (blueprint 4.2-2/4:
#: version changes are refused at redemption).
CLAIMS_VERSION = 1

#: Default scope granted on redemption.
DEFAULT_SCOPES: tuple[str, ...] = ("gateway",)

#: Environment variable carrying employee WS-ticket gates from the control
#: center to the employee worker process (matches bosimao_employees.py).
EMPLOYEE_WS_GATES_ENV = "BOSIMAO_EMPLOYEE_WS_GATES"

#: Per-employee gate file, relative to the worker's HERMES_HOME, that the
#: control center atomically rewrites at redemption time. The worker's WS
#: upgrade check (hermes_cli/web_server.py) lazily loads it so redeemed
#: ws_tickets authenticate the real /api/ws path.
EMPLOYEE_WS_GATES_RELATIVE_PATH = ("bosimao", "ws-gates.json")

#: Upper bound for a redeemable session's lifetime (24h).
SESSION_TOKEN_MAX_AGE_SECONDS = 24 * 60 * 60

#: Environment variable carrying the control-center admin token from the
#: trusted desktop main process into this backend process. When set, the
#: service uses it (instead of a random per-process token) so the main process
#: and the renderer's injected window.__BOSIMAO_ADMIN_TOKEN__ stay in sync.
ADMIN_TOKEN_ENV = "BOSIMAO_ADMIN_TOKEN"

#: How many leading characters of a code are kept in error messages.
_REDACT_PREFIX_LENGTH = 8


class CodeServiceError(Exception):
    """Base error for the connection-code service."""


class UnknownCode(CodeServiceError):
    """Code missing, already consumed, or revoked."""


class CodeExpired(CodeServiceError):
    """Code is past its expiry."""


class EmployeeUnavailable(CodeServiceError):
    """The bound employee does not exist or is not connectable."""


class EntitlementRequired(CodeServiceError):
    """The bound instance has no active entitlement (Phase C v2 runtime gate)."""


class InvalidCodeParameter(CodeServiceError):
    """Malformed issue parameters."""


class CustomerIdentityRequired(CodeServiceError):
    """Redeem was called without a customer session token.

    Contract (2026-08-02 tenant-model §5.2/§8): redeem must bind an already
    logged-in customer identity derived from the server-side login session;
    anonymous / client-reported identity is refused fail-closed.
    """


class CustomerIdentityInvalid(CodeServiceError):
    """The customer session token is unknown (forged or not registered)."""


class CustomerIdentityExpired(CodeServiceError):
    """The customer session token has expired."""


class CustomerIdentityMismatch(CodeServiceError):
    """The token identity does not match the code's bound customer/tenant."""


class ClaimsVersionMismatch(CodeServiceError):
    """The code was issued under a different claims format version."""


@dataclass
class CodeRecord:
    digest: str
    employee_id: str
    client_id: Optional[str]
    scopes: tuple[str, ...]
    expires_at: int
    instance_id: Optional[str] = None
    customer_id: Optional[str] = None
    tenant_id: Optional[str] = None
    purpose: Optional[str] = None
    claims_version: int = CLAIMS_VERSION


def _redact(code: str) -> str:
    """First 8 chars + ellipsis; never the full plaintext."""
    if not code:
        return "<empty>"
    return code[:_REDACT_PREFIX_LENGTH] + "..."


def _digest(code: str) -> str:
    """Irreversible digest of a code; the ONLY form the service stores."""
    return hashlib.sha256(code.encode("utf-8")).hexdigest()


def _now() -> int:
    return int(time.time())


class ConnectionCodeService:
    """In-memory issuer/redemption store for connection codes."""

    def __init__(
        self,
        employees: Any,
        default_ttl_seconds: int = DEFAULT_CODE_TTL_SECONDS,
        admin_token: str | None = None,
        entitlement_gate: Any = None,
        audit_fn: Callable[..., Any] | None = None,
        entitlement_version_fn: Callable[[str], Any] | None = None,
    ) -> None:
        self._lock = threading.Lock()
        self._codes: dict[str, CodeRecord] = {}
        #: session_token -> grant info (employee_id, scopes, expires_at)
        self._sessions: dict[str, dict[str, Any]] = {}
        #: customer_session_token -> 第1层登录会话 grant info
        #: (session_id, tenant_id, instance_id, customer_user_id, expires_at).
        #: Tokens are minted server-side on register_customer_session and are
        #: the ONLY redeem credential that binds customer identity; a caller
        #: cannot self-report an arbitrary client_id at redeem time.
        self._customer_sessions: dict[str, dict[str, Any]] = {}
        #: Process-local admin credential. Management JSON-RPC methods require
        #: a matching ``admin_token`` (whitelist gate). The trusted desktop
        #: main process injects BOSIMAO_ADMIN_TOKEN into this backend's env so
        #: the token it hands to the renderer stays in sync; a random token is
        #: only used when no env value is present (tests / standalone).
        if admin_token is not None and admin_token:
            self._admin_token = str(admin_token)
        else:
            env_token = os.environ.get(ADMIN_TOKEN_ENV, "").strip()
            self._admin_token = env_token or secrets.token_urlsafe(24)
        #: employee_id -> list of WS-gate payloads awaiting distribution to the
        #: employee worker process (P1-2 cross-process ticket handoff).
        self._employee_ws_gates: dict[str, list[dict[str, Any]]] = {}
        self._employees = employees
        self._default_ttl_seconds = default_ttl_seconds
        #: Phase C v2 runtime gate: callable(instance_id) -> bool for whether
        #: the instance has an active entitlement. None disables the gate.
        self._entitlement_gate = entitlement_gate
        #: Best-effort audit sink (blueprint 4.2-4: rejections are audited).
        #: Records claim digest prefix + outcome, never the plaintext code.
        self._audit_fn = audit_fn
        #: instance_id -> active entitlement version (blueprint 15 remote
        #: update): sessions bind the version at mint; a setPlan bump makes
        #: older sessions stale (fail-closed on verify).
        self._entitlement_version_fn = entitlement_version_fn

    def _audit(self, action: str, detail: str) -> None:
        """Best-effort audit; never raises and never logs the plaintext."""
        if self._audit_fn is None:
            return
        try:
            self._audit_fn(actor="admin", action=action, target_type="connection_claim", target_id=detail)
        except Exception:
            pass

    @staticmethod
    def claim_id(code: str) -> str:
        """Stable claim reference for audit/evidence: digest prefix only."""
        return _digest(code)[:12]

    # -- issuance -----------------------------------------------------------

    def issue(
        self,
        employee_id: str,
        client_id: str | None = None,
        ttl_seconds: int | None = None,
        scopes: list[str] | tuple[str, ...] | None = None,
        instance_id: str | None = None,
        customer_id: str | None = None,
        tenant_id: str | None = None,
        purpose: str | None = None,
    ) -> dict[str, Any]:
        employee = self._employees.get(employee_id)
        if employee is None:
            raise EmployeeUnavailable("unknown employee")
        if employee.state in ("stopped", "error"):
            raise EmployeeUnavailable("employee is not connectable")

        ttl = self._default_ttl_seconds if ttl_seconds is None else int(ttl_seconds)
        if ttl <= 0 or ttl > 3600:
            raise InvalidCodeParameter("ttl_seconds must be in (0, 3600]")

        resolved_scopes = tuple(scopes) if scopes else DEFAULT_SCOPES
        code = secrets.token_urlsafe(12)
        digest = _digest(code)
        record = CodeRecord(
            digest=digest,
            employee_id=employee_id,
            client_id=(client_id or "").strip() or None,
            scopes=resolved_scopes,
            expires_at=_now() + ttl,
            instance_id=(instance_id or "").strip() or None,
            customer_id=(customer_id or "").strip() or None,
            tenant_id=(tenant_id or "").strip() or None,
            purpose=(purpose or "").strip() or None,
            claims_version=CLAIMS_VERSION,
        )
        with self._lock:
            self._codes[digest] = record
            self._gc_expired_locked()
        self._audit("connection_claim.issue", self.claim_id(code))
        return {
            "code": code,
            "employee_id": employee_id,
            "expires_at": record.expires_at,
            "scopes": list(resolved_scopes),
            **({"instance_id": record.instance_id} if record.instance_id else {}),
            **({"customer_id": record.customer_id} if record.customer_id else {}),
            **({"tenant_id": record.tenant_id} if record.tenant_id else {}),
            **({"purpose": record.purpose} if record.purpose else {}),
        }

    # -- redemption ---------------------------------------------------------

    def redeem(self, code: str, customer_session_token: str | None = None) -> dict[str, Any]:
        with self._lock:
            # Customer identity hard binding (contract §5.2/§8): redeem must
            # carry a server-issued customer session token. Validated BEFORE
            # the code is consumed so a forged/expired identity never burns a
            # live code.
            if customer_session_token is None and os.environ.get("BOSIMAO_LOCAL_SELF_REDEEM") == "1":
                # LOCAL self-service mode (single-machine desktop): derive the
                # customer identity from the code's OWN binding instead of a
                # separately-issued session token. The code is still fully
                # validated below (unknown/expired/claims/employee), so this is
                # not a multi-tenant security relaxation; the derived identity
                # is exactly the code's own tenant/customer. Env default OFF.
                record_pre = self._codes.get(_digest(code or ""), None)
                if record_pre is None or not record_pre.tenant_id or not record_pre.client_id:
                    self._audit("connection_claim.reject", f"CustomerIdentityRequired:{self.claim_id(code)}")
                    raise CustomerIdentityRequired("redeem requires a customer session token (code not bound to local identity)")
                identity = {"tenant_id": record_pre.tenant_id, "customer_user_id": record_pre.client_id}
            else:
                try:
                    identity = self._verify_customer_session_locked(customer_session_token)
                except CodeServiceError as exc:
                    self._audit("connection_claim.reject", f"{type(exc).__name__}:{self.claim_id(code)}")
                    raise
            # Lookup WITHOUT consuming: every rejection path must leave the
            # code usable (blueprint 4.2-3 - only a SUCCESSFUL redemption
            # consumes it; a forged/expired identity must never burn a live
            # code). Consumption happens after ALL checks pass.
            record = self._codes.get(_digest(code or ""), None)
            if record is None:
                self._audit("connection_claim.reject", f"UnknownCode:{self.claim_id(code)}")
                raise UnknownCode(f"unknown code: {_redact(code or '')}")
            if record.expires_at < _now():
                self._audit("connection_claim.reject", f"CodeExpired:{self.claim_id(code)}")
                raise CodeExpired(f"expired code: {_redact(code or '')}")
            if record.claims_version != CLAIMS_VERSION:
                self._audit("connection_claim.reject", f"ClaimsVersionMismatch:{self.claim_id(code)}")
                raise ClaimsVersionMismatch("claims format version mismatch")
            # The token identity must match the code's bound tenant/customer
            # (cross-tenant / cross-customer redemption is refused).
            if record.tenant_id is not None and identity["tenant_id"] != record.tenant_id:
                self._audit("connection_claim.reject", f"CustomerIdentityMismatch:{self.claim_id(code)}")
                raise CustomerIdentityMismatch("customer identity does not match the code tenant")
            if record.client_id is not None and identity["customer_user_id"] != record.client_id:
                self._audit("connection_claim.reject", f"CustomerIdentityMismatch:{self.claim_id(code)}")
                raise CustomerIdentityMismatch("customer identity does not match the code customer")
            tenant_id = record.tenant_id if record.tenant_id is not None else identity["tenant_id"]
            customer_user_id = record.client_id if record.client_id is not None else identity["customer_user_id"]

        employee = self._employees.get(record.employee_id)
        if employee is None or employee.state in ("stopped", "error"):
            self._audit("connection_claim.reject", f"EmployeeUnavailable:{self.claim_id(code)}")
            raise EmployeeUnavailable("employee is not connectable")

        # Phase C v2 runtime entitlement gate: an instance-bound code may only
        # be redeemed while the instance has an ACTIVE entitlement.
        if record.instance_id and self._entitlement_gate is not None:
            if not self._entitlement_gate(record.instance_id):
                self._audit("connection_claim.reject", f"EntitlementRequired:{self.claim_id(code)}")
                raise EntitlementRequired("no active entitlement for instance")

        # All checks passed: consume now (maxUses=1). A concurrent redemption
        # that already consumed this code races to None here and is refused.
        # Expiry is re-checked inside the consume lock to close the TOCTOU
        # window between the external checks and consumption.
        with self._lock:
            consumed = self._codes.pop(_digest(code or ""), None)
            if consumed is None:
                self._audit("connection_claim.reject", f"UnknownCode:{self.claim_id(code)}")
                raise UnknownCode(f"unknown code: {_redact(code or '')}")
            if consumed.expires_at < _now():
                self._audit("connection_claim.reject", f"CodeExpired:{self.claim_id(code)}")
                raise CodeExpired(f"expired code: {_redact(code or '')}")

        session_token = secrets.token_urlsafe(32)
        ws_ticket = mint_ticket(
            user_id=f"bosimao:employee:{record.employee_id}",
            provider="bosimao-connection-code",
        )
        grant_expires_at = min(record.expires_at, _now() + SESSION_TOKEN_MAX_AGE_SECONDS)
        gate = build_employee_ws_gate(
            employee_id=record.employee_id,
            ws_ticket=ws_ticket,
            expires_at=grant_expires_at,
            client_id=record.client_id,
            tenant_id=tenant_id,
            customer_user_id=customer_user_id,
        )
        with self._lock:
            # Blueprint 15: bind the current active entitlement version inside
            # the session-mint lock so a setPlan committed between the earlier
            # gate check and here makes this session born-stale (fail-closed)
            # instead of silently minting with a stale version (SUG-3).
            entitlement_version = None
            if record.instance_id and self._entitlement_version_fn is not None:
                try:
                    entitlement_version = self._entitlement_version_fn(record.instance_id)
                except Exception:
                    entitlement_version = None
            self._sessions[session_token] = {
                "employee_id": record.employee_id,
                "scopes": record.scopes,
                "expires_at": grant_expires_at,
                "client_id": record.client_id,
                "tenant_id": tenant_id,
                "customer_user_id": customer_user_id,
                "instance_id": record.instance_id,
                "entitlement_version": entitlement_version,
            }
            self._employee_ws_gates.setdefault(record.employee_id, []).append(gate)
            self._gc_sessions_locked()

        port = getattr(employee, "port", None)
        gateway_url = None
        if isinstance(port, int) and port > 0:
            gateway_url = f"ws://127.0.0.1:{port}/api/ws"

        self._audit("connection_claim.redeem", self.claim_id(code))
        return {
            "session_token": session_token,
            "ws_ticket": ws_ticket,
            "employee_id": record.employee_id,
            "profile": employee.profile,
            "scopes": list(record.scopes),
            "expires_at": grant_expires_at,
            # B6c: employee worker gateway address (configured port; live once
            # the worker has booted). The client connects with gateway_url +
            # ws_ticket over the scoped session.
            "gateway_url": gateway_url,
            "tenant_id": tenant_id,
            "customer_user_id": customer_user_id,
            **({"instance_id": record.instance_id} if record.instance_id else {}),
            **({"customer_id": record.customer_id} if record.customer_id else {}),
            **({"purpose": record.purpose} if record.purpose else {}),
        }

    # -- revocation / verification -------------------------------------------

    def revoke(self, code: str) -> bool:
        with self._lock:
            removed = self._codes.pop(_digest(code or ""), None) is not None
        if removed:
            self._audit("connection_claim.revoke", self.claim_id(code))
        return removed

    def verify_session_token(self, token: str) -> dict[str, Any] | None:
        """Return the grant info for a live session token, or None.

        A session minted under an older entitlement version is stale after a
        setPlan bump (blueprint 15): the grant is dropped and None returned
        (fail-closed), forcing the client to re-redeem for the new scopes.
        """
        with self._lock:
            info = self._sessions.get(token or "")
            if info is None:
                return None
            if info["expires_at"] < _now():
                self._sessions.pop(token, None)
                return None
            bound_version = info.get("entitlement_version")
            instance_id = info.get("instance_id")
            if bound_version is not None and self._entitlement_version_fn is not None and instance_id:
                try:
                    current_version = self._entitlement_version_fn(instance_id)
                except Exception:
                    current_version = None
                # fail-closed: an instance-bound session is stale whenever the
                # active entitlement no longer matches - including when ALL
                # entitlements were revoked (current_version is None), matching
                # the runtime redeem gate (MUST-1).
                # fail-closed: an instance-bound session is stale whenever the
                # active entitlement no longer matches - including when ALL
                # entitlements were revoked. The grant is NOT popped here so
                # session_update_status can still report update_required to the
                # client (independent QA MUST-2); expired grants are reaped by
                # gc_sessions_locked.
                if current_version is None or current_version != bound_version:
                    return None
            return dict(info)

    def session_update_status(self, token: str) -> dict[str, Any]:
        """Remote-update status for a live session (blueprint 15): whether a
        setPlan has bumped the entitlement version since this session minted."""
        with self._lock:
            info = self._sessions.get(token or "")
            if info is None:
                return {"valid": False, "reason": "unknown_session"}
            if info["expires_at"] < _now():
                return {"valid": False, "reason": "expired"}
            bound_version = info.get("entitlement_version")
            instance_id = info.get("instance_id")
            current_version = None
            if instance_id and self._entitlement_version_fn is not None:
                try:
                    current_version = self._entitlement_version_fn(instance_id)
                except Exception:
                    current_version = None
            update_required = (
                bound_version is not None
                and current_version is not None
                and current_version != bound_version
            )
            if bound_version is not None and current_version is None:
                # entitlement was removed entirely: the client must act
                # (reconnect will be refused by the runtime gate)
                update_required = True
            return {
                "valid": True,
                "update_required": update_required,
                "session_entitlement_version": bound_version,
                "current_entitlement_version": current_version,
                "instance_id": instance_id,
            }

    def authorize_employee_session(self, token: str, employee_id: str) -> bool:
        """Cross-employee isolation gate: a token only works for its employee."""
        info = self.verify_session_token(token)
        return bool(info is not None and info["employee_id"] == employee_id)

    # -- customer session identity (第1层登录会话) -----------------------------

    def register_customer_session(
        self,
        *,
        session_id: str,
        tenant_id: str,
        instance_id: str,
        customer_user_id: str,
        ttl_seconds: int | None = None,
    ) -> dict[str, Any]:
        """Register the server-issued customer session (ConnectResponse) and
        mint the server-side token the redeem flow requires.

        The identity fields come from the customer session the desktop read
        from the shared sessionStorage after a real CloudBase login; the token
        is minted server-side (random, queryable) so a caller cannot
        self-report an arbitrary ``client_id`` at redeem time. Re-registering
        the same ``session_id`` rotates the token (the old one stops working).
        """
        if not (session_id or "").strip() or not (tenant_id or "").strip() \
                or not (instance_id or "").strip() or not (customer_user_id or "").strip():
            raise InvalidCodeParameter("customer session identity fields are required")
        ttl = SESSION_TOKEN_MAX_AGE_SECONDS if ttl_seconds is None else int(ttl_seconds)
        if ttl <= 0 or ttl > SESSION_TOKEN_MAX_AGE_SECONDS:
            raise InvalidCodeParameter("customer session ttl must be in (0, 86400]")
        token = secrets.token_urlsafe(32)
        grant = {
            "session_id": session_id.strip(),
            "tenant_id": tenant_id.strip(),
            "instance_id": instance_id.strip(),
            "customer_user_id": customer_user_id.strip(),
            "expires_at": _now() + ttl,
        }
        with self._lock:
            for existing, info in list(self._customer_sessions.items()):
                if info["session_id"] == grant["session_id"]:
                    self._customer_sessions.pop(existing, None)
            self._customer_sessions[token] = grant
            self._gc_customer_sessions_locked()
        return {
            "customer_session_token": token,
            "session_id": grant["session_id"],
            "tenant_id": grant["tenant_id"],
            "instance_id": grant["instance_id"],
            "customer_user_id": grant["customer_user_id"],
            "expires_at": grant["expires_at"],
        }

    def verify_customer_session_token(self, token: str) -> dict[str, Any] | None:
        """Return the customer-session grant for a live token, or None."""
        with self._lock:
            token = (token or "").strip()
            info = self._customer_sessions.get(token)
            if info is None:
                return None
            if info["expires_at"] < _now():
                self._customer_sessions.pop(token, None)
                return None
            return dict(info)

    def _verify_customer_session_locked(self, token: str | None) -> dict[str, Any]:
        """Validate a customer session token under the store lock; raises on
        missing / unknown / expired so redeem fails closed without burning the
        code."""
        token = (token or "").strip()
        if not token:
            raise CustomerIdentityRequired("redeem requires a customer session token")
        info = self._customer_sessions.get(token)
        if info is None:
            raise CustomerIdentityInvalid("unknown customer session token")
        if info["expires_at"] < _now():
            self._customer_sessions.pop(token, None)
            raise CustomerIdentityExpired("customer session token expired")
        return dict(info)

    # -- internals -----------------------------------------------------------

    # -- admin identity ------------------------------------------------

    def admin_token(self) -> str:
        """The process-local admin credential for management methods."""
        return self._admin_token

    def verify_admin_token(self, token: str) -> bool:
        """Constant-time check of a supplied admin token."""
        if not token:
            return False
        return secrets.compare_digest(token.encode(), self._admin_token.encode())

    # -- employee WS-gate distribution (P1-2) ---------------------------

    def employee_ws_gates(self, employee_id: str) -> list[dict[str, Any]]:
        """Gates awaiting distribution to the employee worker process."""
        with self._lock:
            return [dict(gate) for gate in self._employee_ws_gates.get(employee_id, [])]

    def drain_employee_ws_gates(self, employee_id: str) -> str | None:
        """Serialize + clear the pending gates for one employee.

        The returned payload is meant to travel to the employee worker process
        over a controlled channel (``EMPLOYEE_WS_GATES_ENV`` at spawn, or a
        worker-side startup bootstrap) and be loaded by
        :func:`load_employee_ws_gates`.
        """
        with self._lock:
            gates = self._employee_ws_gates.pop(employee_id, [])
        if not gates:
            return None
        return serialize_employee_ws_gates(gates)

    def _gc_expired_locked(self) -> None:
        now = _now()
        for code in [c for c, record in self._codes.items() if record.expires_at < now]:
            self._codes.pop(code, None)

    def _gc_sessions_locked(self) -> None:
        now = _now()
        for token in [t for t, info in self._sessions.items() if info["expires_at"] < now]:
            self._sessions.pop(token, None)

    def _gc_customer_sessions_locked(self) -> None:
        now = _now()
        for token in [t for t, info in self._customer_sessions.items() if info["expires_at"] < now]:
            self._customer_sessions.pop(token, None)



# ---------------------------------------------------------------------------
# Employee WS-gate distribution (P1-2): the redemption ticket lives in the
# control-center process, but the employee worker is a separate process whose
# WS-upgrade check reads its OWN ws_tickets store. These helpers build the
# code->gate mapping, serialize it for a controlled channel (e.g. the
# BOSIMAO_EMPLOYEE_WS_GATES environment variable), and load it into a worker
# ticket store. The focused test simulates the two processes with two in-memory
# stores (control-center store + worker store) and proves the ticket passes the
# real ``consume_ticket`` path.
# ---------------------------------------------------------------------------


def build_employee_ws_gate(
    employee_id: str,
    ws_ticket: str,
    expires_at: int,
    client_id: str | None = None,
    tenant_id: str | None = None,
    customer_user_id: str | None = None,
) -> dict[str, Any]:
    """Construct one worker-loadable WS-gate entry for a redeemed ticket."""
    return {
        "ticket": ws_ticket,
        "expires_at": int(expires_at),
        "info": {
            "user_id": f"bosimao:employee:{employee_id}",
            "provider": "bosimao-connection-code",
            "employee_id": employee_id,
            "client_id": client_id,
            "tenant_id": tenant_id,
            "customer_user_id": customer_user_id,
            "minted_at": _now(),
        },
    }


def serialize_employee_ws_gates(gates: list[dict[str, Any]]) -> str:
    """JSON payload for the controlled worker channel."""
    return json.dumps(gates, separators=(",", ":"))


def load_employee_ws_gates(payload: str, ticket_store: dict[str, Any] | None = None) -> int:
    """Load gates into a WS ticket store (default: this process's store).

    ``ticket_store`` lets tests simulate the *employee worker process* store
    (a separate in-memory table); in production it defaults to
    ``hermes_cli.dashboard_auth.ws_tickets._tickets``, i.e. the exact table
    the worker's ``consume_ticket`` WS-upgrade path checks. Expired or
    malformed gates are skipped; returns the number of loaded gates.
    """
    store = _ws_tickets_store._tickets if ticket_store is None else ticket_store
    if not payload:
        return 0
    try:
        gates = json.loads(payload)
    except (ValueError, TypeError):
        return 0
    if not isinstance(gates, list):
        return 0

    loaded = 0
    now = _now()
    for gate in gates:
        if not isinstance(gate, dict):
            continue
        ticket = gate.get("ticket")
        info = gate.get("info")
        expires_at = gate.get("expires_at")
        if not isinstance(ticket, str) or not ticket or not isinstance(info, dict):
            continue
        try:
            expires = int(expires_at or 0)
        except (TypeError, ValueError):
            continue
        if expires <= now:
            continue
        # Keep the worker-side ticket lifetime aligned with the native
        # single-use WS ticket TTL (30s) instead of the longer code lifetime,
        # so a leaked gate value is no more interesting than a leaked ticket.
        worker_expires = min(expires, now + _ws_tickets_store.TTL_SECONDS)
        store[ticket] = (worker_expires, info)
        loaded += 1
    return loaded