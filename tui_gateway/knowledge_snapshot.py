"""Write-before snapshots for the Bosimao knowledge base (blood-stop A).

Implements the pre-write snapshot gate approved by the architect ruling
(Harness-数据平面扩展-框架师评审裁决-2026-08-09.md, sections 3/9):
knowledge write -> pre-write snapshot success -> atomic write -> new digest
-> receipt

Reuses the backup.js contract (apps/desktop/e5-bridge/mcp-server/backup.js,
ModifyBackup) in pure Python stdlib -- no JS calls, zero new deps: original
path, pre-write SHA-256, snapshot file + metadata (created_at / original path
/ pre-write hash / session-task-grant identity nullable), restore only to
original path (traversal-guarded), post-restore digest re-computed + asserted,
snapshot failure aborts the write, quota + LRU eviction (100 / 50MB), snapshot
dir is never a knowledge/upload source (list excludes, read rejects).

HONEST SCOPE: this blood-stop protects the working copy only. It does NOT mean
Git history is protected -- snapshots are a working-copy safety net, not a
substitute for the Git revision chain (git behavior is untouched).

"""
from __future__ import annotations

import datetime as _datetime
import hashlib
import json
import os
from pathlib import Path
from typing import Any

SNAPSHOT_DIR_NAME = ".kb-snapshots"
DEFAULT_MAX_SNAPSHOTS = 100
DEFAULT_MAX_BYTES = 50 * 1024 * 1024  # 50 MB

def _ensure_relative(root: Path, relpath: str) -> Path:
    """Resolve relpath strictly inside root; raise on traversal.

    Mirrors bosimao_knowledge._ensure_relative (kept local to avoid a
    circular import: bosimao_knowledge imports this module).
    """
    target = (root / relpath).resolve()
    root_resolved = root.resolve()
    if not target.is_relative_to(root_resolved):
        raise ValueError("path escapes knowledge base")
    return target

def _normalize_rel(root: Path, target: Path) -> str:
    """Canonical posix path of target relative to resolved root (root is
    resolved first so Windows 8.3 short names never break relative_to)."""
    return target.relative_to(root.resolve()).as_posix()

def reject_snapshot_path(relpath: str) -> None:
    """Reject any path containing the snapshot directory name (contract 10)."""
    if any(part.lower() == SNAPSHOT_DIR_NAME for part in Path(relpath).parts):
        raise ValueError("path inside snapshot directory is not allowed")

def snapshot_dir(root: Path) -> Path:
    return root / SNAPSHOT_DIR_NAME

def _meta_dir(root: Path) -> Path:
    return snapshot_dir(root) / "meta"

def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()
def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())
def path_hash(path: Path) -> str:
    """SHA-256 of the absolute path, lowercased (Windows case-insensitive)."""
    return hashlib.sha256(str(path.resolve()).lower().encode("utf-8")).hexdigest()

def stamp_now() -> str:
    """Local timestamp YYYYMMDDTHHMMSS for snapshot file names."""
    return _datetime.datetime.now().strftime("%Y%m%dT%H%M%S")

def _ensure_git_exclude(root: Path) -> None:
    """Exclude the snapshot dir from the knowledge git repo (local .git only), so
    snapshots never enter `git status` / commits. Raises to fail closed.
    """
    git_dir = root / ".git"
    if not git_dir.is_dir():
        return
    exclude = git_dir / "info" / "exclude"
    entry = f"{SNAPSHOT_DIR_NAME}/"
    existing = exclude.read_text(encoding="utf-8") if exclude.exists() else ""
    if entry in existing.splitlines():
        return
    exclude.parent.mkdir(parents=True, exist_ok=True)
    text = existing.rstrip("\n")
    if text:
        text += "\n"
    exclude.write_text(text + entry + "\n", encoding="utf-8")

def _atomic_write_bytes(path: Path, data: bytes) -> None:
    """Write bytes atomically (same-dir temp file + os.replace)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.parent / (
        f".{path.name}.{os.getpid()}.{_datetime.datetime.now().timestamp()}.tmp"
    )
    try:
        with open(tmp, "wb") as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise

def atomic_write_text(path: Path, content: str) -> None:
    """Atomically write UTF-8 text (no BOM)."""
    _atomic_write_bytes(path, content.encode("utf-8"))

def create_snapshot(
    root: Path,
    relpath: str,
    *,
    session_id: str | None = None,
    task_id: str | None = None,
    grant_id: str | None = None,
    max_snapshots: int = DEFAULT_MAX_SNAPSHOTS,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> dict[str, Any]:
    """Snapshot current content before a write; raises on any failure. A missing
    source file produces a "created" snapshot with pre_hash=None.
    """
    target = _ensure_relative(root, relpath)
    rel = _normalize_rel(root, target)
    if target.exists() and not target.is_file():
        raise ValueError("snapshot source is not a regular file")
    created = not target.exists()
    pre_hash: str | None = None
    data = b""
    if not created:
        data = target.read_bytes()
        pre_hash = sha256_bytes(data)

    _ensure_git_exclude(root)
    snapshot_dir(root).mkdir(parents=True, exist_ok=True)
    _meta_dir(root).mkdir(parents=True, exist_ok=True)

    prefix = path_hash(target)
    version = len(list(snapshot_dir(root).glob(f"{prefix}.*.snap"))) + 1
    name = f"{prefix}.{stamp_now()}.v{version}.snap"
    snap_file = snapshot_dir(root) / name
    meta: dict[str, Any] = {
        "snapshot_id": name,
        "original_path": rel,
        "absolute_path": str(target.resolve()),
        "pre_hash": pre_hash,
        "created": created,
        "created_at": _datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "version": version,
        "size": len(data),
        "session_id": session_id,
        "task_id": task_id,
        "grant_id": grant_id,
    }
    snap_file.write_bytes(data)
    try:
        (_meta_dir(root) / f"{name}.json").write_text(
            json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    except OSError:
        snap_file.unlink(missing_ok=True)
        raise
    evict(root, max_snapshots=max_snapshots, max_bytes=max_bytes)
    return meta

def list_snapshots(root: Path) -> list[dict[str, Any]]:
    """List snapshots newest-first; corrupt metadata is skipped."""
    mdir = _meta_dir(root)
    entries: list[dict[str, Any]] = []
    if not mdir.is_dir():
        return entries
    for meta_file in sorted(mdir.glob("*.json"), reverse=True):
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            snap = snapshot_dir(root) / meta["snapshot_id"]
            meta["snapshot_file"] = str(snap)
            meta["size"] = snap.stat().st_size if snap.exists() else 0
            entries.append(meta)
        except (OSError, KeyError, TypeError, ValueError):
            continue
    entries.sort(key=lambda snap: snap["created_at"], reverse=True)
    return entries

def evict(
    root: Path,
    *,
    max_snapshots: int = DEFAULT_MAX_SNAPSHOTS,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> int:
    """LRU eviction by mtime: keep at most max_snapshots and max_bytes.

    Returns total snapshot bytes after eviction (contract 9, testable).
    """
    sdir = snapshot_dir(root)
    files: list[dict[str, Any]] = []
    if sdir.is_dir():
        for p in sdir.iterdir():
            if not (p.is_file() and p.suffix == ".snap"):
                continue
            try:
                st = p.stat()
            except OSError:
                continue
            files.append({"path": p, "size": st.st_size, "mtime": st.st_mtime})
    files.sort(key=lambda item: item["mtime"])
    total = sum(item["size"] for item in files)
    count = len(files)
    for item in files:
        if count <= max_snapshots and total <= max_bytes:
            break
        try:
            item["path"].unlink(missing_ok=True)
            (_meta_dir(root) / f"{item['path'].name}.json").unlink(missing_ok=True)
            total -= item["size"]
            count -= 1
        except OSError:
            continue
    return total

def restore_snapshot(
    root: Path,
    snapshot_id: str,
    *,
    max_snapshots: int = DEFAULT_MAX_SNAPSHOTS,
    max_bytes: int = DEFAULT_MAX_BYTES,
) -> dict[str, Any]:
    """Restore a snapshot back to its original path (contracts 6/7): plain-file
    snapshot_id; traversal-guarded + path-hash-bound target; current content
    snapshotted first; post-restore digest re-computed + asserted; created
    snapshot (pre_hash=None) restores to "file absent".
    """
    if (
        not snapshot_id
        or "/" in snapshot_id
        or "\\" in snapshot_id
        or snapshot_id in (".", "..")
    ):
        raise ValueError("invalid snapshot id")
    sdir = snapshot_dir(root)
    snap_file = sdir / snapshot_id
    meta_file = _meta_dir(root) / f"{snapshot_id}.json"
    if not snap_file.is_file() or not meta_file.is_file():
        raise ValueError(f"snapshot not found: {snapshot_id}")
    try:
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError("snapshot metadata is corrupt") from exc

    target = _ensure_relative(root, str(meta.get("original_path") or ""))
    if path_hash(target) != snapshot_id.split(".", 1)[0]:
        raise ValueError("snapshot does not belong to the original path")

    backup: dict[str, Any] | None = None
    if target.exists():
        backup = create_snapshot(
            root,
            _normalize_rel(root, target),
            session_id=meta.get("session_id"),
            task_id=meta.get("task_id"),
            grant_id=meta.get("grant_id"),
            max_snapshots=max_snapshots,
            max_bytes=max_bytes,
        )

    if bool(meta.get("created")):
        if target.exists():
            if target.is_dir():
                raise ValueError("cannot restore a created snapshot over a directory")
            target.unlink()
        if target.exists():
            raise AssertionError("restore verification failed: created file still exists")
        return {
            "ok": True,
            "snapshot_id": snapshot_id,
            "original_path": meta.get("original_path"),
            "pre_hash": None,
            "created": True,
            "restored_hash": None,
            "backup_snapshot": backup,
        }

    _atomic_write_bytes(target, snap_file.read_bytes())
    restored_hash = sha256_file(target)
    if restored_hash != meta.get("pre_hash"):
        raise AssertionError("restore verification failed: digest mismatch after restore")
    return {
        "ok": True,
        "snapshot_id": snapshot_id,
        "original_path": meta.get("original_path"),
        "pre_hash": meta.get("pre_hash"),
        "created": False,
        "restored_hash": restored_hash,
        "backup_snapshot": backup,
    }
