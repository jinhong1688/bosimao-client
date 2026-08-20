# -*- coding: utf-8 -*-
"""Bosimao fingerprint-browser service: per-shop isolated sessions via camofox.

Each customer shop gets its own Camoufox browser session (userId = shop_id) so
store logins, cookies and fingerprints are fully isolated and persistent - the
anti-detection, anti-association foundation for agents operating customer shops
(Pinduoduo / Taobao / 1688 seller backends etc.).
"""
from __future__ import annotations

import os
import subprocess
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import requests

#: camofox REST server (fingerprint browser engine). Defaults match the
#: bundled service at services/camofox-browser (server.js -> :9377).
CAMOFOX_URL = os.getenv("CAMOFOX_URL", "http://localhost:9377").rstrip("/")
_CAMOFOX_SERVICE_DIR = Path(__file__).resolve().parent.parent / "services" / "camofox-browser"
_CAMOFOX_START_TIMEOUT_S = 45
_CAMOFOX_HTTP_TIMEOUT = 60


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _req(method: str, path: str, body: dict | None = None, timeout: float = _CAMOFOX_HTTP_TIMEOUT, raw: bool = False) -> Any:
    """Call camofox REST API. Returns parsed JSON, or raw bytes when raw=True
    (screenshot endpoint serves image/png directly despite its OpenAPI schema)."""
    url = CAMOFOX_URL + path
    try:
        if method == "GET":
            r = requests.get(url, params=body, timeout=timeout)
        elif method == "DELETE":
            r = requests.delete(url, timeout=timeout)
        else:
            r = requests.post(url, json=body or {}, timeout=timeout)
    except requests.RequestException as exc:
        raise RuntimeError("指纹浏览器服务不可达: " + str(exc)) from exc
    if r.status_code >= 400:
        detail = ""
        try:
            detail = r.json().get("error") or r.text[:200]
        except Exception:
            detail = r.text[:200]
        raise RuntimeError(f"指纹浏览器请求失败 ({r.status_code}): {detail}")
    if raw:
        return r.content
    return r.json() if r.content else {}


def ensure_camofox() -> dict:
    """Make sure the camofox fingerprint-browser service is running (port 9377).

    Spawns the bundled Node server when the health probe fails. Safe to call on
    every backend boot; it is a no-op when the service is already up.
    """
    try:
        health = _req("GET", "/health", timeout=5)
        if health.get("ok") and health.get("browserRunning"):
            return {"ok": True, "url": CAMOFOX_URL, "already_running": True, "engine": health.get("engine")}
        return {"ok": True, "url": CAMOFOX_URL, "already_running": True}
    except RuntimeError:
        pass

    if not (_CAMOFOX_SERVICE_DIR / "server.js").is_file():
        return {
            "ok": False,
            "error": "camofox 服务缺失: " + str(_CAMOFOX_SERVICE_DIR),
            "url": CAMOFOX_URL,
        }

    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    try:
        subprocess.Popen(
            ["node", "server.js"],
            cwd=str(_CAMOFOX_SERVICE_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
            close_fds=True,
        )
    except Exception as exc:  # pragma: no cover - spawn failure
        return {"ok": False, "error": "启动指纹浏览器服务失败: " + str(exc)}

    deadline = time.monotonic() + _CAMOFOX_START_TIMEOUT_S
    while time.monotonic() < deadline:
        time.sleep(2)
        try:
            health = _req("GET", "/health", timeout=5)
            if health.get("ok"):
                return {"ok": True, "url": CAMOFOX_URL, "already_running": False, "engine": health.get("engine")}
        except RuntimeError:
            continue
    return {"ok": False, "error": "指纹浏览器服务启动超时"}


# ---------------------------------------------------------------------------
# Per-shop session store (config.yaml -> bosimao.browser_shops)
# ---------------------------------------------------------------------------
def _load_shops(home: str) -> dict[str, dict[str, Any]]:
    try:
        import yaml
        with open(os.path.join(home, "config.yaml"), encoding="utf-8") as f:
            raw = yaml.safe_load(f) or {}
        shops = (raw.get("bosimao") or {}).get("browser_shops")
        return shops if isinstance(shops, dict) else {}
    except Exception:
        return {}


def _save_shops(home: str, shops: dict[str, dict[str, Any]]) -> None:
    import yaml
    cfg_path = os.path.join(home, "config.yaml")
    raw = {}
    if os.path.isfile(cfg_path):
        with open(cfg_path, encoding="utf-8") as f:
            raw = yaml.safe_load(f) or {}
    raw.setdefault("bosimao", {})["browser_shops"] = shops
    os.makedirs(home, exist_ok=True)
    with open(cfg_path, "w", encoding="utf-8") as f:
        yaml.safe_dump(raw, f, sort_keys=False, allow_unicode=True)


def _require_shop(home: str, shop_id: str) -> dict[str, Any]:
    shop = _load_shops(home).get(shop_id)
    if not shop:
        raise ValueError("店铺会话不存在: " + str(shop_id))
    return shop


# ---------------------------------------------------------------------------
# RPC handlers (registered in server.py as bosimao.browser.*)
# ---------------------------------------------------------------------------
def browser_session_create(home: str, params: dict[str, Any]) -> dict[str, Any]:
    """Create an isolated fingerprint-browser session for one shop."""
    ensure_camofox()
    name = str(params.get("name") or "").strip()
    shop_id = str(params.get("shop_id") or "").strip() or name or ("shop-" + uuid.uuid4().hex[:8])
    url = str(params.get("url") or "").strip()
    tab = _req("POST", "/tabs", {"userId": shop_id, "sessionKey": "main", "url": url})
    shops = _load_shops(home)
    shops[shop_id] = {
        "name": name or shop_id,
        "tab_id": tab.get("tabId", ""),
        "created_at": _now(),
    }
    _save_shops(home, shops)
    return {"ok": True, "shop_id": shop_id, "name": shops[shop_id]["name"], "tab_id": shops[shop_id]["tab_id"]}


def browser_session_list(home: str, params: dict[str, Any]) -> dict[str, Any]:
    shops = _load_shops(home)
    items = []
    for shop_id, shop in shops.items():
        items.append(
            {
                "shop_id": shop_id,
                "name": shop.get("name", shop_id),
                "tab_id": shop.get("tab_id", ""),
                "created_at": shop.get("created_at", ""),
            }
        )
    return {"ok": True, "shops": items}


def browser_session_remove(home: str, params: dict[str, Any]) -> dict[str, Any]:
    shop_id = str(params.get("shop_id") or "").strip()
    shops = _load_shops(home)
    shop = shops.pop(shop_id, None)
    if not shop:
        return {"ok": False, "error": "店铺会话不存在"}
    _save_shops(home, shops)
    try:
        if shop.get("tab_id"):
            _req("DELETE", "/tabs/" + shop["tab_id"], timeout=10)
    except RuntimeError:
        pass
    return {"ok": True, "shop_id": shop_id}


def browser_navigate(home: str, params: dict[str, Any]) -> dict[str, Any]:
    shop_id = str(params.get("shop_id") or "").strip()
    url = str(params.get("url") or "").strip()
    if not url:
        raise ValueError("url 必填")
    shop = _require_shop(home, shop_id)
    _req("POST", "/tabs/" + shop["tab_id"] + "/navigate", {"userId": shop_id, "url": url, "sessionKey": "main"})
    return {"ok": True, "shop_id": shop_id, "url": url}


def browser_snapshot(home: str, params: dict[str, Any]) -> dict[str, Any]:
    shop_id = str(params.get("shop_id") or "").strip()
    shop = _require_shop(home, shop_id)
    data = _req("GET", "/tabs/" + shop["tab_id"] + "/snapshot", {"userId": shop_id, "format": "text"})
    return {
        "ok": True,
        "shop_id": shop_id,
        "url": data.get("url", ""),
        "snapshot": data.get("snapshot", ""),
        "refs_count": data.get("refsCount", 0),
    }


def browser_screenshot(home: str, params: dict[str, Any]) -> dict[str, Any]:
    shop_id = str(params.get("shop_id") or "").strip()
    shop = _require_shop(home, shop_id)
    png = _req("GET", "/tabs/" + shop["tab_id"] + "/screenshot", {"userId": shop_id}, raw=True)
    if not png:
        return {"ok": False, "shop_id": shop_id, "error": "截图为空"}
    import base64
    return {"ok": True, "shop_id": shop_id, "screenshot_base64": base64.b64encode(png).decode("ascii")}


def browser_cookies_import(home: str, params: dict[str, Any]) -> dict[str, Any]:
    """Import cookies into a shop session (e.g. exported from the shop owner's
    own browser). cookies = [{name, value, domain, ...}]."""
    shop_id = str(params.get("shop_id") or "").strip()
    cookies = params.get("cookies")
    if not isinstance(cookies, list) or not cookies:
        raise ValueError("cookies 必填（数组）")
    _require_shop(home, shop_id)
    _req("POST", "/sessions/" + shop_id + "/cookies", {"cookies": cookies})
    return {"ok": True, "shop_id": shop_id, "imported": len(cookies)}
