"""Employee capability asset library (Contract §19.5).

Expert/domain content is distilled ONCE into this machine-readable library.
Employee Bundles are lightweight reference lists (``capabilities``) that
point at library entries; the runtime loads only the referenced capability
on demand. The install gate rejects references that do not exist, whose
version does not match, or whose owner is not the requesting Bundle
(unique-ownership rule: every capability has exactly one owner).
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

LIBRARY_SCHEMA_VERSION = 1
SHARED_OWNER = "shared"

_DEFAULT_LIBRARY_ROOT = Path(__file__).resolve().parent / "capability_library"


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _canonical_json(value: Any) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def _entry_safe(entry: str) -> bool:
    """An entry must be a plain relative directory inside the library."""
    candidate = Path(entry)
    return (
        bool(entry)
        and not entry.startswith(("/", "\\"))
        and not candidate.is_absolute()
        and ".." not in candidate.parts
        and "\\" not in entry
    )


def _scan_files(root: Path, entry: str) -> list[dict[str, Any]]:
    """List every file under ``entry`` with bytes and sha256 (sorted paths)."""
    if not _entry_safe(entry):
        return []
    base = (root / entry).resolve()
    if not base.is_dir():
        return []
    results: list[dict[str, Any]] = []
    for path in sorted(base.rglob("*")):
        if path.is_file():
            data = path.read_bytes()
            results.append({
                "path": path.relative_to(root).as_posix(),
                "bytes": len(data),
                "sha256": _sha256(data),
            })
    return results


def build_library(library_root: str | Path | None = None) -> dict[str, Any]:
    """Scan the capability library directory into a digest-bound index.

    Each capability lives under ``capabilities/<id>/capability.json`` and
    declares ``entry`` (a relative directory inside the capability folder).
    The index records every file of every entry so tampering is detectable.
    """
    root = Path(library_root) if library_root is not None else _DEFAULT_LIBRARY_ROOT
    capabilities: dict[str, dict[str, Any]] = {}
    caps_dir = root / "capabilities"
    if caps_dir.is_dir():
        for folder in sorted(caps_dir.iterdir()):
            meta_path = folder / "capability.json"
            if not meta_path.is_file():
                continue
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if not isinstance(meta, dict) or not meta.get("id") or not meta.get("version"):
                continue
            entry = str(meta.get("entry") or "")
            files = _scan_files(folder, entry) if entry else []
            owner = str(meta.get("owner") or "")
            capabilities[str(meta["id"])] = {
                "id": str(meta["id"]),
                "version": str(meta["version"]),
                "name": str(meta.get("name") or ""),
                "owner": owner,
                "scope": str(meta.get("scope") or ""),
                "tags": sorted(str(tag) for tag in (meta.get("tags") or [])),
                "entry": entry,
                "files": files,
            }
    library: dict[str, Any] = {
        "schemaVersion": LIBRARY_SCHEMA_VERSION,
        "capabilities": capabilities,
        "uniqueOwnership": True,
        "sharedOwner": SHARED_OWNER,
    }
    library["librarySha256"] = _sha256(_canonical_json(library))
    return library


def validate_bundle_capabilities(
    bundle: dict[str, Any],
    library: dict[str, Any],
) -> tuple[list[str], list[str]]:
    """Validate Bundle capability references against the library.

    Returns ``(errors, referenced_entries)``. Rules:
    - every reference must exist in the library with a matching version;
    - the capability owner must be ``shared`` or the Bundle itself
      (unique ownership; cross-role references are routed, not copied).
    """
    errors: list[str] = []
    entries: list[str] = []
    references = bundle.get("capabilities")
    if references is None:
        return errors, entries
    if not isinstance(references, list):
        return ["capabilities must be an array"], entries
    capabilities = library.get("capabilities") or {}
    bundle_id = str(bundle.get("bundleId") or "")
    for ref in references:
        if not isinstance(ref, dict):
            errors.append("capability reference invalid")
            continue
        capability_id = str(ref.get("id") or "")
        version = str(ref.get("version") or "")
        entry = capabilities.get(capability_id)
        if entry is None:
            errors.append(f"capability unavailable: {capability_id}")
            continue
        if version != entry["version"]:
            errors.append(f"capability version mismatch: {capability_id}")
            continue
        owner = entry["owner"]
        if owner != SHARED_OWNER and owner != bundle_id:
            errors.append(f"capability owner mismatch: {capability_id}")
            continue
        if not _entry_safe(str(entry["entry"])):
            errors.append(f"capability entry invalid: {capability_id}")
            continue
        if entry["entry"]:
            entries.append(f"capabilities/{capability_id}/{entry['entry']}")
    return errors, entries
