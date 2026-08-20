# -*- coding: utf-8 -*-
"""Bosimao customer-facing platform integrations (飞书/微信/企业微信/钉钉/Telegram/Discord).

Reads/writes the main HERMES_HOME ``config.yaml`` ``platforms`` section (non
secret flags like enabled) plus ``.env`` for the credential fields, reusing the
exact env names Hermes gateway platforms consume (FEISHU_APP_ID, ...).

Security:
- get never returns secret values; each secret field is reported as
  hasValue + masked preview.
- set only writes fields explicitly provided with a non-empty value.
- test uses credentials in-memory only (real API probe for feishu/telegram,
  completeness check for the rest); never logs secrets.
"""
from __future__ import annotations

import os
from typing import Any

try:
    import yaml
except Exception:  # pragma: no cover - hermes runtime dep
    yaml = None  # type: ignore[assignment]

#: platform_id -> definition. ``config_key`` is the key under config.yaml
#: ``platforms``; ``fields`` are .env credential names with metadata.
PLATFORMS: dict[str, dict[str, Any]] = {
    "feishu": {
        "label": "飞书",
        "config_key": "feishu",
        "fields": [
            {"key": "FEISHU_APP_ID", "label": "App ID", "secret": False, "optional": False},
            {"key": "FEISHU_APP_SECRET", "label": "App Secret", "secret": True, "optional": False},
            {"key": "FEISHU_VERIFICATION_TOKEN", "label": "Verification Token", "secret": True, "optional": True},
            {"key": "FEISHU_ENCRYPT_KEY", "label": "Encrypt Key", "secret": True, "optional": True},
        ],
        "probe": "feishu",
    },
    "weixin": {
        "label": "微信公众号",
        "config_key": "weixin",
        "fields": [
            {"key": "WEIXIN_ACCOUNT_ID", "label": "账号 ID", "secret": False, "optional": False},
            {"key": "WEIXIN_TOKEN", "label": "Token", "secret": True, "optional": False},
        ],
        "probe": "completeness",
    },
    "wecom": {
        "label": "企业微信",
        "config_key": "wecom",
        "fields": [
            {"key": "WECOM_CALLBACK_CORP_ID", "label": "企业 ID（CorpID）", "secret": False, "optional": False},
            {"key": "WECOM_CALLBACK_CORP_SECRET", "label": "应用 Secret", "secret": True, "optional": False},
            {"key": "WECOM_CALLBACK_AGENT_ID", "label": "应用 AgentId", "secret": False, "optional": False},
            {"key": "WECOM_CALLBACK_TOKEN", "label": "回调 Token", "secret": True, "optional": True},
            {"key": "WECOM_CALLBACK_ENCODING_AES_KEY", "label": "回调 EncodingAESKey", "secret": True, "optional": True},
        ],
        "probe": "completeness",
    },
    "dingtalk": {
        "label": "钉钉",
        "config_key": "dingtalk",
        "fields": [
            {"key": "DINGTALK_CLIENT_ID", "label": "Client ID（AppKey）", "secret": False, "optional": False},
            {"key": "DINGTALK_CLIENT_SECRET", "label": "Client Secret（AppSecret）", "secret": True, "optional": False},
        ],
        "probe": "completeness",
    },
    "telegram": {
        "label": "Telegram",
        "config_key": "telegram",
        "fields": [
            {"key": "TELEGRAM_BOT_TOKEN", "label": "Bot Token", "secret": True, "optional": False},
        ],
        "probe": "telegram",
    },
    "discord": {
        "label": "Discord",
        "config_key": "discord",
        "fields": [
            {"key": "DISCORD_BOT_TOKEN", "label": "Bot Token", "secret": True, "optional": False},
        ],
        "probe": "completeness",
    },
    "slack": {
        "label": "Slack",
        "config_key": "slack",
        "fields": [
            {"key": "SLACK_BOT_TOKEN", "label": "Bot Token（xoxb-）", "secret": True, "optional": False},
            {"key": "SLACK_APP_TOKEN", "label": "App Token（xapp-，可选）", "secret": True, "optional": True},
        ],
        "probe": "completeness",
    },
    "whatsapp": {
        "label": "WhatsApp",
        "config_key": "whatsapp",
        "fields": [
            {"key": "WHATSAPP_ENABLED", "label": "是否启用（true/false）", "secret": False, "optional": False},
        ],
        "probe": "completeness",
    },
    "matrix": {
        "label": "Matrix",
        "config_key": "matrix",
        "fields": [
            {"key": "MATRIX_HOMESERVER", "label": "Homeserver 地址", "secret": False, "optional": False},
            {"key": "MATRIX_ACCESS_TOKEN", "label": "Access Token", "secret": True, "optional": False},
        ],
        "probe": "completeness",
    },
    "email": {
        "label": "邮箱（Email）",
        "config_key": "email",
        "fields": [
            {"key": "EMAIL_ADDRESS", "label": "邮箱地址", "secret": False, "optional": False},
            {"key": "EMAIL_PASSWORD", "label": "邮箱密码/授权码", "secret": True, "optional": False},
            {"key": "EMAIL_SMTP_HOST", "label": "SMTP 服务器（可选）", "secret": False, "optional": True},
        ],
        "probe": "completeness",
    },
    "sms": {
        "label": "短信（Twilio）",
        "config_key": "sms",
        "fields": [
            {"key": "TWILIO_ACCOUNT_SID", "label": "Account SID", "secret": False, "optional": False},
            {"key": "TWILIO_AUTH_TOKEN", "label": "Auth Token", "secret": True, "optional": False},
            {"key": "TWILIO_PHONE_NUMBER", "label": "号码", "secret": False, "optional": False},
        ],
        "probe": "completeness",
    },
    "mattermost": {
        "label": "Mattermost",
        "config_key": "mattermost",
        "fields": [
            {"key": "MATTERMOST_URL", "label": "服务器地址", "secret": False, "optional": False},
            {"key": "MATTERMOST_TOKEN", "label": "Token", "secret": True, "optional": False},
        ],
        "probe": "completeness",
    },
    "teams": {
        "label": "Microsoft Teams",
        "config_key": "teams",
        "fields": [
            {"key": "TEAMS_CLIENT_ID", "label": "Client ID", "secret": False, "optional": False},
            {"key": "TEAMS_CLIENT_SECRET", "label": "Client Secret", "secret": True, "optional": False},
            {"key": "TEAMS_TENANT_ID", "label": "Tenant ID", "secret": False, "optional": False},
        ],
        "probe": "completeness",
    },
    "google_chat": {
        "label": "Google Chat",
        "config_key": "google_chat",
        "fields": [
            {"key": "GOOGLE_CHAT_SERVICE_ACCOUNT_JSON", "label": "服务账号 JSON（路径）", "secret": True, "optional": False},
        ],
        "probe": "completeness",
    },
    "line": {
        "label": "LINE",
        "config_key": "line",
        "fields": [
            {"key": "LINE_CHANNEL_ACCESS_TOKEN", "label": "Channel Access Token", "secret": True, "optional": False},
            {"key": "LINE_CHANNEL_SECRET", "label": "Channel Secret", "secret": True, "optional": False},
        ],
        "probe": "completeness",
    },
    "qqbot": {
        "label": "QQ 机器人",
        "config_key": "qqbot",
        "fields": [
            {"key": "QQ_APP_ID", "label": "App ID", "secret": False, "optional": False},
            {"key": "QQ_APP_SECRET", "label": "App Secret", "secret": True, "optional": False},
        ],
        "probe": "completeness",
    },
    "wecom_callback": {
        "label": "企业微信（回调）",
        "config_key": "wecom_callback",
        "fields": [
            {"key": "WECOM_CALLBACK_CORP_ID", "label": "企业 ID（CorpID）", "secret": False, "optional": False},
            {"key": "WECOM_CALLBACK_CORP_SECRET", "label": "应用 Secret", "secret": True, "optional": False},
            {"key": "WECOM_CALLBACK_AGENT_ID", "label": "应用 AgentId", "secret": False, "optional": False},
        ],
        "probe": "completeness",
    },
}


def _mask(value: str | None) -> str:
    if not value:
        return ""
    if len(value) <= 4:
        return "*" * len(value)
    return value[:4] + "*" * (len(value) - 4)


def _read_env(home: str, key: str) -> str | None:
    env_path = os.path.join(home, ".env")
    if not os.path.isfile(env_path):
        return None
    try:
        with open(env_path, encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, _, v = line.partition("=")
                    if k.strip() == key:
                        return v.strip()
    except OSError:
        return None
    return None


def _write_env(home: str, updates: dict[str, str]) -> None:
    env_path = os.path.join(home, ".env")
    lines: list[str] = []
    if os.path.isfile(env_path):
        try:
            with open(env_path, encoding="utf-8") as handle:
                lines = handle.read().splitlines()
        except OSError:
            lines = []
    keys = set(updates)
    kept = [line for line in lines if line and not line.startswith("#") and "=" in line and line.partition("=")[0].strip() not in keys]
    for k, v in updates.items():
        kept.append(k + "=" + v)
    os.makedirs(home, exist_ok=True)
    with open(env_path, "w", encoding="utf-8") as handle:
        handle.write("\n".join(kept) + "\n")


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


def get_integrations(home: str) -> dict[str, Any]:
    """Redacted platform status list: configured fields, enabled flag."""
    raw = _load_config(home)
    platforms_cfg = raw.get("platforms") if isinstance(raw.get("platforms"), dict) else {}

    results: list[dict[str, Any]] = []
    for pid, spec in PLATFORMS.items():
        cfg = platforms_cfg.get(spec["config_key"])
        enabled = bool(isinstance(cfg, dict) and cfg.get("enabled", False))
        fields_out = []
        missing_required = []
        for field in spec["fields"]:
            value = _read_env(home, field["key"])
            has = value is not None and value != ""
            if field["secret"]:
                shown = _mask(value) if has else ""
            else:
                shown = value if has else ""
            fields_out.append(
                {
                    "key": field["key"],
                    "label": field["label"],
                    "secret": field["secret"],
                    "optional": field["optional"],
                    "hasValue": has,
                    "value": shown if not field["secret"] else "",
                    "masked": shown if field["secret"] else "",
                }
            )
            if not has and not field["optional"]:
                missing_required.append(field["label"])
        results.append(
            {
                "platform": pid,
                "label": spec["label"],
                "enabled": enabled,
                "configured": not missing_required,
                "missingRequired": missing_required,
                "fields": fields_out,
            }
        )
    return {"platforms": results}


def set_integration(home: str, params: dict[str, Any]) -> dict[str, Any]:
    """Update one platform: enabled flag + provided credential fields.

    params: platform (str), enabled (bool, optional), fields {KEY: value} -
    non-empty values only; empty/absent keeps the existing value.
    """
    pid = str(params.get("platform") or "").strip()
    spec = PLATFORMS.get(pid)
    if not spec:
        raise ValueError("unknown platform: " + pid)

    raw = _load_config(home)
    platforms = raw.setdefault("platforms", {})
    if not isinstance(platforms, dict):
        platforms = {}
        raw["platforms"] = platforms
    cfg = platforms.setdefault(spec["config_key"], {})
    if not isinstance(cfg, dict):
        cfg = {}
        platforms[spec["config_key"]] = cfg

    if "enabled" in params:
        cfg["enabled"] = bool(params["enabled"])

    fields_in = params.get("fields") or {}
    env_updates: dict[str, str] = {}
    written = []
    if isinstance(fields_in, dict):
        known = {f["key"] for f in spec["fields"]}
        for key, value in fields_in.items():
            if key not in known:
                continue
            v = str(value or "").strip()
            if v:
                env_updates[key] = v
                written.append(key)
    if env_updates:
        _write_env(home, env_updates)

    with open(os.path.join(home, "config.yaml"), "w", encoding="utf-8") as handle:
        yaml.safe_dump(raw, handle, sort_keys=False, allow_unicode=True)

    return {
        "platform": pid,
        "enabled": bool(cfg.get("enabled")),
        "writtenFields": written,
    }


def probe_integration(home: str, params: dict[str, Any]) -> dict[str, Any]:
    """Validate a platform connection.

    feishu: real token-probe against open.feishu.cn.
    telegram: real getMe against api.telegram.org.
    others: completeness check (required fields present).
    """
    pid = str(params.get("platform") or "").strip()
    spec = PLATFORMS.get(pid)
    if not spec:
        raise ValueError("unknown platform: " + pid)

    missing = []
    for field in spec["fields"]:
        if field["optional"]:
            continue
        value = _read_env(home, field["key"])
        if value is None or value == "":
            missing.append(field["label"])
    if missing:
        return {"ok": False, "platform": pid, "error": "缺少必填字段: " + ", ".join(missing)}

    probe = spec.get("probe")
    if probe == "feishu":
        import httpx

        app_id = _read_env(home, "FEISHU_APP_ID") or ""
        app_secret = _read_env(home, "FEISHU_APP_SECRET") or ""
        try:
            resp = httpx.post(
                "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
                json={"app_id": app_id, "app_secret": app_secret},
                timeout=15.0,
            )
            if resp.status_code == 200:
                body = resp.json()
                if body.get("code") == 0 and body.get("tenant_access_token"):
                    return {"ok": True, "platform": pid, "detail": "飞书凭证有效"}
                return {"ok": False, "platform": pid, "error": "飞书返回: " + str(body.get("msg") or body)[:200]}
            return {"ok": False, "platform": pid, "error": "飞书接口 HTTP " + str(resp.status_code)}
        except Exception as exc:
            return {"ok": False, "platform": pid, "error": "连接失败: " + type(exc).__name__ + ": " + str(exc)}
    if probe == "telegram":
        import httpx

        token = _read_env(home, "TELEGRAM_BOT_TOKEN") or ""
        try:
            resp = httpx.get("https://api.telegram.org/bot" + token + "/getMe", timeout=15.0)
            if resp.status_code == 200:
                body = resp.json()
                if body.get("ok"):
                    return {"ok": True, "platform": pid, "detail": "Telegram 机器人有效: " + str((body.get("result") or {}).get("username") or "")}
                return {"ok": False, "platform": pid, "error": "Telegram 返回: " + str(body.get("description") or body)[:200]}
            return {"ok": False, "platform": pid, "error": "Telegram 接口 HTTP " + str(resp.status_code)}
        except Exception as exc:
            return {"ok": False, "platform": pid, "error": "连接失败: " + type(exc).__name__ + ": " + str(exc)}

    return {"ok": True, "platform": pid, "detail": "配置完整（未做线上探测）"}
