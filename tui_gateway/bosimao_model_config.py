# -*- coding: utf-8 -*-
"""Bosimao customer-facing model configuration helpers.

Reads/writes the *main* HERMES_HOME model + providers config so a customer can
configure their own API key / base_url once and every employee worker inherits
it (the employee spawn path copies provider config via
bosimao_employees._write_provider_config).

Security rules:
- get never returns an API key in the clear; only the key_env NAME and a
  has-configured boolean.
- set treats an empty/absent api_key as "keep existing key" (no overwrite),
  so the frontend round-trips a redacted form.
- test uses the key only in-memory for a minimal chat request; it never
  writes or logs the key.
"""
from __future__ import annotations

import os
from typing import Any

try:
    import yaml
except Exception:  # pragma: no cover - hermes runtime dep
    yaml = None  # type: ignore[assignment]

#: Default key-env names for well-known providers. Unknown providers get
#: <PROVIDER_UPPER>_API_KEY.
DEFAULT_KEY_ENV = {
    "deepseek": "DEEPSEEK_API_KEY",
    "openai": "OPENAI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "qwen": "DASHSCOPE_API_KEY",
    "ollama": "OLLAMA_API_KEY",
    "custom": "BOSIMAO_CUSTOM_API_KEY",
}

#: Default base urls for well-known providers (OpenAI-compatible chat endpoint).
DEFAULT_BASE_URL = {
    "deepseek": "https://api.deepseek.com/v1",
    "openai": "https://api.openai.com/v1",
    "qwen": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "ollama": "http://127.0.0.1:11434/v1",
}

_PROVIDERS_ALLOWED_KEYS = ("api", "api_mode", "key_env", "models", "base_url", "reasoning", "label")


def _mask(value: str | None) -> str:
    if not value:
        return ""
    if len(value) <= 4:
        return "*" * len(value)
    return value[:4] + "*" * (len(value) - 4)


def _read_env_key(home: str, key_env: str) -> str | None:
    env_path = os.path.join(home, ".env")
    if not os.path.isfile(env_path):
        return None
    try:
        with open(env_path, encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, _, v = line.partition("=")
                    if k.strip() == key_env:
                        return v.strip()
    except OSError:
        return None
    return None


def _load_config(home: str) -> dict[str, Any]:
    config_path = os.path.join(home, "config.yaml")
    if not os.path.isfile(config_path):
        return {}
    try:
        with open(config_path, encoding="utf-8") as handle:
            raw = yaml.safe_load(handle) or {}
        return raw if isinstance(raw, dict) else {}
    except Exception:
        return {}


def get_model_config(home: str) -> dict[str, Any]:
    """Return a redacted model config: provider list, active model, key status.

    Never returns API keys in the clear.
    """
    raw = _load_config(home)
    model = raw.get("model") if isinstance(raw.get("model"), dict) else {}
    providers = raw.get("providers") if isinstance(raw.get("providers"), dict) else {}

    active_provider = str(model.get("provider") or "").strip()
    active_default = str(model.get("default") or "").strip()

    provider_summaries: list[dict[str, Any]] = []
    for name, spec in (providers or {}).items():
        if not isinstance(spec, dict):
            continue
        key_env = str(spec.get("key_env") or "").strip() or DEFAULT_KEY_ENV.get(str(name).lower(), "")
        has_key = bool(key_env and _read_env_key(home, key_env))
        summary: dict[str, Any] = {
            "name": str(name),
            "label": str(spec.get("label") or str(name)),
            "base_url": str(spec.get("api") or spec.get("base_url") or ""),
            "api_mode": str(spec.get("api_mode") or ""),
            "key_env": key_env,
            "hasApiKey": has_key,
            "apiKeyMasked": _mask(_read_env_key(home, key_env)) if has_key else "",
        }
        provider_summaries.append(summary)

    return {
        "model": {"default": active_default, "provider": active_provider},
        "providers": provider_summaries,
        "keyConfigured": bool(active_provider and provider_summaries),
    }


def set_model_config(home: str, params: dict[str, Any]) -> dict[str, Any]:
    """Update model + providers in the main HERMES_HOME config.yaml.

    params: provider (str), model (str), base_url (str, optional),
    api_mode (str, optional), api_key (str, optional - empty keeps existing).
    """
    provider = str(params.get("provider") or "").strip()
    model = str(params.get("model") or "").strip()
    if not provider or not model:
        raise ValueError("provider and model are required")

    raw = _load_config(home)
    raw.setdefault("model", {})
    raw.setdefault("providers", {})

    key_env = DEFAULT_KEY_ENV.get(provider.lower(), provider.upper() + "_API_KEY")
    base_url = str(params.get("base_url") or "").strip() or DEFAULT_BASE_URL.get(provider.lower(), "")

    spec: dict[str, Any] = {"api": base_url, "key_env": key_env}
    api_mode = str(params.get("api_mode") or "").strip()
    if api_mode:
        spec["api_mode"] = api_mode
    existing = raw["providers"].get(provider)
    if isinstance(existing, dict):
        for k in _PROVIDERS_ALLOWED_KEYS:
            if k not in spec and existing.get(k) is not None:
                spec[k] = existing[k]
    raw["providers"][provider] = spec
    raw["model"]["provider"] = provider
    raw["model"]["default"] = model

    os.makedirs(home, exist_ok=True)
    with open(os.path.join(home, "config.yaml"), "w", encoding="utf-8") as handle:
        yaml.safe_dump(raw, handle, sort_keys=False, allow_unicode=True)

    api_key = str(params.get("api_key") or "").strip()
    key_changed = False
    if api_key:
        env_path = os.path.join(home, ".env")
        lines: list[str] = []
        if os.path.isfile(env_path):
            try:
                with open(env_path, encoding="utf-8") as handle:
                    lines = handle.read().splitlines()
            except OSError:
                lines = []
        kept: list[str] = []
        for line in lines:
            k, _, _v = line.partition("=")
            if k.strip() != key_env:
                kept.append(line)
        kept.append(key_env + "=" + api_key)
        with open(env_path, "w", encoding="utf-8") as handle:
            handle.write("\n".join(kept) + "\n")
        key_changed = True

    return {
        "provider": provider,
        "model": model,
        "base_url": base_url,
        "keyEnv": key_env,
        "keyChanged": key_changed,
        "hasApiKey": bool(_read_env_key(home, key_env)),
    }


def probe_model_connection(home: str, params: dict[str, Any]) -> dict[str, Any]:
    """Fire a minimal chat request against the provider and report success.

    Uses the supplied api_key when present, otherwise the one already stored in
    the home .env (key_env). Never writes or logs the key.
    """
    provider = str(params.get("provider") or "").strip()
    model = str(params.get("model") or "").strip()
    if not provider or not model:
        raise ValueError("provider and model are required")

    key_env = DEFAULT_KEY_ENV.get(provider.lower(), provider.upper() + "_API_KEY")
    api_key = str(params.get("api_key") or "").strip() or _read_env_key(home, key_env) or ""
    base_url = str(params.get("base_url") or "").strip() or DEFAULT_BASE_URL.get(provider.lower(), "")

    if not base_url:
        raise ValueError("base_url is required for this provider")

    endpoint = base_url.rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json"}
    if not (provider.lower() == "ollama" and not api_key):
        headers["Authorization"] = "Bearer " + api_key

    payload = {
        "model": model,
        "messages": [{"role": "user", "content": "ping"}],
        "max_tokens": 1,
    }

    import httpx

    try:
        resp = httpx.post(endpoint, json=payload, headers=headers, timeout=15.0)
    except Exception as exc:  # network / TLS / connect errors
        return {"ok": False, "error": "连接失败: " + type(exc).__name__ + ": " + str(exc)}

    if resp.status_code == 200:
        try:
            data = resp.json()
            return {"ok": True, "status": 200, "model": data.get("model") or model}
        except Exception:
            return {"ok": True, "status": 200, "model": model}
    detail = ""
    try:
        body = resp.json()
        detail = str(body.get("error") or body)[:200]
    except Exception:
        detail = resp.text[:200]
    return {"ok": False, "status": resp.status_code, "error": detail}
