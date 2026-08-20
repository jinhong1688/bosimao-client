"""Bosimao employee knowledge base.

Each employee (Hermes profile) gets a git-versioned knowledge directory:

    <HERMES_HOME>/profiles/<employee>/knowledge/     (named employee)
    <HERMES_HOME>/knowledge/                          (default)

The knowledge base is a real git repository, so every update leaves a
revision (成长档案 / growth ledger) that can be reviewed and rolled back.
``HERMES.md`` at the git root is auto-loaded into every conversation whose
cwd is inside the knowledge base (Hermes context-file priority 1: .hermes.md /
HERMES.md walks to the git root), so 话术/产品/规则 are automatically read by
the employee during chat — no manual injection needed.

Paths are resolved strictly inside the knowledge root (directory-traversal
guarded). All functions take ``home`` (the Bosimao/HERMES root) + ``profile``
so they are pure and unit-testable without a running gateway.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

from .knowledge_snapshot import (
    SNAPSHOT_DIR_NAME,
    atomic_write_text,
    create_snapshot,
    reject_snapshot_path,
    sha256_bytes,
)

KNOWLEDGE_DIR = "knowledge"
HERMES_MD = "HERMES.md"

_GIT_IDENTITY = {
    "GIT_AUTHOR_NAME": "Bosimao",
    "GIT_AUTHOR_EMAIL": "bosimao@local",
    "GIT_COMMITTER_NAME": "Bosimao",
    "GIT_COMMITTER_EMAIL": "bosimao@local",
}

GIT_MISSING_WARNING = "历史版本功能不可用（系统未安装 git）"


def _git_available() -> bool:
    return shutil.which("git") is not None

TEMPLATE_FILES: dict[str, str] = {
    "HERMES.md": (
        "# 员工知识库\n\n"
        "你是本员工的波斯猫 AI 员工。以下知识会自动加载进你的每次对话：\n\n"
        "## 我该知道什么\n\n"
        "- 本文件是总纲，细节请阅读 knowledge/ 下的 scripts/（话术）、products/（产品）、rules/（规则）。\n"
        "- 回答客户前先对照 rules/ 里的规则，再引用 scripts/ 里的成熟话术。\n"
        "- 知识库由中控或本人维护，内容可能随时更新——以最新提交为准。\n"
    ),
    "scripts/话术.md": "# 话术库\n\n在这里维护常用话术。每条话术建议一个标题 + 适用场景。\n",
    "products/产品库.md": "# 产品库\n\n在这里维护产品信息：名称、卖点、价格、库存。\n",
    "rules/规则.md": "# 规则\n\n在这里维护必须遵守的规则：回复规范、红线、流程。\n",
    "README.md": "# 员工知识库\n\n本目录是该员工的持久知识，用 git 版本管理。\n\n- HERMES.md —— 自动加载的总纲\n- scripts/ —— 话术\n- products/ —— 产品\n- rules/ —— 规则\n",
}


def _validate_profile(profile: str) -> str:
    """Return a safe profile key; reject anything that could escape the
    knowledge root (path traversal). Only 'default' or a plain, single-segment
    alphanumeric name is accepted."""
    name = (profile or "default").strip()
    if name in ("", "default"):
        return "default"
    if any(ch in name for ch in "/\\:\x00"):
        raise ValueError("invalid profile name")
    if name in (".", "..") or not all(ch.isalnum() or ch in "-_." for ch in name):
        raise ValueError("invalid profile name")
    return name

def profile_home(home: str | Path, profile: str) -> Path:
    """The employee's HERMES_HOME: <home> for default, <home>/profiles/<name> otherwise."""
    profile = _validate_profile(profile)
    home_path = Path(home)
    name = (profile or "").strip()
    if name in ("", "default"):
        return home_path
    return home_path / "profiles" / name


def knowledge_root(home: str | Path, profile: str) -> Path:
    return profile_home(home, profile) / KNOWLEDGE_DIR


def _git(root: Path, *args: str) -> subprocess.CompletedProcess[str]:
    env = os.environ.copy()
    for key, value in _GIT_IDENTITY.items():
        env.setdefault(key, value)
    return subprocess.run(
        ["git", "-C", str(root), *args],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
    )


def _ensure_relative(root: Path, relpath: str) -> Path:
    """Resolve relpath strictly inside root; raise on traversal."""
    target = (root / relpath).resolve()
    root_resolved = root.resolve()
    if not target.is_relative_to(root_resolved):
        raise ValueError("path escapes knowledge base")
    return target


def _commit_if_changed(root: Path, message: str) -> str | None:
    status = _git(root, "status", "--porcelain").stdout.strip()
    if not status:
        return None
    _git(root, "add", "-A")
    result = _git(root, "commit", "-m", message)
    if result.returncode != 0:
        return None
    head = _git(root, "rev-parse", "HEAD").stdout.strip()
    return head or None


def init_knowledge(home: str | Path, profile: str, *, use_git: bool = True) -> dict[str, Any]:
    """Create the employee knowledge base (template files + git repo). Idempotent."""
    root = knowledge_root(home, profile)
    root.mkdir(parents=True, exist_ok=True)

    for rel, content in TEMPLATE_FILES.items():
        target = _ensure_relative(root, rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists():
            target.write_text(content, encoding="utf-8")

    head = None
    warning: str | None = None
    if use_git:
        if _git_available():
            if not (root / ".git").exists():
                _git(root, "init", "-q")
            head = _commit_if_changed(root, "初始化员工知识库")
        else:
            warning = GIT_MISSING_WARNING

    return {
        "root": str(root),
        "profile": profile,
        "files": list_knowledge_files(root),
        "head": head,
        **({"warning": warning} if warning else {}),
    }


def list_knowledge_files(root: Path) -> list[dict[str, Any]]:
    files: list[dict[str, Any]] = []
    for p in sorted(root.rglob("*")):
        if not p.is_file() or ".git" in p.parts:
            continue
        if any(part.lower() == SNAPSHOT_DIR_NAME for part in p.parts):
            continue
        files.append(
            {
                "path": p.relative_to(root).as_posix(),
                "size": p.stat().st_size,
            }
        )
    return files


def list_knowledge(home: str | Path, profile: str) -> dict[str, Any]:
    root = knowledge_root(home, profile)
    return {
        "root": str(root),
        "profile": profile,
        "exists": root.exists(),
        "is_git": _git_available() and (root / ".git").exists(),
        "files": list_knowledge_files(root) if root.exists() else [],
        **({} if _git_available() else {"warning": GIT_MISSING_WARNING}),
    }


def read_file(home: str | Path, profile: str, relpath: str) -> dict[str, Any] | None:
    root = knowledge_root(home, profile)
    reject_snapshot_path(relpath)
    target = _ensure_relative(root, relpath)
    if not target.is_file():
        return None
    return {"path": relpath, "content": target.read_text(encoding="utf-8")}


def write_file(
    home: str | Path,
    profile: str,
    relpath: str,
    content: str,
    *,
    message: str = "更新员工知识库",
    use_git: bool = True,
    session_id: str | None = None,
    task_id: str | None = None,
    grant_id: str | None = None,
) -> dict[str, Any]:
    """Write a knowledge file and commit the change (growth ledger).

    Blood-stop A: a pre-write snapshot is created first; if the snapshot
    fails the write is aborted and the file stays unchanged. The write is
    atomic (temp file + os.replace). Git behavior is unchanged: snapshots
    are excluded from the knowledge repo. Returned path/head keep the
    previous semantics; "sha256" and "snapshot" fields are additive.
    """
    root = knowledge_root(home, profile)
    root.mkdir(parents=True, exist_ok=True)
    reject_snapshot_path(relpath)
    target = _ensure_relative(root, relpath)
    if use_git and _git_available() and not (root / ".git").exists():
        _git(root, "init", "-q")
    snapshot = create_snapshot(
        root,
        relpath,
        session_id=session_id,
        task_id=task_id,
        grant_id=grant_id,
    )
    target.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_text(target, content)
    new_hash = sha256_bytes(content.encode("utf-8"))

    head: str | None = None
    warning: str | None = None
    if use_git:
        if _git_available():
            head = _commit_if_changed(root, message)
        else:
            warning = GIT_MISSING_WARNING

    return {
        "path": relpath,
        "head": head,
        "sha256": new_hash,
        "snapshot": snapshot,
        **({"warning": warning} if warning else {}),
    }


def knowledge_log(home: str | Path, profile: str, *, limit: int = 20) -> list[dict[str, Any]]:
    root = knowledge_root(home, profile)
    if not _git_available() or not (root / ".git").exists():
        return []
    result = _git(
        root,
        "log",
        "--pretty=format:%h|%an|%ad|%s",
        "--date=short",
        f"-n{int(limit)}",
    )
    entries: list[dict[str, Any]] = []
    for line in result.stdout.splitlines():
        parts = line.split("|", 3)
        if len(parts) == 4:
            entries.append(
                {"hash": parts[0], "author": parts[1], "date": parts[2], "message": parts[3]}
            )
    return entries


def set_terminal_cwd(home: str | Path, profile: str) -> dict[str, Any]:
    """Point the employee's config.yaml terminal.cwd at the knowledge base so
    HERMES.md is auto-loaded into every conversation. No-op when already set."""
    home_path = profile_home(home, profile)
    root = knowledge_root(home, profile)
    config_path = home_path / "config.yaml"

    import yaml

    config: dict[str, Any] = {}
    if config_path.exists():
        try:
            loaded = yaml.safe_load(config_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                config = loaded
        except Exception:
            config = {}

    terminal = config.get("terminal")
    if not isinstance(terminal, dict):
        terminal = {}
        config["terminal"] = terminal

    root_str = str(root)
    if terminal.get("cwd") != root_str:
        terminal["cwd"] = root_str
        config_path.parent.mkdir(parents=True, exist_ok=True)
        config_path.write_text(yaml.safe_dump(config, allow_unicode=True, sort_keys=False), encoding="utf-8")

    return {"profile": profile, "terminal_cwd": root_str, "config": str(config_path)}
