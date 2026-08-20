# -*- coding: utf-8 -*-
"""Bosimao messaging-gateway management.

Hermes connects messaging platforms (Telegram / Discord / Feishu / WeCom / ...)
through the standalone ``hermes gateway run`` process. This module ensures the
gateway is running for THIS profile (HERMES_HOME) and restarts it after
platform config changes, so newly saved platforms actually connect.

State is derived from the profile's ``gateway.pid`` + process liveness
(psutil) - no slow ``hermes gateway status`` CLI spawn.
"""
from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

#: Resolve the extended Hermes CLI (bosimao-loop .venv) like the desktop app's
#: backend does, so gateway management runs against the same runtime.
_REPO_ROOT = Path(__file__).resolve().parent.parent
_PY = _REPO_ROOT / ".venv" / "Scripts" / "python.exe"
if not _PY.is_file():
    _PY = _REPO_ROOT / "venv" / "Scripts" / "python.exe"

_STATUS_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_STATUS_CACHE_TTL_S = 30


def _pid_file(home: str) -> Path:
    return Path(home) / "gateway.pid"


def _process_alive(pid: int) -> bool:
    try:
        import psutil

        return psutil.pid_exists(pid)
    except Exception:
        try:
            os.kill(pid, 0)  # type: ignore[attr-defined]
            return True
        except Exception:
            return False


def _platforms_enabled(home: str) -> list[str]:
    """Platforms marked enabled in config.yaml platforms.<name>.enabled."""
    try:
        import yaml

        cfg_path = os.path.join(home, "config.yaml")
        if not os.path.isfile(cfg_path):
            return []
        with open(cfg_path, encoding="utf-8") as f:
            raw = yaml.safe_load(f) or {}
        platforms = raw.get("platforms")
        if not isinstance(platforms, dict):
            return []
        return [name for name, cfg in platforms.items() if isinstance(cfg, dict) and cfg.get("enabled")]
    except Exception:
        return []


def _running_pid(home: str) -> int | None:
    """PID of this profile's gateway: prefer gateway.pid, fall back to a
    process scan for `hermes gateway run` (the pid file lags startup)."""
    pid_path = _pid_file(home)
    if pid_path.is_file():
        try:
            pid = int(pid_path.read_text(encoding="utf-8").strip().splitlines()[0])
        except Exception:
            pid = 0
        if pid > 0 and _process_alive(pid):
            return pid
    # scan: any python running `-m hermes_cli.main gateway run` with our venv
    try:
        import psutil

        py_name = str(_PY)
        for proc in psutil.process_iter(["pid", "cmdline"]):
            try:
                cmdline = proc.info["cmdline"] or []
            except Exception:
                continue
            if not cmdline:
                continue
            first = str(cmdline[0]).lower()
            # only real python processes (exclude shell wrappers)
            if not (first.endswith("python.exe") or first.endswith("pythonw.exe") or "python" in first.replace("\\", "/").split("/")[-1]):
                continue
            cl = " ".join(cmdline)
            if "hermes_cli.main" in cl and "gateway" in cl and "run" in cl:
                if not py_name or py_name.lower() in cl.lower():
                    return proc.info["pid"]
    except Exception:
        pass
    return None


def gateway_status(home: str) -> dict[str, Any]:
    """Return whether this profile's messaging gateway process is running."""
    cached = _STATUS_CACHE.get(home)
    if cached and time.monotonic() - cached[0] < _STATUS_CACHE_TTL_S:
        return cached[1]
    pid = _running_pid(home)
    result = {"ok": True, "running": pid is not None, **({"pid": pid} if pid else {})}
    _STATUS_CACHE[home] = (time.monotonic(), result)
    return result


def _launch_gateway(home: str) -> None:
    """Spawn ``hermes gateway run`` for this profile, detached."""
    env = dict(os.environ)
    env["HERMES_HOME"] = home
    camofox = os.getenv("CAMOFOX_URL")
    if camofox:
        env["CAMOFOX_URL"] = camofox
    flags = subprocess.CREATE_NO_WINDOW
    if os.name == "nt":
        flags |= subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    subprocess.Popen(
        [str(_PY), "-m", "hermes_cli.main", "gateway", "run"],
        cwd=str(_REPO_ROOT),
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        creationflags=flags,
        close_fds=True,
    )


def _stop_gateway(home: str) -> None:
    pid = _running_pid(home)
    if pid:
        try:
            import psutil

            proc = psutil.Process(pid)
            proc.terminate()
            try:
                proc.wait(timeout=15)
            except Exception:
                proc.kill()
        except Exception:
            pass


def ensure_gateway(home: str) -> dict[str, Any]:
    """Start this profile's gateway when at least one platform is enabled and
    it isn't running. Safe to call on backend boot."""
    enabled = _platforms_enabled(home)
    if not enabled:
        return {"ok": True, "started": False, "reason": "no enabled platforms"}
    if _running_pid(home):
        return {"ok": True, "started": False, "already_running": True, "platforms": enabled}
    try:
        _launch_gateway(home)
        return {"ok": True, "started": True, "platforms": enabled}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


def restart_gateway(home: str) -> dict[str, Any]:
    """Restart this profile's gateway so newly saved platform configs take
    effect. Also starts it when it was not running."""
    enabled = _platforms_enabled(home)
    try:
        _stop_gateway(home)
        time.sleep(1)
        _launch_gateway(home)
        _STATUS_CACHE.pop(home, None)
        return {"ok": True, "restarted": True, "platforms": enabled}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
