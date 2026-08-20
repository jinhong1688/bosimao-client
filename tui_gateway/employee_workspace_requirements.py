"""Server-authoritative role -> workspace requirement table.

For each employee role (keyed by its real bundle id) this module declares
the workspace binding shape the control plane requires before the role can
be considered workspace-ready: which BindingKind it must connect, the
minimum BindingAccess, and the scope non-emptiness rule (at least one
allow_root or resource_id).

Role ids are NOT guessed; they are the bundle ids read from the repository
registries at build time:

    tui_gateway/employee_bundle/<role>/bundle.json       ->  "bundleId"
    tui_gateway/employee_capability_gate.py              ->  TRUSTED_BUNDLE_MANIFESTS keys

    fullstack-dev (开发)            -> PROJECT
    ecommerce-operations (电商运营) -> STORE
    video-production (视频制作)     -> MEDIA_LIBRARY

This module is deliberately a pure authority table: it has no UI and does
not register or modify any RPC.  The startup path
(`bosimao.employee.start`) continues to consume the binding store directly;
this table is the declarative contract a future consumer must enforce.
Unknown roles fail closed with a stable reason_code so callers can turn the
result into a stable, customer-safe error without leaking internals.
"""
from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Iterable, Mapping

from tui_gateway.workspace_bindings import (
    BindingAccess,
    BindingKind,
    BindingStatus,
    WorkspaceBinding,
)


class RoleRequirementReason(str, Enum):
    """Stable, machine-readable outcome codes (public projection contract)."""

    OK = "ok"
    UNKNOWN_ROLE = "unknown_role"
    REQUIRED_KIND_MISSING = "required_kind_missing"
    BINDING_NOT_CONNECTED = "binding_not_connected"
    ACCESS_BELOW_MINIMUM = "access_below_minimum"
    SCOPE_EMPTY = "scope_empty"


@dataclass(frozen=True)
class RoleWorkspaceRequirement:
    role_id: str
    required_kinds: tuple[BindingKind, ...]
    min_access: BindingAccess = BindingAccess.READ
    scope_required: bool = True


@dataclass(frozen=True)
class RoleWorkspaceVerdict:
    passed: bool
    reason_code: str
    role_id: str
    detail: str = ""


# Minimum access rank.  READ is the lowest level the domain exposes today;
# the table's `min_access` is compared against this ordering so a future
# DRAFT/CONTROLLED_WRITE binding can never satisfy a READ-only requirement
# by accident (and vice versa the check is explicit and auditable).
_ACCESS_LEVELS = {
    BindingAccess.READ: 0,
    BindingAccess.DRAFT: 1,
    BindingAccess.CONTROLLED_WRITE: 2,
}


ROLE_WORKSPACE_REQUIREMENTS: Mapping[str, RoleWorkspaceRequirement] = {
    "fullstack-dev": RoleWorkspaceRequirement(
        role_id="fullstack-dev",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
    "ecommerce-operations": RoleWorkspaceRequirement(
        role_id="ecommerce-operations",
        required_kinds=(BindingKind.STORE,),
        min_access=BindingAccess.READ,
    ),
    "video-production": RoleWorkspaceRequirement(
        role_id="video-production",
        required_kinds=(BindingKind.MEDIA_LIBRARY,),
        min_access=BindingAccess.READ,
    ),
    # 内部开发/管理岗位（bundle 目录与角色档案一一对应）统一要求开发项目
    # 工作区：QA 验收、架构设计、前端/后端实现、编排与文档都作用于项目。
    "qa": RoleWorkspaceRequirement(
        role_id="qa",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
    "architect": RoleWorkspaceRequirement(
        role_id="architect",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
    "backend": RoleWorkspaceRequirement(
        role_id="backend",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
    "frontend": RoleWorkspaceRequirement(
        role_id="frontend",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
    "designer": RoleWorkspaceRequirement(
        role_id="designer",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
    "director": RoleWorkspaceRequirement(
        role_id="director",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
    "pm": RoleWorkspaceRequirement(
        role_id="pm",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
    "devops": RoleWorkspaceRequirement(
        role_id="devops",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
    "frameworker": RoleWorkspaceRequirement(
        role_id="frameworker",
        required_kinds=(BindingKind.PROJECT,),
        min_access=BindingAccess.READ,
    ),
}


def role_workspace_requirement(role_id: str) -> RoleWorkspaceRequirement | None:
    """Return the requirement for a role, or None when the role is unknown."""
    return ROLE_WORKSPACE_REQUIREMENTS.get(role_id)


def validate_role_workspace(
    role_id: str,
    bindings: Iterable[WorkspaceBinding],
    *,
    requirements: Mapping[str, RoleWorkspaceRequirement] = ROLE_WORKSPACE_REQUIREMENTS,
) -> RoleWorkspaceVerdict:
    """Validate bindings against the role's server-authoritative requirement.

    Fail-closed: an unknown role is a hard failure with the stable
    ``unknown_role`` code; a missing required kind, a not-connected
    binding, an access below the minimum, or an empty scope each return
    their own stable code.  Only a binding that satisfies every dimension
    (correct kind + CONNECTED + access >= min_access + non-empty scope)
    passes.

    ``requirements`` is an injectable mapping for tests; production always
    uses the module-level authority table.
    """
    requirement = requirements.get(role_id)
    if requirement is None:
        return RoleWorkspaceVerdict(
            passed=False,
            reason_code=RoleRequirementReason.UNKNOWN_ROLE.value,
            role_id=role_id,
            detail="role not in workspace requirement registry",
        )

    bindings_by_kind = {
        kind: [b for b in bindings if b.kind == kind] for kind in requirement.required_kinds
    }
    for kind in requirement.required_kinds:
        matches = bindings_by_kind[kind]
        if not matches:
            return RoleWorkspaceVerdict(
                passed=False,
                reason_code=RoleRequirementReason.REQUIRED_KIND_MISSING.value,
                role_id=role_id,
                detail=f"required kind missing: {kind.value}",
            )
        binding = matches[0]
        if binding.status != BindingStatus.CONNECTED:
            return RoleWorkspaceVerdict(
                passed=False,
                reason_code=RoleRequirementReason.BINDING_NOT_CONNECTED.value,
                role_id=role_id,
                detail=f"{kind.value} binding not connected: {binding.status.value}",
            )
        if _ACCESS_LEVELS[binding.access] < _ACCESS_LEVELS[requirement.min_access]:
            return RoleWorkspaceVerdict(
                passed=False,
                reason_code=RoleRequirementReason.ACCESS_BELOW_MINIMUM.value,
                role_id=role_id,
                detail=f"{kind.value} access below minimum: {binding.access.value} < {requirement.min_access.value}",
            )
        if requirement.scope_required and not (binding.scope.allow_roots or binding.scope.resource_ids):
            return RoleWorkspaceVerdict(
                passed=False,
                reason_code=RoleRequirementReason.SCOPE_EMPTY.value,
                role_id=role_id,
                detail=f"{kind.value} binding scope is empty",
            )

    return RoleWorkspaceVerdict(
        passed=True,
        reason_code=RoleRequirementReason.OK.value,
        role_id=role_id,
    )
