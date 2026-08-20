"""Tenant-bound workspace binding domain primitives.

This module deliberately has no UI or employee-start side effects.  It provides
an auditable, server-authoritative boundary for project/store/media bindings.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from pathlib import PurePosixPath, Path
import posixpath
import json
from typing import Iterable
import secrets
import threading


class BindingError(ValueError):
    """Invalid binding input or an unauthorized state transition."""


class BindingStatus(str, Enum):
    NOT_CONNECTED = "not_connected"
    CONNECTING = "connecting"
    CONNECTED = "connected"
    AUTH_EXPIRED = "auth_expired"
    RECONNECTING = "reconnecting"
    FAILED = "failed"
    REVOKED = "revoked"


class BindingKind(str, Enum):
    PROJECT = "project"
    STORE = "store"
    MEDIA_LIBRARY = "media-library"


class BindingAccess(str, Enum):
    READ = "read"
    DRAFT = "draft"
    CONTROLLED_WRITE = "controlled-write"


@dataclass(frozen=True)
class ActorContext:
    actor_id: str
    tenant_id: str
    instance_id: str
    employee_id: str
    role_id: str
    policy_version: str


@dataclass(frozen=True)
class BindingScope:
    allow_roots: tuple[str, ...] = ()
    forbid_roots: tuple[str, ...] = ()
    resource_ids: tuple[str, ...] = ()


@dataclass
class WorkspaceBinding:
    binding_id: str
    tenant_id: str
    instance_id: str
    employee_ids: tuple[str, ...]
    kind: BindingKind
    display_name: str
    access: BindingAccess
    scope: BindingScope
    created_by: str
    authority_role_id: str
    policy_version: str
    status: BindingStatus = BindingStatus.NOT_CONNECTED
    connector: str | None = None
    credential_ref: str | None = None
    failure_reason: str | None = None
    retryable: bool | None = None
    revocation_reason: str | None = None
    updated_at: str = field(default_factory=lambda: _now())
    last_verified_at: str | None = None

    def assert_owned_by(self, actor: ActorContext, employee_id: str | None = None) -> None:
        if actor.tenant_id != self.tenant_id or actor.instance_id != self.instance_id:
            raise BindingError("binding ownership mismatch")
        if actor.employee_id not in self.employee_ids:
            raise BindingError("employee is not bound")
        if employee_id is not None and employee_id != actor.employee_id:
            raise BindingError("employee scope mismatch")
        if actor.role_id != self.authority_role_id or actor.policy_version != self.policy_version:
            raise BindingError("authority mismatch")

    def transition(self, target: BindingStatus, *, reason: str | None = None, retryable: bool | None = None) -> None:
        allowed = {
            BindingStatus.NOT_CONNECTED: {BindingStatus.CONNECTING, BindingStatus.REVOKED},
            BindingStatus.CONNECTING: {BindingStatus.CONNECTED, BindingStatus.FAILED, BindingStatus.AUTH_EXPIRED, BindingStatus.REVOKED},
            BindingStatus.CONNECTED: {BindingStatus.AUTH_EXPIRED, BindingStatus.REVOKED},
            BindingStatus.AUTH_EXPIRED: {BindingStatus.RECONNECTING, BindingStatus.REVOKED},
            BindingStatus.RECONNECTING: {BindingStatus.CONNECTED, BindingStatus.FAILED, BindingStatus.REVOKED},
            BindingStatus.FAILED: {BindingStatus.CONNECTING, BindingStatus.RECONNECTING, BindingStatus.REVOKED},
            BindingStatus.REVOKED: set(),
        }
        if target not in allowed[self.status]:
            raise BindingError(f"illegal binding transition: {self.status.value}->{target.value}")
        self.status = target
        self.failure_reason = reason if target == BindingStatus.FAILED else None
        self.retryable = retryable if target == BindingStatus.FAILED else None
        self.revocation_reason = reason if target == BindingStatus.REVOKED else self.revocation_reason
        self.updated_at = _now()
        if target == BindingStatus.CONNECTED:
            self.last_verified_at = self.updated_at


class WorkspaceBindingStore:
    """In-memory domain store; persistence/transport are separate adapters."""

    def __init__(self, state_path: str | None = None) -> None:
        self._bindings: dict[str, WorkspaceBinding] = {}
        self._state_path = Path(state_path) if state_path else None
        self._lock = threading.RLock()
        self._load()

    def create(self, actor: ActorContext, *, kind: BindingKind, display_name: str,
               access: BindingAccess, scope: BindingScope, connector: str | None = None,
               credential_ref: str | None = None) -> WorkspaceBinding:
        _require_text(display_name, "display_name")
        if connector is not None:
            _require_text(connector, "connector")
            connector = connector.strip()
        if credential_ref is not None:
            _validate_credential_ref(credential_ref)
            credential_ref = credential_ref.strip()
        binding = WorkspaceBinding(
            binding_id="bind_" + secrets.token_hex(12),
            tenant_id=actor.tenant_id,
            instance_id=actor.instance_id,
            employee_ids=(actor.employee_id,),
            kind=kind,
            display_name=display_name.strip(),
            access=access,
            scope=scope,
            created_by=actor.actor_id,
            authority_role_id=actor.role_id,
            policy_version=actor.policy_version,
            connector=connector,
            credential_ref=credential_ref,
        )
        with self._lock:
            self._bindings[binding.binding_id] = binding
            self._save()
        return binding

    def get(self, actor: ActorContext, binding_id: str, *, employee_id: str | None = None) -> WorkspaceBinding:
        binding = self._bindings.get(binding_id)
        if binding is None:
            raise BindingError("binding not found")
        if binding.status == BindingStatus.REVOKED:
            raise BindingError("binding revoked")
        binding.assert_owned_by(actor, employee_id)
        return binding

    def list(self, actor: ActorContext) -> list[WorkspaceBinding]:
        return [b for b in self._bindings.values() if _belongs(b, actor)]

    def revoke(self, actor: ActorContext, binding_id: str, reason: str) -> WorkspaceBinding:
        binding = self.get(actor, binding_id)
        _require_text(reason, "reason")
        binding.transition(BindingStatus.REVOKED, reason=reason.strip())
        self._save()
        return binding

    def transition(self, actor: ActorContext, binding_id: str, target: BindingStatus, *,
                   reason: str | None = None, retryable: bool | None = None) -> WorkspaceBinding:
        binding = self.get(actor, binding_id)
        binding.transition(target, reason=reason, retryable=retryable)
        self._save()
        return binding

    def start_connection(self, actor: ActorContext, binding_id: str) -> WorkspaceBinding:
        """Persist the server-owned start of a real connector attempt."""
        with self._lock:
            binding = self.get(actor, binding_id)
            binding.transition(BindingStatus.CONNECTING)
            self._save()
            return binding

    def record_connection_result(self, actor: ActorContext, binding_id: str, outcome: BindingStatus,
                                 *, reason: str | None = None,
                                 retryable: bool | None = None) -> WorkspaceBinding:
        """Atomically write a server-side adapter result to this binding."""
        if outcome not in {BindingStatus.CONNECTED, BindingStatus.FAILED,
                           BindingStatus.AUTH_EXPIRED, BindingStatus.REVOKED}:
            raise BindingError("invalid connector outcome")
        with self._lock:
            binding = self.get(actor, binding_id)
            if binding.status != BindingStatus.CONNECTING:
                raise BindingError("binding has no active connection attempt")
            binding.transition(outcome, reason=reason, retryable=retryable)
            self._save()
            return binding

    def record_connection_exception(self, actor: ActorContext, binding_id: str) -> WorkspaceBinding:
        """Atomically close an adapter-exception attempt as retryable failure.

        Exception details are deliberately not accepted here: the durable and
        public binding record keeps a stable, redacted business reason while
        the same authoritative binding moves out of ``connecting``.
        """
        return self.record_connection_result(
            actor,
            binding_id,
            BindingStatus.FAILED,
            reason="connector adapter unavailable",
            retryable=True,
        )

    def authorize_resource(self, actor: ActorContext, binding_id: str, resource_id: str,
                           operation: str = "read") -> bool:
        """Authorize a resource action for the given operation.

        ``operation`` defaults to ``read`` for backward compatibility.
        The binding's access level gates the operation: read bindings only
        allow ``read``; draft bindings allow ``read``/``draft`` but never a
        formal ``controlled-write``; controlled-write bindings allow all
        three.  Unknown operations fail closed.
        """
        binding = self.get(actor, binding_id)
        if binding.status != BindingStatus.CONNECTED:
            return False
        if not _operation_allowed(binding, operation):
            return False
        if resource_id in binding.scope.resource_ids:
            return True
        return self.authorize_path(actor, binding_id, resource_id, operation)

    def authorize_path(self, actor: ActorContext, binding_id: str, path: str,
                       operation: str = "read") -> bool:
        """Authorize a path action for the given operation.

        Ownership (attribution), CONNECTED status and root-scope validation
        keep their existing priority.  ``operation`` defaults to ``read`` for
        backward compatibility; the binding's access level gates it exactly as
        in :meth:`authorize_resource`, with unknown operations failing closed.
        Path roots are enforced here rather than merely stored.  The
        comparison is lexical and server-side; a filesystem adapter may add
        realpath/symlink checks before calling this method.
        """
        binding = self.get(actor, binding_id)
        if binding.status != BindingStatus.CONNECTED:
            return False
        if not _operation_allowed(binding, operation):
            return False
        candidate = _canonical_path(path)
        forbidden = tuple(_canonical_path(root) for root in binding.scope.forbid_roots)
        allowed = tuple(_canonical_path(root) for root in binding.scope.allow_roots)
        if any(_path_under(candidate, root) for root in forbidden):
            return False
        return bool(allowed) and any(_path_under(candidate, root) for root in allowed)

    def _save(self) -> None:
        if self._state_path is None:
            return
        self._state_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"version": 1, "bindings": [_binding_to_dict(b) for b in self._bindings.values()]}
        tmp = self._state_path.with_name(f".{self._state_path.name}.{secrets.token_hex(8)}.tmp")
        try:
            tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            tmp.replace(self._state_path)
        finally:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass

    def _load(self) -> None:
        if self._state_path is None or not self._state_path.is_file():
            return
        try:
            payload = json.loads(self._state_path.read_text(encoding="utf-8"))
            rows = payload.get("bindings", []) if isinstance(payload, dict) else []
            for row in rows:
                binding = _binding_from_dict(row)
                self._bindings[binding.binding_id] = binding
        except (OSError, ValueError, TypeError, KeyError):
            self._bindings = {}


def _belongs(binding: WorkspaceBinding, actor: ActorContext) -> bool:
    try:
        binding.assert_owned_by(actor)
    except BindingError:
        return False
    return True


# BindingAccess -> operations it may perform.  A ``draft`` operation is never
# equivalent to a formal ``controlled-write``; anything outside these sets
# (unknown operation or unknown access) fails closed.
_ALLOWED_OPERATIONS_BY_ACCESS: dict[BindingAccess, frozenset[str]] = {
    BindingAccess.READ: frozenset({"read"}),
    BindingAccess.DRAFT: frozenset({"read", "draft"}),
    BindingAccess.CONTROLLED_WRITE: frozenset({"read", "draft", "controlled-write"}),
}


def _operation_allowed(binding: WorkspaceBinding, operation: str) -> bool:
    """True only when the binding's access level covers the requested operation.

    Unknown operations and unknown access levels deny (fail closed).
    Non-string/unhashable operation values also deny instead of raising.
    """
    allowed = _ALLOWED_OPERATIONS_BY_ACCESS.get(binding.access)
    if allowed is None:
        return False
    try:
        return operation in allowed
    except TypeError:
        return False


def _require_text(value: str, field_name: str) -> None:
    if not isinstance(value, str) or not value.strip():
        raise BindingError(f"{field_name} required")


def _validate_credential_ref(value: str) -> None:
    """Accept an opaque reference, never a credential-shaped payload."""
    _require_text(value, "credential_ref")
    candidate = value.strip()
    if any(ch in candidate for ch in "\r\n\x00") or len(candidate) > 256:
        raise BindingError("credential_ref invalid")
    if any(ch.isspace() for ch in candidate) or any(ch in candidate for ch in '{}[]=\"'):
        raise BindingError("credential_ref must be an opaque reference")


def _canonical_path(value: str) -> str:
    _require_text(value, "path")
    value = value.replace("\\", "/")
    normalized = posixpath.normpath(value)
    if normalized.startswith("//"):
        normalized = "/" + normalized.lstrip("/")
    if normalized == "." or "\x00" in normalized:
        raise BindingError("path invalid")
    return normalized.casefold()


def _path_under(candidate: str, root: str) -> bool:
    return candidate == root or candidate.startswith(root.rstrip("/") + "/")


def _binding_to_dict(binding: WorkspaceBinding) -> dict:
    return {
        "binding_id": binding.binding_id,
        "tenant_id": binding.tenant_id,
        "instance_id": binding.instance_id,
        "employee_ids": list(binding.employee_ids),
        "kind": binding.kind.value,
        "display_name": binding.display_name,
        "access": binding.access.value,
        "scope": {
            "allow_roots": list(binding.scope.allow_roots),
            "forbid_roots": list(binding.scope.forbid_roots),
            "resource_ids": list(binding.scope.resource_ids),
        },
        "created_by": binding.created_by,
        "authority_role_id": binding.authority_role_id,
        "policy_version": binding.policy_version,
        "status": binding.status.value,
        "connector": binding.connector,
        "credential_ref": binding.credential_ref,
        "failure_reason": binding.failure_reason,
        "retryable": binding.retryable,
        "revocation_reason": binding.revocation_reason,
        "updated_at": binding.updated_at,
        "last_verified_at": binding.last_verified_at,
    }


def _binding_from_dict(row: dict) -> WorkspaceBinding:
    scope = row.get("scope") if isinstance(row.get("scope"), dict) else {}
    return WorkspaceBinding(
        binding_id=str(row["binding_id"]), tenant_id=str(row["tenant_id"]),
        instance_id=str(row["instance_id"]), employee_ids=tuple(row["employee_ids"]),
        kind=BindingKind(row["kind"]), display_name=str(row["display_name"]),
        access=BindingAccess(row["access"]),
        scope=BindingScope(tuple(scope.get("allow_roots", [])), tuple(scope.get("forbid_roots", [])), tuple(scope.get("resource_ids", []))),
        created_by=str(row["created_by"]), authority_role_id=str(row["authority_role_id"]),
        policy_version=str(row["policy_version"]), status=BindingStatus(row["status"]),
        connector=row.get("connector"), credential_ref=row.get("credential_ref"),
        failure_reason=row.get("failure_reason"), retryable=row.get("retryable"),
        revocation_reason=row.get("revocation_reason"), updated_at=str(row["updated_at"]),
        last_verified_at=row.get("last_verified_at"),
    )


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()
