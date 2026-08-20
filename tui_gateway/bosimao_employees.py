"""Phase A commercial employee runtime manager (波斯猫员工).

Each Bosimao employee is an isolated Hermes runtime worker with its own
profile + HERMES_HOME living in a per-employee temporary directory. The
manager never touches the user's personal HERMES_HOME.

State machine:
    created -> running (worker spawned) -> stopped
    any spawn failure lands in ``error`` (the temp dir is cleaned up).

Stopping kills the child process (SIGTERM, then SIGKILL after a short grace
period) and removes the employee's temporary directory. Records are kept in
memory only; public projections never expose the workdir path, so the
absolute user path does not leak to the control center.
"""
from __future__ import annotations

import os
import hashlib
import base64
import json
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Callable, Optional

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

# Serializes registry file replacement across Manager instances within this
# process (two managers can start/stop the same employee concurrently; the
# atomic tmp+replace pattern conflicts with WinError 5 when both replace).
_REGISTRY_PERSIST_LOCK = threading.Lock()

STATE_CREATED = "created"
STATE_RUNNING = "running"
STATE_STOPPED = "stopped"
STATE_ERROR = "error"

#: Grace period between SIGTERM and SIGKILL when stopping a worker.
TERMINATE_GRACE_SECONDS = 3.0

#: Prefix used for per-employee profile names and temp directories.
EMPLOYEE_PROFILE_PREFIX = "bosimao-emp"


@dataclass
class EmployeeRecord:
    employee_id: str
    profile: str
    name: str
    state: str
    workdir: str
    port: Optional[int]
    pid: Optional[int]
    created_at: int
    harness_version: Optional[str] = None
    harness_manifest_sha256: Optional[str] = None
    bundle_id: Optional[str] = None
    role_class: str = "basic"
    toolsets: tuple[str, ...] = ("safe",)
    effective_tools: tuple[str, ...] = ()
    bundle_manifest_sha256: Optional[str] = None
    authorization_projection: Optional[AuthorizationProjection] = None
    error: Optional[str] = None
    #: Live child process handle; not part of the public projection.
    _proc: Optional[Any] = field(default=None, repr=False, compare=False)
    #: Cross-process employee runtime lock held for the worker lifetime.
    _runtime_lock: Optional[Any] = field(default=None, repr=False, compare=False)


def _pick_free_port() -> int:
    """Bind an ephemeral loopback port and return it (released immediately)."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


#: Environment variable carrying employee WS-ticket gates from the control
#: center to the employee worker process (see bosimao_connection_codes.py
#: ``serialize_employee_ws_gates`` / ``load_employee_ws_gates``).
EMPLOYEE_WS_GATES_ENV = "BOSIMAO_EMPLOYEE_WS_GATES"

#: Management-surface environment variables that must NEVER cascade into an
#: employee worker (or its grandchildren). The worker authenticates its own
#: gateway via the WS-gate channel (BOSIMAO_EMPLOYEE_WS_GATES); inheriting the
#: control-center admin token would grant an employee process management
#: identity it must not have (review P1-1, A1-FIX3).
_EMPLOYEE_ENV_STRIP = frozenset({"BOSIMAO_ADMIN_TOKEN"})

_HARNESS_TEMPLATE_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "employee_harness")
_HARNESS_MANIFEST = "manifest.json"
_HARNESS_MANIFEST_CANONICAL_SHA256 = "c7784d1744fea6aa008e7ad40dde76e6758fca0a64c18c087f898030e56e388f"
_EMPLOYEE_BASE_ENV_ALLOW = frozenset({
    "PATH", "PATHEXT", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP",
    "LANG", "LC_ALL", "TZ", "PYTHONIOENCODING", "PYTHONUTF8",
    # Worker must import the SAME hermes_cli/tui_gateway tree and its runtime
    # deps (e.g. cryptography from the harness venv). Without PYTHONPATH the
    # filtered env yields "" at spawn and the worker loses dependency
    # visibility when the control center runs on a bare system python.
    "PYTHONPATH",
    # Path.home()/LOCALAPPDATA resolution inside the worker requires the
    # profile/home variables (hermes_constants defaults); without them the
    # worker crashes at import with "Could not determine home directory".
    "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA",
    # §19.5 runtime on-demand loading: worker reads referenced capability
    # assets from the shared library root (read-only), never copies them.
    "BOSIMAO_CAPABILITY_LIBRARY_ROOT",
})
# Base/customer employees are safe by default. A verified internal Bundle may
# select a broader role toolset through its signed install receipt.
_EMPLOYEE_TOOLSETS = ("safe",)
_BUNDLE_RECEIPT = "employee-bundle-receipt.json"
_EMPLOYEE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
_CUSTOMER_MODEL_KEYS = frozenset({"provider", "model", "fallback"})
_FALLBACK_MODES = frozenset({"auto", "off", "manual"})
_MODEL_VALUE_MAX_LENGTH = 256


def _validate_employee_id(employee_id: str) -> str:
    value = (employee_id or "").strip()
    if not _EMPLOYEE_ID_RE.fullmatch(value):
        raise HarnessError("employee identity invalid")
    return value


def _normalized_harness_asset_bytes(data: bytes, manifest: dict[str, Any]) -> bytes:
    basis = manifest.get("hash_basis")
    if basis != "canonical-text-lf-v1":
        raise HarnessError("employee Harness hash basis unsupported")
    return data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def _canonical_manifest_digest(manifest: dict[str, Any]) -> str:
    payload = json.dumps(manifest, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


class HarnessError(Exception):
    """Employee Harness is missing, invalid, or changed."""


@dataclass(frozen=True)
class AuthorizationProjection:
    """Canonical immutable authorization facts passed to a worker."""
    employee_id: str
    binding_id: str
    bound_employee_id: str
    status: str
    access: str
    scope: tuple[str, ...]
    allowed_roots: tuple[str, ...]
    forbidden_roots: tuple[str, ...]

    def as_dict(self) -> dict[str, Any]:
        return {"employee_id": self.employee_id, "binding_id": self.binding_id,
                "bound_employee_id": self.bound_employee_id, "status": self.status,
                "access": self.access, "scope": list(self.scope),
                "allowed_roots": list(self.allowed_roots), "forbidden_roots": list(self.forbidden_roots)}


_AUTHORIZATION_PROJECTION_FIELDS = frozenset({
    "employee_id", "binding_id", "bound_employee_id", "status", "access",
    "scope", "allowed_roots", "forbidden_roots",
})
_AUTHORIZATION_PROJECTION_SIGNING_KEY = Ed25519PrivateKey.generate()
_AUTHORIZATION_PROJECTION_PUBLIC_KEY = _AUTHORIZATION_PROJECTION_SIGNING_KEY.public_key()


def _authorization_projection_public_key_text() -> str:
    return base64.b64encode(
        _AUTHORIZATION_PROJECTION_PUBLIC_KEY.public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
    ).decode("ascii")


def _authorization_projection_public_key_sha256() -> str:
    return hashlib.sha256(
        base64.b64decode(_authorization_projection_public_key_text(), validate=True)
    ).hexdigest()


def _authorization_projection_payload(projection: AuthorizationProjection) -> bytes:
    return json.dumps(
        projection.as_dict(), sort_keys=True, separators=(",", ":"), ensure_ascii=False,
    ).encode("utf-8")


def sign_authorization_projection(value: Any, employee_id: str) -> dict[str, Any]:
    """Sign the complete canonical server projection with the parent-only key."""
    projection = normalize_authorization_projection(value, employee_id)
    signed = projection.as_dict()
    signed["integrity"] = {
        "algorithm": "ed25519",
        "signature": base64.b64encode(
            _AUTHORIZATION_PROJECTION_SIGNING_KEY.sign(
                _authorization_projection_payload(projection)
            )
        ).decode("ascii"),
    }
    return signed


def verify_authorization_projection(
    value: Any,
    employee_id: str,
    public_key: Ed25519PublicKey | None = None,
) -> AuthorizationProjection:
    """Authenticate every authorization-bearing field before normalization/use."""
    if not isinstance(value, dict) or set(value) != _AUTHORIZATION_PROJECTION_FIELDS | {"integrity"}:
        raise HarnessError("employee authorization projection integrity invalid")
    integrity = value.get("integrity")
    if not isinstance(integrity, dict) or set(integrity) != {"algorithm", "signature"}:
        raise HarnessError("employee authorization projection integrity invalid")
    if integrity.get("algorithm") != "ed25519" or not isinstance(integrity.get("signature"), str):
        raise HarnessError("employee authorization projection integrity invalid")
    unsigned = {key: value[key] for key in _AUTHORIZATION_PROJECTION_FIELDS}
    projection = normalize_authorization_projection(unsigned, employee_id)
    if unsigned != projection.as_dict():
        raise HarnessError("employee authorization projection integrity invalid")
    try:
        signature = base64.b64decode(integrity["signature"], validate=True)
        (public_key or _AUTHORIZATION_PROJECTION_PUBLIC_KEY).verify(
            signature, _authorization_projection_payload(projection)
        )
    except (InvalidSignature, ValueError, TypeError):
        raise HarnessError("employee authorization projection integrity invalid")
    return projection

def normalize_authorization_projection(value: Any, employee_id: str) -> AuthorizationProjection:
    if not isinstance(value, dict):
        raise HarnessError("employee authorization projection missing")
    def text(key: str) -> str:
        item = value.get(key)
        if not isinstance(item, str) or not item.strip():
            raise HarnessError("employee authorization projection invalid")
        return item.strip()
    if text("employee_id") != employee_id or text("bound_employee_id") != employee_id:
        raise HarnessError("employee authorization employee mismatch")
    if text("status") not in {"connected", "active"} or text("access") not in {"read", "draft", "controlled-write"}:
        raise HarnessError("employee authorization state invalid")
    scope = value.get("scope")
    if not isinstance(scope, (list, tuple)) or not scope or any(not isinstance(x, str) or not x.strip() for x in scope):
        raise HarnessError("employee authorization scope invalid")
    allowed, forbidden = value.get("allowed_roots"), value.get("forbidden_roots")
    if not isinstance(allowed, (list, tuple)) or not isinstance(forbidden, (list, tuple)):
        raise HarnessError("employee authorization roots invalid")
    def roots(items):
        out = []
        for item in items:
            if not isinstance(item, str) or not item.strip():
                raise HarnessError("employee authorization roots invalid")
            item = os.path.normcase(os.path.normpath(item.strip()))
            if item not in out: out.append(item)
        return tuple(out)
    return AuthorizationProjection(text("employee_id"), text("binding_id"), text("bound_employee_id"),
        text("status"), text("access"), tuple(dict.fromkeys(x.strip() for x in scope)), roots(allowed), roots(forbidden))

def serialize_authorization_projection(value: Any, employee_id: str) -> str:
    if isinstance(value, dict) and "integrity" in value:
        verify_authorization_projection(value, employee_id)
        signed = value
    else:
        signed = sign_authorization_projection(value, employee_id)
    return json.dumps(signed, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def _customer_model_string(value: Any, field_name: str, *, allow_empty: bool) -> str:
    if not isinstance(value, str):
        raise HarnessError(f"{field_name} must be a string")
    normalized = value.strip()
    if not allow_empty and not normalized:
        raise HarnessError(f"{field_name} must not be empty")
    if len(normalized) > _MODEL_VALUE_MAX_LENGTH:
        raise HarnessError(f"{field_name} is too long")
    return normalized


def _validate_customer_fallback(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise HarnessError("fallback must be an object")
    mode = value.get("mode")
    if not isinstance(mode, str) or mode not in _FALLBACK_MODES:
        raise HarnessError("fallback mode is invalid")
    expected_keys = {"mode", "models"} if mode == "manual" else {"mode"}
    if set(value) != expected_keys:
        raise HarnessError("fallback fields are invalid")
    if mode != "manual":
        return {"mode": mode}

    models = value["models"]
    if not isinstance(models, list) or not models:
        raise HarnessError("manual fallback models must be a non-empty array")
    normalized_models: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    for item in models:
        if not isinstance(item, dict) or set(item) != {"providerId", "modelId"}:
            raise HarnessError("manual fallback model fields are invalid")
        provider_id = _customer_model_string(item["providerId"], "providerId", allow_empty=False)
        model_id = _customer_model_string(item["modelId"], "modelId", allow_empty=False)
        identity = (provider_id, model_id)
        if identity in seen:
            raise HarnessError("manual fallback models must be unique")
        seen.add(identity)
        normalized_models.append({"providerId": provider_id, "modelId": model_id})
    return {"mode": "manual", "models": normalized_models}


def _validate_customer_model_patch(patch: Any) -> dict[str, Any]:
    if not isinstance(patch, dict):
        raise HarnessError("config must be an object")
    unknown = set(patch) - _CUSTOMER_MODEL_KEYS
    if unknown:
        raise HarnessError("config contains unsupported fields")
    normalized: dict[str, Any] = {}
    if "provider" in patch:
        normalized["provider"] = _customer_model_string(patch["provider"], "provider", allow_empty=True)
    if "model" in patch:
        normalized["model"] = _customer_model_string(patch["model"], "model", allow_empty=True)
    if "fallback" in patch:
        normalized["fallback"] = _validate_customer_fallback(patch["fallback"])
    return normalized


def _safe_customer_model_projection(model: Any) -> dict[str, Any]:
    if not isinstance(model, dict):
        return {}
    projection: dict[str, Any] = {}
    for key in ("provider", "model"):
        value = model.get(key)
        if isinstance(value, str):
            normalized = value.strip()
            if len(normalized) <= _MODEL_VALUE_MAX_LENGTH:
                projection[key] = normalized
    fallback = model.get("fallback")
    try:
        if fallback is not None:
            projection["fallback"] = _validate_customer_fallback(fallback)
        elif "fallback_provider" in model or "fallback_model" in model:
            provider_id = _customer_model_string(model.get("fallback_provider"), "providerId", allow_empty=False)
            model_id = _customer_model_string(model.get("fallback_model"), "modelId", allow_empty=False)
            projection["fallback"] = {
                "mode": "manual",
                "models": [{"providerId": provider_id, "modelId": model_id}],
            }
    except HarnessError:
        pass
    return projection


def _model_config_not_configured() -> dict[str, Any]:
    """Conservative projection for a missing/corrupt employee config.

    Always exposes the same public shape as a config with no usable model:
    an empty safe model projection and ``connection_status.state`` of
    ``not_configured``. Never leaks parse exceptions and never triggers any
    network activity.
    """
    return {"model": {}, "connection_status": {"state": "not_configured"}}


def _install_employee_harness(workdir: str, template_root: str | None = None) -> dict[str, Any]:
    """Verify and atomically copy the versioned Harness before worker spawn."""
    source = os.path.abspath(template_root or _HARNESS_TEMPLATE_ROOT)
    manifest_path = os.path.join(source, _HARNESS_MANIFEST)
    try:
        with open(manifest_path, encoding="utf-8") as handle:
            manifest = json.load(handle)
    except (OSError, ValueError) as exc:
        raise HarnessError("employee Harness manifest unavailable") from exc
    if _canonical_manifest_digest(manifest) != _HARNESS_MANIFEST_CANONICAL_SHA256:
        raise HarnessError("employee Harness manifest anchor mismatch")
    if manifest.get("schema_version") != 1 or not str(manifest.get("harness_version") or "").strip():
        raise HarnessError("employee Harness manifest invalid")
    required = manifest.get("required_files")
    entries = manifest.get("files")
    if not isinstance(required, list) or not isinstance(entries, list):
        raise HarnessError("employee Harness manifest invalid")
    indexed = {entry.get("path"): entry for entry in entries if isinstance(entry, dict)}
    if set(required) != set(indexed) or not required:
        raise HarnessError("employee Harness manifest incomplete")
    for rel in required:
        if not isinstance(rel, str) or rel.startswith(("/", "\\")) or ".." in rel.replace("\\", "/").split("/"):
            raise HarnessError("employee Harness path invalid")
        src = os.path.join(source, *rel.replace("\\", "/").split("/"))
        if not os.path.isfile(src):
            raise HarnessError("employee Harness asset unavailable")
        with open(src, "rb") as handle:
            data = _normalized_harness_asset_bytes(handle.read(), manifest)
        entry = indexed[rel]
        if len(data) != entry.get("bytes") or hashlib.sha256(data).hexdigest() != entry.get("sha256"):
            raise HarnessError("employee Harness asset digest mismatch")
    staging = f"{workdir}.harness-{uuid.uuid4().hex}"
    try:
        os.makedirs(staging, exist_ok=False)
        for rel in required:
            src = os.path.join(source, *rel.replace("\\", "/").split("/"))
            dst = os.path.join(staging, *rel.replace("\\", "/").split("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)
        shutil.copy2(manifest_path, os.path.join(staging, _HARNESS_MANIFEST))
        for name in os.listdir(staging):
            src = os.path.join(staging, name)
            dst = os.path.join(workdir, name)
            if os.path.exists(dst):
                raise HarnessError("employee Harness target collision")
            os.replace(src, dst)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return {
        "harness_version": manifest["harness_version"],
        "manifest_sha256": _canonical_manifest_digest(manifest),
    }


class SpawnError(Exception):
    """Worker failed during startup. The message never contains absolute paths."""


def _verify_installed_employee_harness(workdir: str) -> dict[str, Any]:
    """Recompute installed Harness bytes at the worker startup boundary."""
    manifest_path = os.path.join(workdir, _HARNESS_MANIFEST)
    try:
        with open(manifest_path, encoding="utf-8") as handle:
            manifest = json.load(handle)
    except (OSError, ValueError) as exc:
        raise HarnessError("installed employee Harness manifest unavailable") from exc
    if _canonical_manifest_digest(manifest) != _HARNESS_MANIFEST_CANONICAL_SHA256:
        raise HarnessError("installed employee Harness manifest anchor mismatch")
    required = manifest.get("required_files")
    entries = manifest.get("files")
    indexed = {entry.get("path"): entry for entry in entries if isinstance(entry, dict)} if isinstance(entries, list) else {}
    if manifest.get("schema_version") != 1 or not isinstance(required, list) or set(required) != set(indexed) or not required:
        raise HarnessError("installed employee Harness manifest invalid")
    for rel in required:
        normalized = rel.replace("\\", "/") if isinstance(rel, str) else ""
        if not isinstance(rel, str) or rel.startswith(("/", "\\")) or ".." in normalized.split("/"):
            raise HarnessError("installed employee Harness path invalid")
        target = os.path.join(workdir, *normalized.split("/"))
        # Bundle mechanism files（SOUL.md/AGENTS.md）由岗位 Bundle 有意覆盖：
        # home 布局即原生机制布局。已装 Bundle 的实例中这两个文件以 Bundle
        # 内容为准（harness 安装时已验证源），此处只校验存在性，不做 digest
        # 比对，避免与 Bundle 覆盖冲突导致员工永远无法加载。
        bundle_overrides = {"SOUL.md", "AGENTS.md"}
        is_bundle_override = normalized in bundle_overrides and os.path.isfile(
            os.path.join(workdir, "employee-bundle-receipt.json")
        )
        try:
            with open(target, "rb") as handle:
                data = _normalized_harness_asset_bytes(handle.read(), manifest)
        except OSError as exc:
            raise HarnessError("installed employee Harness asset unavailable") from exc
        entry = indexed[rel]
        if (
            not is_bundle_override
            and (len(data) != entry.get("bytes") or hashlib.sha256(data).hexdigest() != entry.get("sha256"))
        ):
            raise HarnessError("installed employee Harness asset digest mismatch")
    manifest_digest = _canonical_manifest_digest(manifest)
    return {"harness_version": str(manifest.get("harness_version") or ""), "manifest_sha256": manifest_digest}


def _legacy_employee_can_be_quarantined(row: dict[str, Any], workdir: str) -> bool:
    """Allow only self-consistent pre-Bundle records into quarantine."""
    if row.get("bundle_id") or row.get("bundle_manifest_sha256"):
        return False
    if str(row.get("role_class") or "basic") != "basic":
        return False
    recorded = str(row.get("harness_manifest_sha256") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{64}", recorded):
        return False
    try:
        with open(os.path.join(workdir, _HARNESS_MANIFEST), encoding="utf-8") as handle:
            manifest = json.load(handle)
        manifest_digest = _canonical_manifest_digest(manifest)
        return manifest_digest == recorded and manifest_digest != _HARNESS_MANIFEST_CANONICAL_SHA256
    except (OSError, ValueError, HarnessError):
        return False


def _acquire_employee_runtime_lock(workdir: str) -> Any | None:
    """Acquire the employee's non-blocking cross-process runtime lock."""
    lock_path = os.path.join(workdir, ".runtime.lock")
    handle = open(lock_path, "a+b")
    if os.name == "posix":
        import errno
        import fcntl
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            handle.close()
            if exc.errno in (errno.EACCES, errno.EAGAIN, errno.EWOULDBLOCK):
                return None
            raise
    else:
        import portalocker
        try:
            portalocker.lock(handle, portalocker.LOCK_EX | portalocker.LOCK_NB)
        except portalocker.LockException:
            handle.close()
            return None
    return handle


def _release_employee_runtime_lock(handle: Any | None) -> None:
    if handle is None:
        return
    try:
        if os.name == "posix":
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        else:
            import portalocker
            portalocker.unlock(handle)
    finally:
        handle.close()


def _spawn_with_compatible_signature(
    spawn_worker: Callable[..., Any],
    *,
    workdir: str,
    profile: str,
    port: int,
    ws_gates_env: str | None,
    toolsets: tuple[str, ...],
    authorization_projection: str | None = None,
) -> Any:
    """Pass role toolsets when supported; require the authorization ABI.

    Toolsets retain their compatibility fallback. Authorization never does:
    silently dropping a supplied projection would make a fake/legacy spawner
    report a worker running without crossing the authorization boundary.
    """
    import inspect

    signature = inspect.signature(spawn_worker)
    accepts_kwargs = any(
        parameter.kind == inspect.Parameter.VAR_KEYWORD
        for parameter in signature.parameters.values()
    )
    kwargs = {
        "workdir": workdir,
        "profile": profile,
        "port": port,
        "ws_gates_env": ws_gates_env,
    }
    if authorization_projection is not None:
        if not (accepts_kwargs or "authorization_projection" in signature.parameters):
            raise HarnessError("employee spawner does not accept authorization projection")
        kwargs["authorization_projection"] = authorization_projection
    if accepts_kwargs or "toolsets" in signature.parameters:
        kwargs["toolsets"] = toolsets
    return spawn_worker(**kwargs)


def _default_spawn_worker(
    workdir: str,
    profile: str,
    port: int,
    ws_gates_env: str | None = None,
    toolsets: tuple[str, ...] = ("safe",),
    authorization_projection: str | None = None,
) -> Any:
    """Spawn an isolated headless Hermes runtime for one employee.

    Uses ``hermes serve`` (the headless JSON-RPC/WS gateway backend the desktop
    app spawns), NOT ``hermes web`` - that subcommand does not exist and exits
    with argparse code 2 (verified by the quality steward).

    Deliberately does NOT pass ``--profile``: ``hermes_cli.main
    ._apply_profile_override`` pre-parses ``--profile`` and resolves it to the
    personal home tree (``~/.hermes/profiles/<name>``), overriding the
    ``HERMES_HOME`` we pin to the employee's temp dir - and raises
    FileNotFoundError when the profile was never created. Isolation is carried
    by ``HERMES_HOME`` alone (the worker's whole home lives in the employee
    temp dir); ``--isolated`` opts out of the unified profile-launch re-exec.
    """
    _verify_installed_employee_harness(workdir)
    # A production worker may only start with the server-derived immutable
    # authorization projection.  Injected test spawners retain their old ABI,
    # but the real subprocess boundary fails closed rather than starting an
    # unscoped employee.
    if authorization_projection is None:
        raise HarnessError("employee authorization projection missing")
    try:
        projection_value = json.loads(authorization_projection)
    except (TypeError, ValueError) as exc:
        raise HarnessError("employee authorization projection invalid") from exc
    projection = verify_authorization_projection(
        projection_value,
        str(projection_value.get("employee_id") or "") if isinstance(projection_value, dict) else "",
    )
    env = {key: value for key, value in os.environ.items() if key.upper() in _EMPLOYEE_BASE_ENV_ALLOW}
    # Employee-specific runtime values are added explicitly below; parent credentials
    # and unrelated process configuration are not inherited.
    env["HERMES_HOME"] = workdir
    env["HERMES_SERVE_HEADLESS"] = "1"
    env["BOSIMAO_EMPLOYEE_HARNESS"] = "1"
    env[EMPLOYEE_WS_GATES_ENV] = ws_gates_env or ""
    env["BOSIMAO_EMPLOYEE_ID"] = projection.employee_id
    env["BOSIMAO_EMPLOYEE_BINDING_ID"] = projection.binding_id
    env["BOSIMAO_EMPLOYEE_AUTHORIZATION_PUBLIC_KEY"] = _authorization_projection_public_key_text()
    env["BOSIMAO_EMPLOYEE_AUTHORIZATION_PROJECTION"] = authorization_projection
    # Fix 2026-08-04: the worker must load the SAME (extended) hermes_cli /
    # tui_gateway tree as the control center. When the control center runs via
    # a python whose module resolution relies on cwd (e.g. system python with
    # cwd=bosimao-loop), a worker spawned with cwd=<temp workdir> would import
    # the stock install instead (its web_server still carries the old
    # mtime-cached ws-gate loader) and reject the redeemed ticket with 403.
    _loop_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    _existing_pypath = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = _loop_root + (os.pathsep + _existing_pypath if _existing_pypath else "")
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    return subprocess.Popen(
        [
            sys.executable,
            "-m",
            "tui_gateway.employee_worker_bootstrap",
            "--authorization-public-key-sha256",
            _authorization_projection_public_key_sha256(),
            "-t",
            ",".join(toolsets),
            "serve",
            "--port",
            str(port),
            "--skip-build",
            "--isolated",
        ],
        cwd=workdir,
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=creationflags,
    )


def _public_employee(record: EmployeeRecord) -> dict[str, Any]:
    """Redacted projection: no workdir, no process handle."""
    return {
        "employee_id": record.employee_id,
        "profile": record.profile,
        "name": record.name,
        "state": record.state,
        "port": record.port,
        "pid": record.pid,
        "created_at": record.created_at,
        "harness_version": record.harness_version,
        "harness_manifest_sha256": record.harness_manifest_sha256,
        "bundle_id": record.bundle_id,
        "role_class": record.role_class,
        "toolsets": list(record.toolsets),
        "effective_tools": list(record.effective_tools),
        "bundle_manifest_sha256": record.bundle_manifest_sha256,
        **( {"error": record.error} if record.error else {}),
    }


def _customer_employee(record: EmployeeRecord) -> dict[str, Any]:
    """Narrow customer projection for the open directory and creation results.

    Identity, display name, lifecycle state and the selected Bundle only.
    Never exposes internal role classification, capability references, tool
    names, runtime configuration, summaries, process/port/path details or the
    internal profile identifier.
    """
    return {
        "employee_id": record.employee_id,
        "name": record.name,
        "state": record.state,
        "created_at": record.created_at,
        "bundle_id": record.bundle_id,
        **( {"error": record.error} if record.error else {}),
    }


def customer_employee_projection(record: EmployeeRecord) -> dict[str, Any]:
    """客户可见员工投影（创建结果与客户目录共用）。

    只含业务字段：employee_id/name/state/created_at/bundle_id/registry_version/
    business_capability。business_capability 取自注册表窄投影；Bundle 无法
    解析或版本漂移时该字段为 None（fail-closed，不填充过期数据）。管理投影
    ``_public_employee`` 保持不变。
    """
    capability = None
    if record.bundle_id:
        from tui_gateway.employee_business_capabilities import resolve_bundle_job
        capability = resolve_bundle_job(record.bundle_id)
    return {
        "employee_id": record.employee_id,
        "name": record.name,
        "state": record.state,
        "created_at": record.created_at,
        "bundle_id": record.bundle_id,
        "registry_version": (capability or {}).get("version") if record.bundle_id else None,
        "business_capability": capability,
        **( {"error": record.error} if record.error else {}),
    }


def _read_provider_config_from_home(home: str | None) -> dict | None:
    """Inherit the model config from the current serve-process HERMES_HOME (F1).

    Reads ``config.yaml``'s ``model`` + ``providers`` sections and copies from
    ``.env`` ONLY the keys referenced by ``providers.*.key_env``. Unreferenced
    keys and any other secrets are never copied, so the employee worker only
    inherits exactly what the model config needs. Returns None when the home
    has no usable config (empty-home behavior preserved).
    """
    if not home:
        return None
    config_path = os.path.join(home, "config.yaml")
    if not os.path.isfile(config_path):
        return None
    try:
        import yaml

        with open(config_path, encoding="utf-8") as handle:
            raw = yaml.safe_load(handle) or {}
    except Exception:
        return None

    model = raw.get("model") if isinstance(raw.get("model"), dict) else None
    providers = raw.get("providers") if isinstance(raw.get("providers"), dict) else None
    if not model and not providers:
        return None

    referenced_keys = set()
    if providers:
        for spec in providers.values():
            if isinstance(spec, dict) and isinstance(spec.get("key_env"), str):
                referenced_keys.add(spec["key_env"])
    else:
        # No explicit providers section (e.g. main config uses model.provider
        # with the API key living in .env): infer the model API key from the
        # configured provider so the employee worker can actually call the
        # model. Fix 2026-08-04: employees inherited model name but no key,
        # so model calls hung on "waking up" forever.
        provider = str((model or {}).get("provider", "") if model else "").lower()
        if "deepseek" in provider:
            referenced_keys.update({"DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL"})
        else:
            referenced_keys.update({"OPENAI_API_KEY", "OPENAI_BASE_URL"})

    env = {}
    env_path = os.path.join(home, ".env")
    if referenced_keys and os.path.isfile(env_path):
        try:
            with open(env_path, encoding="utf-8") as handle:
                for line in handle:
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    key, _, value = line.partition("=")
                    key = key.strip()
                    if key in referenced_keys:
                        env[key] = value.strip()
        except OSError:
            env = {}

    if not providers and model and (model.get("default") or "").strip():
        # Bare model config (model.default + model.provider, no providers
        # section): the worker would otherwise inherit a provider name this
        # runtime may not know (e.g. bare "openai"), and even a known name has
        # no base_url to reach the configured endpoint. Synthesize a providers
        # entry from the env keys inferred above so the worker's config.yaml is
        # complete and the model call resolves. Fix 2026-08-04: employees with
        # model.provider=openai + OPENAI_* env failed with "Unknown provider
        # 'openai'" / "No LLM provider configured".
        provider_key = str((model or {}).get("provider", "") if model else "").lower().strip()
        env_base_url = env.get("OPENAI_BASE_URL") or env.get("DEEPSEEK_BASE_URL") or ""
        if provider_key:
            try:
                from providers import get_provider_profile

                provider_known = get_provider_profile(provider_key) is not None
            except Exception:  # pragma: no cover - plugin discovery best-effort
                provider_known = False
            if not provider_known:
                # Map unknown provider names onto the OpenAI-compatible
                # "custom" provider (the runtime's anonymous-custom-endpoint
                # profile) so the inherited base_url + key actually work.
                provider_key = "custom"
                model = dict(model)
                model["provider"] = "custom"
            if env_base_url:
                entry: dict = {"name": provider_key, "base_url": env_base_url}
                key_env = next(
                    (k for k in ("OPENAI_API_KEY", "DEEPSEEK_API_KEY") if env.get(k)),
                    "",
                )
                if key_env:
                    entry["key_env"] = key_env
                entry["models"] = [str(model["default"])]
                providers = {provider_key: entry}

    result: dict = {}
    if model:
        result["model"] = dict(model)
    if providers:
        result["providers"] = dict(providers)
    if env:
        result["env"] = env
    return result


def _write_provider_config(workdir: str, provider_config: dict | None) -> None:
    """Write the employee worker's provider configuration (E1).

    Only the EXPLICITLY provided keys are written: ``provider_config`` =
    ``{model: {default, provider}, providers: {<name>: {api, api_mode,
    key_env, models...}}, env: {KEY: value}}``. ``config.yaml`` carries the
    model + providers section; ``.env`` carries ONLY the provided env keys.
    The control-center main HERMES_HOME .env is never copied, so no other
    secrets leak into the employee worker. No-op when provider_config is
    absent (empty employee home, current behavior).
    """
    if not provider_config:
        return

    model = provider_config.get("model") or {}
    providers = provider_config.get("providers") or {}

    try:
        import yaml
    except Exception:  # pragma: no cover - yaml is a hermes runtime dep
        return

    config: dict = {"model": {}, "providers": {}}
    if model.get("default"):
        config["model"]["default"] = str(model["default"])
    if model.get("provider"):
        config["model"]["provider"] = str(model["provider"])
    for name, spec in (providers or {}).items():
        if isinstance(spec, dict):
            config["providers"][str(name)] = dict(spec)

    os.makedirs(workdir, exist_ok=True)
    try:
        with open(os.path.join(workdir, "config.yaml"), "w", encoding="utf-8") as handle:
            yaml.safe_dump(config, handle, sort_keys=False)
    except OSError:  # pragma: no cover
        pass

    env = provider_config.get("env") or {}
    if env and isinstance(env, dict):
        lines = [f"{key}={value}" for key, value in env.items() if str(key).strip()]
        if lines:
            try:
                with open(os.path.join(workdir, ".env"), "w", encoding="utf-8") as handle:
                    handle.write("\n".join(lines) + "\n")
            except OSError:  # pragma: no cover
                pass


_EMPLOYEE_BUNDLE_ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "employee_bundle")


def _bundle_declared_tools(bundle_id: str) -> set[str]:
    """Server-side grant derivation from the 岗位定义 (bundle.json ``tools``).

    The public creation entry never supplies a grant list: the effective grant
    is derived from the Bundle's own declared tools. An unreadable or invalid
    Bundle resolves to an empty set and the install gate then fails closed.
    """
    if not bundle_id:
        return set()
    src = os.path.join(_EMPLOYEE_BUNDLE_ROOT, bundle_id)
    try:
        with open(os.path.join(src, "bundle.json"), encoding="utf-8") as handle:
            bundle_doc = json.load(handle)
    except (OSError, ValueError):
        return set()
    tools = bundle_doc.get("tools")
    if not isinstance(tools, list):
        return set()
    return {str(tool) for tool in tools if isinstance(tool, str)}


def _server_configured_mcp() -> set[str]:
    """Server-side MCP availability read from the authoritative config.

    Never derived from request payloads; an unreadable/corrupt config resolves
    to an empty set so Bundles that declare MCP requirements fail closed.
    """
    try:
        from tui_gateway.employee_capability_gate import configured_mcp_from_home
        return configured_mcp_from_home(os.environ.get("HERMES_HOME") or "")
    except Exception:
        return set()


def _bundle_receipt_path(workdir: str) -> str:
    return os.path.join(workdir, _BUNDLE_RECEIPT)


def _write_bundle_receipt(workdir: str, receipt: dict[str, Any]) -> None:
    path = _bundle_receipt_path(workdir)
    staging = f"{path}.{uuid.uuid4().hex}.tmp"
    with open(staging, "w", encoding="utf-8") as handle:
        json.dump(receipt, handle, ensure_ascii=False, sort_keys=True)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(staging, path)


def _read_bundle_receipt(workdir: str) -> dict[str, Any] | None:
    path = _bundle_receipt_path(workdir)
    if not os.path.isfile(path):
        return None
    try:
        with open(path, encoding="utf-8") as handle:
            receipt = json.load(handle)
    except (OSError, ValueError) as exc:
        raise HarnessError("employee Bundle receipt unavailable") from exc
    required = {
        "bundle_id", "role_class", "toolsets", "effective_tools",
        "bundle_manifest_sha256", "registry_sha256",
    }
    if not isinstance(receipt, dict) or set(receipt) != required:
        raise HarnessError("employee Bundle receipt invalid")
    if not isinstance(receipt["toolsets"], list) or not isinstance(receipt["effective_tools"], list):
        raise HarnessError("employee Bundle receipt invalid")
    return receipt


def _write_capability_references(workdir: str, entries: list[str]) -> dict[str, Any]:
    """Write the referenced-capability manifest into the employee home.

    §19.5 runtime on-demand loading: the employee home holds only a
    reference list (id/version/entry/library_root). The worker reads
    capability assets from the shared library at runtime; nothing is
    copied, so capability upgrades take effect on the next read and the
    library stays the single source of truth. Entries were validated by
    ``_entry_safe`` at the install gate; the reference list still resolves
    and re-checks containment so a later library tamper cannot smuggle an
    absolute path into the worker.
    """
    from tui_gateway.employee_capability_library import _DEFAULT_LIBRARY_ROOT

    os.makedirs(workdir, exist_ok=True)
    library_root = os.path.abspath(os.path.realpath(str(_DEFAULT_LIBRARY_ROOT)))
    refs = []
    for entry in entries:
        resolved = os.path.abspath(os.path.realpath(os.path.join(library_root, entry)))
        if os.path.commonpath([library_root, resolved]) != library_root:
            raise HarnessError(f"employee capability entry escapes library: {entry}")
        if not os.path.isdir(resolved):
            raise HarnessError(f"employee capability entry unavailable: {entry}")
        parts = entry.split("/")
        cap_id = parts[1] if len(parts) > 1 and parts[0] == "capabilities" else parts[-1]
        refs.append({
            "id": cap_id,
            "entry": entry,
            "library_root": str(_DEFAULT_LIBRARY_ROOT),
            "resolved": resolved,
        })
    manifest = {"schemaVersion": 1, "capabilities": refs}
    manifest_path = os.path.join(workdir, "capabilities.json")
    with open(manifest_path, "w", encoding="utf-8") as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=2)
    readme = os.path.join(workdir, "capabilities", "README.md")
    os.makedirs(os.path.dirname(readme), exist_ok=True)
    lines = [
        "# 员工能力引用（运行时按需读取）",
        "",
        "本目录不包含能力文件副本。能力资产位于共享资产库（只读），",
        "员工会话按需读取以下引用。能力升级后，下次读取即为新版。",
        "",
    ]
    for ref in refs:
        lines.append(f"- `{ref['id']}` → `{ref['entry']}`（库根：{ref['library_root']}）")
    with open(readme, "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    return manifest


def _install_employee_bundle(
    workdir: str,
    bundle: str,
    *,
    grant_tools: set[str],
    configured_mcp: set[str] | None = None,
) -> dict[str, Any]:
    """Validate then install one explicit Bundle; validation precedes copying."""
    from tui_gateway.employee_capability_gate import (
        build_registry,
        validate_install,
    )

    src = os.path.join(_EMPLOYEE_BUNDLE_ROOT, bundle)
    if not os.path.isdir(src):
        raise HarnessError(f"employee Bundle unavailable: {bundle}")
    registry = build_registry()
    result = validate_install(
        src,
        registry=registry,
        grant_tools=set(grant_tools or ()),
        configured_mcp=set(configured_mcp or ()),
    )
    if not result.passed:
        raise HarnessError("employee Bundle install blocked: " + "; ".join(result.reasons))
    with open(os.path.join(src, "bundle.json"), encoding="utf-8") as handle:
        bundle_doc = json.load(handle)
    role_class = str(bundle_doc["role"]["class"])
    from tui_gateway.employee_capability_gate import ROLE_TOOLSET
    toolsets = (ROLE_TOOLSET[role_class],)

    skills_src = os.path.join(src, "skills")
    if os.path.isdir(skills_src):
        dst_skills = os.path.join(workdir, "skills")
        os.makedirs(dst_skills, exist_ok=True)
        for name in os.listdir(skills_src):
            shutil.copytree(
                os.path.join(skills_src, name),
                os.path.join(dst_skills, name),
                dirs_exist_ok=True,
            )

    # Contract §19.5: referenced capability assets are loaded from the shared
    # library at runtime (on demand). The employee home only carries the
    # reference manifest; the worker reads assets through
    # BOSIMAO_CAPABILITY_LIBRARY_ROOT. Nothing is copied, so capability
    # upgrades are visible on the next read and the library stays the
    # single source of truth.
    if result.referenced_capabilities:
        _write_capability_references(workdir, result.referenced_capabilities)
        skills_installed = True

    # Employee mechanism package: SOUL.md (persona), AGENTS.md (rules),
    # memories/ (persistent memory seeds) and plugins/ (lifecycle hooks)
    # land in the employee home where the native runtime loads them.
    # Nothing is injected or stitched into the runtime; the home layout
    # IS the native mechanism layout.
    for rel in ("SOUL.md", "AGENTS.md"):
        mechanism_file = os.path.join(src, rel)
        if os.path.isfile(mechanism_file):
            shutil.copy2(mechanism_file, os.path.join(workdir, rel))
    for rel_dir in ("memories", "plugins", "references", "templates"):
        mechanism_dir = os.path.join(src, rel_dir)
        if os.path.isdir(mechanism_dir):
            dst_dir = os.path.join(workdir, rel_dir)
            os.makedirs(dst_dir, exist_ok=True)
            for name in os.listdir(mechanism_dir):
                item_src = os.path.join(mechanism_dir, name)
                item_dst = os.path.join(dst_dir, name)
                if os.path.isdir(item_src):
                    shutil.copytree(item_src, item_dst, dirs_exist_ok=True)
                elif os.path.isfile(item_src):
                    shutil.copy2(item_src, item_dst)

    profile = os.path.join(src, "profile.yaml")
    if os.path.isfile(profile):
        import yaml
        with open(profile, encoding="utf-8") as handle:
            extra = yaml.safe_load(handle) or {}
        cfg_path = os.path.join(workdir, "config.yaml")
        config: dict[str, Any] = {}
        if os.path.isfile(cfg_path):
            with open(cfg_path, encoding="utf-8") as handle:
                config = yaml.safe_load(handle) or {}
        for section, value in extra.items():
            if isinstance(value, dict):
                merged = dict(config.get(section) or {})
                merged.update(value)
                config[section] = merged
            else:
                config[section] = value
        # Main + fallback model from the Bundle (主模型/备用模型): merged into
        # the employee config as Hermes `model.fallback_model` chain.
        bundle_model = bundle_doc.get("model") or {}
        main_model = bundle_model.get("main") or {}
        fallback_model = bundle_model.get("fallback") or {}
        if main_model:
            model_cfg = dict(config.get("model") or {})
            model_cfg["provider"] = main_model.get("provider", model_cfg.get("provider"))
            model_cfg["name"] = main_model.get("name", model_cfg.get("name"))
            if fallback_model:
                model_cfg["fallback_model"] = {
                    "provider": fallback_model.get("provider"),
                    "name": fallback_model.get("name"),
                }
            config["model"] = model_cfg
        with open(cfg_path, "w", encoding="utf-8") as handle:
            yaml.safe_dump(config, handle, sort_keys=False)

    receipt = {
        "bundle_id": bundle,
        "role_class": role_class,
        "toolsets": list(toolsets),
        "effective_tools": list(result.effective_tools),
        "bundle_manifest_sha256": str(bundle_doc["manifestSha256"]),
        "registry_sha256": str(registry["registrySha256"]),
    }
    _write_bundle_receipt(workdir, receipt)
    return receipt


class EmployeeManager:
    """In-memory registry + lifecycle for employee runtime workers."""

    def __init__(
        self,
        spawn_worker: Callable[..., Any] | None = None,
        terminate_grace_seconds: float = TERMINATE_GRACE_SECONDS,
        startup_timeout_seconds: float = 3.0,
        startup_poll_interval: float = 0.05,
        harness_template_root: str | None = None,
        state_root: str | None = None,
    ) -> None:
        self._lock = threading.Lock()
        self._employees: dict[str, EmployeeRecord] = {}
        self._spawn_worker = spawn_worker or _default_spawn_worker
        self._harness_template_root = harness_template_root
        self._state_root = os.path.abspath(state_root) if state_root else None
        self._registry_path = os.path.join(self._state_root, "registry.json") if self._state_root else None
        self._terminate_grace_seconds = terminate_grace_seconds
        #: Startup liveness window: if the worker exits within this window,
        #: create() lands in ``error`` instead of a phantom ``running``.
        self._startup_timeout_seconds = startup_timeout_seconds
        self._startup_poll_interval = startup_poll_interval
        self._load_registry()

    def _employee_workdir(self, employee_id: str) -> str:
        if not self._state_root:
            return tempfile.mkdtemp(prefix=f"{EMPLOYEE_PROFILE_PREFIX}-{employee_id[:8]}-")
        root = os.path.join(self._state_root, "instances", employee_id)
        os.makedirs(root, exist_ok=False)
        return root

    def _persist_registry(self) -> None:
        if not self._registry_path:
            return
        os.makedirs(os.path.dirname(self._registry_path), exist_ok=True)
        rows = []
        for record in self._employees.values():
            row = _public_employee(record)
            row["workdir"] = record.workdir
            rows.append(row)
        staging = f"{self._registry_path}.{uuid.uuid4().hex}.tmp"
        with open(staging, "w", encoding="utf-8") as handle:
            json.dump({"schema_version": 1, "employees": rows}, handle, ensure_ascii=False, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
        with _REGISTRY_PERSIST_LOCK:
            os.replace(staging, self._registry_path)

    def _load_registry(self) -> None:
        if not self._registry_path or not os.path.isfile(self._registry_path):
            return
        try:
            with open(self._registry_path, encoding="utf-8") as handle:
                payload = json.load(handle)
        except (OSError, ValueError) as exc:
            raise HarnessError("employee registry unavailable") from exc
        if payload.get("schema_version") != 1 or not isinstance(payload.get("employees"), list):
            raise HarnessError("employee registry invalid")
        loaded: dict[str, EmployeeRecord] = {}
        for row in payload["employees"]:
            if not isinstance(row, dict):
                raise HarnessError("employee registry invalid")
            employee_id = _validate_employee_id(str(row.get("employee_id") or ""))
            workdir = os.path.abspath(str(row.get("workdir") or ""))
            instances_root = os.path.abspath(os.path.join(self._state_root or "", "instances"))
            expected_root = os.path.abspath(os.path.join(instances_root, employee_id))
            if (
                workdir != expected_root
                or os.path.commonpath([instances_root, workdir]) != instances_root
                or not os.path.isdir(workdir)
            ):
                raise HarnessError("employee registry instance invalid")
            try:
                verified = _verify_installed_employee_harness(workdir)
                receipt = _read_bundle_receipt(workdir)
                if receipt is not None:
                    from tui_gateway.employee_capability_gate import build_registry
                    if receipt["registry_sha256"] != build_registry()["registrySha256"]:
                        raise HarnessError("employee Bundle capability registry drift")
            except HarnessError as exc:
                # An individual employee mechanism package may belong to an
                # older release or be damaged. Its record remains safely
                # representable, so isolate it instead of preventing healthy
                # employees from loading. Registry-format/path failures above
                # remain fail-closed.
                legacy_self_consistent = _legacy_employee_can_be_quarantined(row, workdir)
                verified = {
                    "harness_version": str(row.get("harness_version") or ""),
                    "manifest_sha256": str(row.get("harness_manifest_sha256") or ""),
                    "legacy_quarantined": True,
                    "error": (
                        "员工机制包版本与当前服务不一致，已隔离，需重新创建"
                        f"（员工：{str(row.get('name') or employee_id)}；原因：{exc}"
                        f"；旧锚点自洽：{'是' if legacy_self_consistent else '否'}）"
                    ),
                }

                # Preserve a readable bundle receipt for the isolated record,
                # so existing bundle-specific projection and bundled-skill
                # isolation stay in force rather than falling back to basic.
                try:
                    receipt = _read_bundle_receipt(workdir)
                except HarnessError:
                    receipt = None

                # Keep the isolated employee profile's bundled-skill opt-out
                # durable when loading an older record that predates the
                # marker. Best effort only: a marker write failure must not
                # prevent the quarantined record from loading.
                try:
                    marker = os.path.join(workdir, ".no-bundled-skills")
                    if not os.path.exists(marker):
                        with open(marker, "w", encoding="utf-8") as handle:
                            handle.write(
                                "This employee profile opted out of bundled-skill seeding "
                                "(Bosimao employee isolation).\n"
                                "Delete this file to re-enable sync on the next update.\n"
                            )
                except OSError:
                    pass

            loaded[employee_id] = EmployeeRecord(
                employee_id=employee_id,
                profile=str(row.get("profile") or f"{EMPLOYEE_PROFILE_PREFIX}-{employee_id[:8]}"),
                name=str(row.get("name") or ""),
                state=STATE_ERROR if verified.get("legacy_quarantined") else STATE_STOPPED,
                workdir=workdir,
                port=None,
                pid=None,
                created_at=int(row.get("created_at") or 0),
                harness_version=verified["harness_version"],
                harness_manifest_sha256=verified["manifest_sha256"],
                bundle_id=receipt["bundle_id"] if receipt else None,
                role_class=receipt["role_class"] if receipt else "basic",
                toolsets=tuple(receipt["toolsets"]) if receipt else ("safe",),
                effective_tools=tuple(receipt["effective_tools"]) if receipt else (),
                bundle_manifest_sha256=(
                    receipt["bundle_manifest_sha256"] if receipt else None
                ),
            )
            if verified.get("legacy_quarantined"):
                loaded[employee_id].error = "legacy employee quarantined: " + verified["error"]
        self._employees = loaded

    # -- queries ---------------------------------------------------------

    def get(self, employee_id: str) -> EmployeeRecord | None:
        with self._lock:
            return self._employees.get(employee_id)

    def list(self) -> list[EmployeeRecord]:
        with self._lock:
            return sorted(
                self._employees.values(),
                key=lambda record: record.created_at,
            )

    def read_model_config(self, employee_id: str) -> dict:
        with self._lock:
            record = self._employees.get(employee_id)
            if record is None:
                raise KeyError(employee_id)
            workdir = record.workdir
        config_path = os.path.join(workdir, "config.yaml")
        if not os.path.isfile(config_path):
            return _model_config_not_configured()
        try:
            import yaml
            with open(config_path, encoding="utf-8") as handle:
                raw = yaml.safe_load(handle) or {}
        except Exception:
            # A missing/unreadable/corrupt config never leaks exceptions or
            # claims a configured model: conservatively report not_configured
            # with an empty safe projection. No network is ever attempted.
            return _model_config_not_configured()
        model = raw.get("model") if isinstance(raw, dict) else {}
        projection = _safe_customer_model_projection(model)
        provider = projection.get("provider")
        model_name = projection.get("model")
        connection_status = {
            "state": (
                "configured_unverified"
                if isinstance(provider, str)
                and isinstance(model_name, str)
                and provider.strip()
                and model_name.strip()
                else "not_configured"
            )
        }
        return {"model": projection, "connection_status": connection_status}

    def write_model_config(self, employee_id: str, patch: dict) -> None:
        # Validate the complete customer patch before reading or changing the
        # file. Unknown/internal model controls fail closed rather than being
        # ignored or partially applied.
        normalized_patch = _validate_customer_model_patch(patch)
        with self._lock:
            record = self._employees.get(employee_id)
            if record is None:
                raise KeyError(employee_id)
            workdir = record.workdir
        config_path = os.path.join(workdir, "config.yaml")
        existing: dict[str, Any] = {}
        if os.path.isfile(config_path):
            try:
                import yaml
                with open(config_path, encoding="utf-8") as handle:
                    loaded = yaml.safe_load(handle) or {}
                if not isinstance(loaded, dict):
                    raise HarnessError("employee config root must be an object")
                existing = loaded
            except HarnessError:
                raise
            except Exception as exc:
                raise HarnessError("employee config is invalid") from exc
        merged = dict(existing)
        existing_model = existing.get("model", {})
        if not isinstance(existing_model, dict):
            raise HarnessError("employee model config must be an object")
        merged["model"] = dict(existing_model)
        merged["model"].update(normalized_patch)
        staging_path: str | None = None
        try:
            import yaml
            os.makedirs(workdir, exist_ok=True)
            fd, staging_path = tempfile.mkstemp(prefix=".config-", suffix=".yaml.tmp", dir=workdir)
            with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
                yaml.safe_dump(merged, handle, allow_unicode=True, sort_keys=False)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(staging_path, config_path)
            staging_path = None
        except Exception as exc:
            raise HarnessError("could not write employee config") from exc
        finally:
            if staging_path is not None:
                try:
                    os.unlink(staging_path)
                except OSError:
                    pass


    def public_list(self) -> list[dict[str, Any]]:
        return [_public_employee(record) for record in self.list()]

    def public_get(self, employee_id: str) -> dict[str, Any] | None:
        record = self.get(employee_id)
        return _public_employee(record) if record is not None else None

    def customer_list(self) -> list[dict[str, Any]]:
        """Narrow customer projection of every employee (open directory)."""
        return [_customer_employee(record) for record in self.list()]

    def customer_get(self, employee_id: str) -> dict[str, Any] | None:
        """Narrow customer projection of one employee (creation result)."""
        record = self.get(employee_id)
        return _customer_employee(record) if record is not None else None

    # -- profile (员工档案, R3: control-center-only) ----------------------

    def rename(self, employee_id: str, name: str) -> dict[str, Any] | None:
        """员工档案编辑: update the employee's display name.

        The modification right belongs to the control center (R3); the RPC
        layer gates this with the admin token. Returns the public projection
        or None when the employee is unknown. The runtime worker itself is
        untouched (name is metadata, not a runtime mutation).
        """
        with self._lock:
            record = self._employees.get(employee_id)
            if record is None:
                return None
            record.name = (name or "").strip()
            self._employees[employee_id] = record
            self._persist_registry()
        return _public_employee(record)

    # -- lifecycle --------------------------------------------------------

    def create(
        self,
        name: str | None = None,
        ws_gates_env: str | None = None,
        employee_id: str | None = None,
        provider_config: dict | None = None,
        bundle_id: str | None = None,
        grant_tools: set[str] | None = None,
        configured_mcp: set[str] | None = None,
        prepare_only: bool = False,
        authorization_projection: dict[str, Any] | None = None,
    ) -> EmployeeRecord:
        # The caller may pre-allocate the id so it can drain pending WS gates
        # into the spawn environment before the worker starts (P1-2 wiring).
        employee_id = _validate_employee_id((employee_id or "").strip() or uuid.uuid4().hex)
        profile = f"{EMPLOYEE_PROFILE_PREFIX}-{employee_id[:8]}"
        # Server-side derivation (员工创建链去内部能力暴露): the effective grant
        # and MCP availability are derived by the server from the 岗位定义 (the
        # Bundle's own declared tools) and its own configuration; a caller never
        # authorizes capabilities. Explicit internal grant_tools/configured_mcp
        # stay honored for internal callers; the public RPC entry rejects those
        # fields with -32602 before any creation.
        derived_grant = (
            set(grant_tools)
            if grant_tools is not None
            else _bundle_declared_tools(bundle_id)
        )
        derived_mcp = (
            set(configured_mcp)
            if configured_mcp is not None
            else (_server_configured_mcp() if bundle_id else set())
        )
        preflight = None
        if bundle_id:
            # 客户创建路径不发送 grant_tools：权限由 Bundle 自身声明（服务端权威）。
            # 客户端显式提供的 grant_tools 仅作收敛，绝不可扩大 Bundle 声明范围。
            if not grant_tools:
                grant_tools = _bundle_declared_tools(bundle_id)
                # 同步修正 derived_grant：preflight 校验的是派生授权，
                # 空 grant 时必须以 Bundle 声明工具为基线，否则
                # "role tools exceed current grant" 恒失败（客户创建路径）。
                derived_grant = set(grant_tools)
            from tui_gateway.employee_capability_gate import build_registry, validate_install
            bundle_root = os.path.join(_EMPLOYEE_BUNDLE_ROOT, bundle_id)
            registry = build_registry()
            preflight = validate_install(
                bundle_root,
                registry=registry,
                grant_tools=derived_grant,
                configured_mcp=derived_mcp,
            )
            if not preflight.passed:
                return EmployeeRecord(
                    employee_id=employee_id,
                    profile=profile,
                    name=(name or "").strip(),
                    state=STATE_ERROR,
                    workdir="",
                    port=None,
                    pid=None,
                    created_at=int(time.time()),
                    bundle_id=bundle_id,
                    error="employee Bundle install blocked: " + "; ".join(preflight.reasons),
                )
        workdir = self._employee_workdir(employee_id)
        record = EmployeeRecord(
            employee_id=employee_id,
            profile=profile,
            name=(name or "").strip(),
            state=STATE_CREATED,
            workdir=workdir,
            port=_pick_free_port(),
            pid=None,
            created_at=int(time.time()),
        )
        if authorization_projection is not None:
            record.authorization_projection = normalize_authorization_projection(authorization_projection, employee_id)
        # Harness installation is a production prerequisite, not a prompt hint.
        # Missing or changed assets fail before provider config and before spawn.
        try:
            harness = _install_employee_harness(workdir, self._harness_template_root)
            record.harness_version = harness["harness_version"]
            record.harness_manifest_sha256 = harness["manifest_sha256"]
            if bundle_id:
                receipt = _install_employee_bundle(
                    workdir,
                    bundle_id,
                    grant_tools=derived_grant,
                    configured_mcp=derived_mcp,
                )
                record.bundle_id = receipt["bundle_id"]
                record.role_class = receipt["role_class"]
                record.toolsets = tuple(receipt["toolsets"])
                record.effective_tools = tuple(receipt["effective_tools"])
                record.bundle_manifest_sha256 = receipt["bundle_manifest_sha256"]
        except Exception as exc:
            _release_employee_runtime_lock(locals().get("runtime_lock"))
            record.state = STATE_ERROR
            record.error = _sanitize_spawn_error(exc)
            self._teardown_workdir(record)
            if not self._state_root:
                with self._lock:
                    self._employees[employee_id] = record
            return record

        # E1/F1: write the provider config into the employee home BEFORE spawn.
        # An explicit provider_config wins; otherwise the current serve-process
        # HERMES_HOME's model config (model + providers + only the referenced
        # key_env values) is inherited so a control-center-created employee can
        # chat with the locally configured model out of the box.
        resolved_provider_config = provider_config
        if not resolved_provider_config:
            resolved_provider_config = _read_provider_config_from_home(os.environ.get("HERMES_HOME") or "")
        _write_provider_config(workdir, resolved_provider_config)

        # 员工 = 隔离的 Hermes profile（原生语义）。写 .no-bundled-skills
        # 标记（对齐 `hermes profile create --no-skills`），worker 启动时
        # sync_skills() 变为 no-op，不再把主 Hermes 的 bundled skills
        # （apple/creative/email 等）注入员工 home——员工只保留岗位 Bundle
        # 与 harness 自带机制。
        try:
            marker = os.path.join(workdir, ".no-bundled-skills")
            if not os.path.exists(marker):
                with open(marker, "w", encoding="utf-8") as handle:
                    handle.write(
                        "This employee profile opted out of bundled-skill seeding "
                        "(Bosimao employee isolation).\n"
                        "Delete this file to re-enable sync on the next update.\n"
                    )
        except OSError:
            pass  # best-effort — skills 目录空置同样生效

        # Two-stage employee creation: persist the isolated employee home and
        # verified mechanism package first, then let the operator configure it
        # before calling start(). No worker exists in the prepared state.
        if prepare_only:
            record.state = STATE_STOPPED
            record.port = None
            with self._lock:
                self._employees[employee_id] = record
                self._persist_registry()
            return record

        try:
            runtime_lock = _acquire_employee_runtime_lock(workdir)
            if runtime_lock is None:
                raise HarnessError("employee runtime is already active")
            installed = _verify_installed_employee_harness(workdir)
            if installed["manifest_sha256"] != record.harness_manifest_sha256:
                raise HarnessError("installed employee Harness manifest changed")
            proc = _spawn_with_compatible_signature(
                self._spawn_worker,
                workdir=workdir,
                profile=profile,
                port=record.port,
                ws_gates_env=ws_gates_env,
                toolsets=record.toolsets,
                authorization_projection=(serialize_authorization_projection(record.authorization_projection.as_dict(), employee_id) if record.authorization_projection else None),
            )
            self._wait_startup(proc)
        except Exception as exc:
            _release_employee_runtime_lock(locals().get("runtime_lock"))
            record.state = STATE_ERROR
            record.error = _sanitize_spawn_error(exc)
            self._teardown_workdir(record)
            if self._state_root:
                return record
        else:
            record._proc = proc
            record._runtime_lock = runtime_lock
            record.pid = getattr(proc, "pid", None)
            record.state = STATE_RUNNING
        with self._lock:
            self._employees[employee_id] = record
            self._persist_registry()
        return record

    def start(self, employee_id: str, ws_gates_env: str | None = None, authorization_projection: dict[str, Any] | None = None) -> dict[str, Any] | None:
        with self._lock:
            record = self._employees.get(employee_id)
            if record is None:
                return None
            if record.state == STATE_ERROR and record.error and record.error.startswith("legacy employee quarantined:"):
                raise HarnessError("legacy employee requires recreation")
            if record.state == STATE_RUNNING:
                return _public_employee(record)
            if record.state == "starting":
                return _public_employee(record)
            record.state = "starting"
            record.port = _pick_free_port()
            self._employees[employee_id] = record
            self._persist_registry()
        try:
            runtime_lock = _acquire_employee_runtime_lock(record.workdir)
            if runtime_lock is None:
                raise HarnessError("employee runtime is already active")
            if authorization_projection is not None:
                record.authorization_projection = normalize_authorization_projection(authorization_projection, employee_id)
            verified = _verify_installed_employee_harness(record.workdir)
            if verified["manifest_sha256"] != record.harness_manifest_sha256:
                raise HarnessError("installed employee Harness manifest changed")
            receipt = _read_bundle_receipt(record.workdir)
            if record.bundle_id:
                from tui_gateway.employee_capability_gate import build_registry
                if receipt is None:
                    raise HarnessError("employee Bundle receipt missing")
                if receipt["bundle_id"] != record.bundle_id:
                    raise HarnessError("employee Bundle identity changed")
                if receipt["registry_sha256"] != build_registry()["registrySha256"]:
                    raise HarnessError("employee Bundle capability registry drift")
                if tuple(receipt["toolsets"]) != record.toolsets:
                    raise HarnessError("employee Bundle toolset changed")
            elif receipt is not None:
                raise HarnessError("unexpected employee Bundle receipt")
            proc = _spawn_with_compatible_signature(
                self._spawn_worker,
                workdir=record.workdir,
                profile=record.profile,
                port=record.port,
                ws_gates_env=ws_gates_env,
                toolsets=record.toolsets,
                authorization_projection=(serialize_authorization_projection(record.authorization_projection.as_dict(), employee_id) if record.authorization_projection else None),
            )
            self._wait_startup(proc)
        except Exception as exc:
            _release_employee_runtime_lock(locals().get("runtime_lock"))
            record.state = STATE_ERROR
            record.error = _sanitize_spawn_error(exc)
            record.pid = None
        else:
            record._proc = proc
            record._runtime_lock = runtime_lock
            record.pid = getattr(proc, "pid", None)
            record.state = STATE_RUNNING
            record.error = None
        with self._lock:
            self._employees[employee_id] = record
            self._persist_registry()
        return _public_employee(record)

    def stop(self, employee_id: str) -> dict[str, Any] | None:
        with self._lock:
            record = self._employees.get(employee_id)
            if record is None:
                return None
            proc = record._proc
            runtime_lock = record._runtime_lock
            record._proc = None
            record._runtime_lock = None

        if proc is not None:
            self._terminate_process(proc)
        _release_employee_runtime_lock(runtime_lock)

        if not self._state_root:
            self._teardown_workdir(record)
        record.state = STATE_STOPPED
        record.pid = None
        record.port = None

        with self._lock:
            self._employees[employee_id] = record
            self._persist_registry()
        return _public_employee(record)

    # -- internals ---------------------------------------------------------

    def _wait_startup(self, proc: Any) -> None:
        """Poll the child through the startup window; early exit -> SpawnError.

        The window is polled at least once, so a zero timeout still catches a
        worker that already exited (used by tests; production uses ~3s).
        """
        deadline = time.time() + self._startup_timeout_seconds
        while True:
            exit_code = proc.poll()
            if exit_code is not None:
                raise SpawnError(f"worker exited during startup (exit code {exit_code})")
            if time.time() >= deadline:
                break
            time.sleep(self._startup_poll_interval)
        # Still alive after the window: treat as running. WS readiness itself is
        # carried by the employee WS-gate handshake, not by this poll.

    def _terminate_process(self, proc: Any) -> None:
        try:
            proc.terminate()
        except Exception:
            pass
        try:
            proc.wait(timeout=self._terminate_grace_seconds)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
            try:
                proc.wait(timeout=self._terminate_grace_seconds)
            except Exception:
                pass

    @staticmethod
    def _teardown_workdir(record: EmployeeRecord) -> None:
        if record.workdir and os.path.isdir(record.workdir):
            shutil.rmtree(record.workdir, ignore_errors=True)

def _sanitize_spawn_error(exc: Exception) -> str:
    """Turn a spawn exception into a path-free error summary.

    The workdir and user home are never leaked into the employee's ``error``
    state: our own SpawnError is already path-free (exit code only), and any
    unexpected exception is reduced to its type name.
    """
    if isinstance(exc, (SpawnError, HarnessError)):
        return str(exc)
    return f"spawn failed: {type(exc).__name__}"