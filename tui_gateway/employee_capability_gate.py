"""Machine-readable employee capability registry and fail-closed install gate."""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from tui_gateway.employee_capability_library import validate_bundle_capabilities

REGISTRY_SCHEMA_VERSION = 1
BUNDLE_CONTRACT_VERSION = "1.1"
HARNESS_VERSION = "1.0.0"
HOOK_STAGES = ("pre-role", "post-role")
HOOK_ENFORCEMENTS = ("narrow", "add-check")
ROLE_TOOLSET = {
    "basic": "safe",
    "customer": "safe",
    "internal-developer": "coding",
    "control-plane": "safe",
    "internal-qa": "qa-read",
    "internal-director": "qa-read",
    "internal-pm": "docs",
    "internal-architect": "docs",
    "internal-designer": "docs",
    "internal-frontend": "coding",
    "internal-backend": "coding",
    "internal-devops": "coding",
}
WRITE_TOOLS = frozenset({"terminal", "execute_code", "patch", "write_file", "process"})
# Bundle manifests are trusted only when their digest is anchored outside the
# Bundle itself. A release adds its approved digest here before installation.
TRUSTED_BUNDLE_MANIFESTS: dict[str, str] = {
    "architect": "2cc7feb0b7cd5c7dfed50f7f775bf5ff57b44f77606a98b9170a6491c6fb2838",
    "backend": "acb3e6883090f5496ae03049f5a0f9807fb1de4dc1dd7f5ef0f5060def3d17da",
    "designer": "12198ce8c31419b6dacc66f895d59240864bbbfdeb5dd2e9a758bcf5f606dbe5",
    "devops": "d878d5566b44f37bb062281917daae0a4e27f8df9cce551c0dcfdddc7c2c6576",
    "director": "49a7bad6b0c96ddbbe4a310afa6a00e0c3fd95e0835e134ae0c7578099584415",
    "frameworker": "7399a1eb948a957490233dc57c9eccd4d63c1c80004d676388e62a22e6098465",
    "frontend": "a1008b868ace5b0e6abb5e0d98cece0160b5f96986c2cb09b281143b05b23ed1",
    "fullstack-dev": "6ee0f8b0f5fc33cd3d6fd4c8222bd03f89c69414c784f2c62edd1e43955adc38",
    "pm": "327ccfc73d37b7a38b77986aee257bdc424232358799f593f414fc3f74e9dbc5",
    "qa": "3d13726e568673c39d74f23547b0719c5147062de6713b31ce1a53ab5335ea5f",
    "ecommerce-operations": "0d692867218edb778f8245d91e2af7c7fb180b9afda52ece0d7750836fd2da6c",
    "video-production": "1a70c84bb2907990b3166b96610f570232957afc79c8bcd7cf8bcc7cd6012c1c",
}


@dataclass(frozen=True)
class GateResult:
    passed: bool
    checks: dict[str, str]
    reasons: tuple[str, ...]
    effective_tools: tuple[str, ...] = ()
    referenced_capabilities: tuple[str, ...] = ()


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _canonical_json(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def build_registry() -> dict[str, Any]:
    """Build the registry from the live source definitions, not a copied list."""
    from toolsets import TOOLSETS, resolve_toolset

    resolved: dict[str, list[str]] = {}
    literal: dict[str, dict[str, Any]] = {}
    for name in sorted(TOOLSETS):
        definition = TOOLSETS[name]
        literal[name] = {
            "tools": sorted(definition.get("tools", [])),
            "includes": sorted(definition.get("includes", [])),
        }
        resolved[name] = sorted(resolve_toolset(name, include_registry=False))
    registry: dict[str, Any] = {
        "schemaVersion": REGISTRY_SCHEMA_VERSION,
        "contractVersion": BUNDLE_CONTRACT_VERSION,
        "harnessVersion": HARNESS_VERSION,
        "toolsets": {"literal": literal, "resolved": resolved},
        "hooks": {
            "stages": list(HOOK_STAGES),
            "enforcement": list(HOOK_ENFORCEMENTS),
            "employeeMayOnlyNarrow": True,
        },
        "skills": {
            "requiredFile": "SKILL.md",
            "frontmatterRequired": ["name", "description", "version"],
        },
        "mcp": {"configuredAtInstall": True, "missingIsBlocking": True},
        "runtimeToolFormula": "role_harness_cap & role_allowlist & grant_allowlist",
        "roleToolsets": dict(ROLE_TOOLSET),
        "writeTools": sorted(WRITE_TOOLS),
        "trustedBundleManifests": dict(TRUSTED_BUNDLE_MANIFESTS),
    }
    registry["registrySha256"] = _sha256(_canonical_json(registry))
    return registry


def write_registry(path: str | Path) -> dict[str, Any]:
    registry = build_registry()
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(registry, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return registry


def load_registry(path: str | Path) -> dict[str, Any]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    claimed = str(data.pop("registrySha256", ""))
    actual = _sha256(_canonical_json(data))
    data["registrySha256"] = claimed
    if claimed != actual:
        raise ValueError("capability registry digest mismatch")
    if data.get("schemaVersion") != REGISTRY_SCHEMA_VERSION:
        raise ValueError("capability registry schema unsupported")
    return data


def _semver(value: str) -> tuple[int, int, int]:
    match = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", str(value or ""))
    if not match:
        raise ValueError("invalid semantic version")
    return tuple(int(part) for part in match.groups())


def _safe_relative(path: str) -> bool:
    candidate = Path(path)
    return bool(path) and not candidate.is_absolute() and ".." not in candidate.parts and "\\" not in path


def _validate_bundle_shape(bundle: dict[str, Any]) -> list[str]:

    required = {
        "bundleId", "version", "manifestSha256", "role", "routing", "skills",
        "tools", "mcp", "hooks", "dataRoot", "outputContract", "evidence",
        "costCache", "regression", "compat", "manifest", "capabilities",
    }
    optional = {"model"}  # main + fallback model config (card display / config merge)
    errors: list[str] = []
    unknown = set(bundle) - required - optional
    missing = required - set(bundle)
    if missing:
        errors.append("bundle fields missing: " + ",".join(sorted(missing)))
    if unknown:
        errors.append("bundle fields unsupported: " + ",".join(sorted(unknown)))
    if not isinstance(bundle, dict):
        return ["bundle must be an object"]
    if not re.fullmatch(r"[a-z0-9-]+", str(bundle.get("bundleId", ""))):
        errors.append("bundleId invalid")
    try:
        _semver(str(bundle.get("version", "")))
    except ValueError:
        errors.append("bundle version invalid")
    if not re.fullmatch(r"[0-9a-f]{64}", str(bundle.get("manifestSha256", ""))):
        errors.append("manifestSha256 invalid")
    role = bundle.get("role")
    if not isinstance(role, dict) or set(role) != {"id", "name", "class", "responsibilities", "boundaries"}:
        errors.append("role shape invalid")
    elif (
        not all(isinstance(role.get(key), str) and role.get(key) for key in ("id", "name"))
        or role.get("class") not in ROLE_TOOLSET
        or not _string_list(role.get("responsibilities"), unique=True)
        or not _string_list(role.get("boundaries"), unique=True)
    ):
        errors.append("role fields invalid")
    routing = bundle.get("routing")
    if not isinstance(routing, dict) or set(routing) != {"accepts", "rejects"}:
        errors.append("routing shape invalid")
    elif not _string_list(routing.get("accepts"), unique=True) or not _string_list(routing.get("rejects"), unique=True):
        errors.append("routing fields invalid")
    for key in ("skills", "tools", "regression"):
        if not _string_list(bundle.get(key), unique=True):
            errors.append(f"{key} fields invalid")
    if not isinstance(bundle.get("mcp"), list) or any(
        not isinstance(item, dict) or set(item) != {"name", "tools"}
        or not isinstance(item.get("name"), str) or not item.get("name")
        or not _string_list(item.get("tools"), unique=True)
        for item in bundle.get("mcp", [])
    ):
        errors.append("mcp fields invalid")
    if not isinstance(bundle.get("hooks"), list) or any(
        not isinstance(item, dict) or set(item) != {"name", "stage", "enforce"}
        or not isinstance(item.get("name"), str) or not item.get("name")
        or item.get("stage") not in HOOK_STAGES
        or item.get("enforce") not in HOOK_ENFORCEMENTS
        for item in bundle.get("hooks", [])
    ):
        errors.append("hooks fields invalid")
    data_root = bundle.get("dataRoot")
    if not isinstance(data_root, dict) or set(data_root) != {"root", "writeset", "forbid", "worktreeRequired"}:
        errors.append("dataRoot shape invalid")
    elif (
        not isinstance(data_root.get("root"), str) or not data_root.get("root")
        or not _string_list(data_root.get("writeset"), unique=True)
        or not _string_list(data_root.get("forbid"), unique=True)
        or not isinstance(data_root.get("worktreeRequired"), bool)
    ):
        errors.append("dataRoot fields invalid")
    if not isinstance(bundle.get("outputContract"), str) or not bundle.get("outputContract"):
        errors.append("outputContract invalid")
    evidence = bundle.get("evidence")
    if not isinstance(evidence, dict) or set(evidence) != {"format"} or not isinstance(evidence.get("format"), str) or not evidence.get("format"):
        errors.append("evidence shape invalid")
    cost_cache = bundle.get("costCache")
    if not isinstance(cost_cache, dict) or set(cost_cache) != {"modelTier", "compression"}:
        errors.append("costCache shape invalid")
    elif (
        not isinstance(cost_cache.get("modelTier"), str) or not cost_cache.get("modelTier")
        or not isinstance(cost_cache.get("compression"), dict)
        or set(cost_cache["compression"]) != {"enabled", "threshold"}
        or not isinstance(cost_cache["compression"].get("enabled"), bool)
        or not isinstance(cost_cache["compression"].get("threshold"), (int, float))
    ):
        errors.append("costCache fields invalid")
    compat = bundle.get("compat")
    if not isinstance(compat, dict) or set(compat) != {"minHarnessVersion", "maxHarnessVersion"}:
        errors.append("compat shape invalid")
    else:
        for key in ("minHarnessVersion", "maxHarnessVersion"):
            try:
                _semver(str(compat.get(key)))
            except ValueError:
                errors.append("compat version invalid")
    return errors


def _string_list(value: Any, *, unique: bool = False) -> bool:
    if not isinstance(value, list) or not all(isinstance(item, str) and item for item in value):
        return False
    return not unique or len(value) == len(set(value))


def _check_manifest(bundle_root: Path, bundle: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    manifest = bundle.get("manifest") or {}
    files = manifest.get("files") if isinstance(manifest, dict) else None
    if not isinstance(files, list) or not files:
        return ["manifest files missing"]
    seen: set[str] = set()
    normalized_entries: list[dict[str, Any]] = []
    for entry in files:
        if not isinstance(entry, dict) or set(entry) != {"path", "bytes", "sha256"}:
            errors.append("manifest entry invalid")
            continue
        rel = str(entry.get("path", ""))
        if not _safe_relative(rel) or rel in seen:
            errors.append("manifest path invalid or duplicate")
            continue
        seen.add(rel)
        target = bundle_root / rel
        if _path_escapes_root(bundle_root, target):
            errors.append(f"manifest path escapes bundle: {rel}")
            continue
        if not target.is_file():
            errors.append(f"manifest file missing: {rel}")
            continue
        data = target.read_bytes()
        if entry.get("bytes") != len(data) or entry.get("sha256") != _sha256(data):
            errors.append(f"manifest file mismatch: {rel}")
        normalized_entries.append({"path": rel, "bytes": len(data), "sha256": _sha256(data)})
    actual_manifest = {"files": normalized_entries}
    manifest_digest = _sha256(_canonical_json(actual_manifest))
    if bundle.get("manifestSha256") != manifest_digest:
        errors.append("manifest digest mismatch")
    return errors


def _path_escapes_root(root: Path, target: Path) -> bool:
    if target.is_symlink():
        return True
    root_real = root.resolve()
    target_real = target.resolve()
    try:
        return Path(__import__("os").path.commonpath((str(root_real), str(target_real)))) != root_real
    except ValueError:
        return True


def _skill_metadata(path: Path) -> dict[str, str]:
    text = path.read_text(encoding="utf-8")
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end < 0:
        return {}
    result: dict[str, str] = {}
    for line in text[3:end].splitlines():
        if ":" in line and not line.startswith((" ", "\t")):
            key, value = line.split(":", 1)
            result[key.strip()] = value.strip()
    return result


def configured_mcp_from_home(home: str | Path) -> set[str]:
    """Read configured MCP names from the authoritative server config.

    Request payloads are never accepted as proof of MCP availability.
    """
    config_path = Path(home) / "config.yaml"
    if not config_path.is_file():
        return set()
    try:
        import yaml

        raw = yaml.safe_load(config_path.read_text(encoding="utf-8")) or {}
    except Exception as exc:
        raise ValueError("MCP configuration unavailable") from exc
    servers = raw.get("mcp_servers") or {}
    if not isinstance(servers, dict):
        raise ValueError("MCP configuration invalid")
    return {
        str(name)
        for name, entry in servers.items()
        if isinstance(name, str)
        and name.strip()
        and isinstance(entry, dict)
        and entry.get("enabled", True) is not False
    }


def effective_tools(
    *, harness_tools: set[str], role_tools: set[str], grant_tools: set[str]
) -> set[str]:
    return harness_tools & role_tools & grant_tools


def validate_install(
    bundle_root: str | Path,
    *,
    registry: dict[str, Any],
    grant_tools: set[str] | None = None,
    configured_mcp: set[str] | None = None,
    trusted_manifests: dict[str, str] | None = None,
    library: dict[str, Any] | None = None,
) -> GateResult:
    """Run the Contract v1.1 checks. Any failure blocks installation."""
    root = Path(bundle_root)
    checks: dict[str, str] = {}
    reasons: list[str] = []
    try:
        bundle = json.loads((root / "bundle.json").read_text(encoding="utf-8"))
    except Exception as exc:
        return GateResult(False, {"bundle_schema": "blocked"}, (f"bundle unavailable: {type(exc).__name__}",))

    shape_errors = _validate_bundle_shape(bundle)
    checks["bundle_schema"] = "pass" if not shape_errors else "blocked"
    reasons.extend(shape_errors)

    anchors = trusted_manifests if trusted_manifests is not None else TRUSTED_BUNDLE_MANIFESTS
    anchored_manifest = anchors.get(str(bundle.get("bundleId", "")))
    if anchored_manifest is None:
        reasons.append("bundle manifest has no trusted code anchor")
    elif anchored_manifest != str(bundle.get("manifestSha256", "")):
        reasons.append("bundle manifest trusted anchor mismatch")

    manifest_errors = _check_manifest(root, bundle)
    checks["dependencies"] = "pass" if not manifest_errors else "blocked"
    reasons.extend(manifest_errors)

    role_class = str((bundle.get("role") or {}).get("class") or "")
    role_toolset = str(registry.get("roleToolsets", {}).get(role_class) or "")
    harness_tools = set(
        registry.get("toolsets", {}).get("resolved", {}).get(role_toolset, [])
    )
    requested_tools = set(bundle.get("tools") or [])
    allowed_grant = set(grant_tools or set())
    effective = effective_tools(
        harness_tools=harness_tools,
        role_tools=requested_tools,
        grant_tools=allowed_grant,
    )
    tool_errors: list[str] = []
    if role_class not in ROLE_TOOLSET or not role_toolset:
        tool_errors.append("role class unsupported")
    if requested_tools - harness_tools:
        tool_errors.append("role tools exceed role harness capability")
    if requested_tools - allowed_grant:
        tool_errors.append("role tools exceed current grant")
    requested_write_tools = requested_tools & WRITE_TOOLS
    data_root = bundle.get("dataRoot") or {}
    if requested_write_tools and not data_root.get("worktreeRequired"):
        tool_errors.append("write tools require an isolated worktree")
    if role_class == "control-plane" and requested_write_tools:
        tool_errors.append("control-plane role cannot inherit code write tools")
    checks["tool_contract"] = "pass" if not tool_errors else "blocked"
    checks["permission_narrowing"] = checks["tool_contract"]
    reasons.extend(tool_errors)

    hook_errors: list[str] = []
    for hook in bundle.get("hooks") or []:
        if not isinstance(hook, dict) or set(hook) != {"name", "stage", "enforce"}:
            hook_errors.append("hook declaration invalid")
            continue
        if hook.get("stage") not in HOOK_STAGES or hook.get("enforce") not in HOOK_ENFORCEMENTS:
            hook_errors.append("hook signature or enforcement invalid")
    checks["hook_signature"] = "pass" if not hook_errors else "blocked"
    reasons.extend(hook_errors)

    skill_errors: list[str] = []
    declared_skills = set(bundle.get("skills") or [])
    for skill in declared_skills:
        skill_path = root / "skills" / skill / "SKILL.md"
        if _path_escapes_root(root, skill_path) or not skill_path.is_file():
            skill_errors.append(f"skill missing: {skill}")
            continue
        metadata = _skill_metadata(skill_path)
        if metadata.get("name") != skill or not all(metadata.get(key) for key in ("description", "version")):
            skill_errors.append(f"skill metadata invalid: {skill}")
    checks["skill_integrity"] = "pass" if not skill_errors else "blocked"
    reasons.extend(skill_errors)

    configured = configured_mcp or set()
    missing_mcp = sorted(
        str(item.get("name")) for item in (bundle.get("mcp") or [])
        if isinstance(item, dict) and str(item.get("name")) not in configured
    )
    checks["mcp_available"] = "pass" if not missing_mcp else "blocked"
    reasons.extend(f"mcp unavailable: {name}" for name in missing_mcp)

    regression_errors: list[str] = []
    for rel in bundle.get("regression") or []:
        target = root / str(rel)
        if (
            not _safe_relative(str(rel))
            or _path_escapes_root(root, target)
            or not target.is_file()
        ):
            regression_errors.append(f"regression evidence missing: {rel}")
    checks["regression"] = "pass" if not regression_errors else "blocked"
    reasons.extend(regression_errors)

    capability_errors: list[str] = []
    referenced_entries: list[str] = []
    if library is None:
        from tui_gateway.employee_capability_library import build_library
        library = build_library()
    capability_errors, referenced_entries = validate_bundle_capabilities(bundle, library)
    checks["capability_references"] = "pass" if not capability_errors else "blocked"
    reasons.extend(capability_errors)

    compat = bundle.get("compat") or {}
    try:
        current = _semver(str(registry.get("harnessVersion", "")))
        minimum = _semver(str(compat.get("minHarnessVersion", "")))
        maximum = _semver(str(compat.get("maxHarnessVersion", "")))
        if not minimum <= current <= maximum:
            reasons.append("harness version incompatible")
            checks["dependencies"] = "blocked"
    except ValueError:
        reasons.append("compat version invalid")
        checks["dependencies"] = "blocked"

    return GateResult(
        passed=not reasons,
        checks=checks,
        reasons=tuple(reasons),
        effective_tools=tuple(sorted(effective)),
        referenced_capabilities=tuple(referenced_entries),
    )
