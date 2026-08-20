"""Employee worker bootstrap: verify authorization before runtime import."""
from __future__ import annotations
import json
import os
import base64
import hashlib
import sys
from pathlib import Path
from types import SimpleNamespace

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

_AUTHORIZATION_FIELDS = frozenset({
    "employee_id", "binding_id", "bound_employee_id", "status", "access",
    "scope", "allowed_roots", "forbidden_roots",
})


def _canonical_worker_projection(value, expected_employee_id: str):
    if not isinstance(value, dict) or set(value) != _AUTHORIZATION_FIELDS | {"integrity"}:
        raise RuntimeError("employee authorization projection integrity invalid")
    integrity = value["integrity"]
    if not isinstance(integrity, dict) or set(integrity) != {"algorithm", "signature"}:
        raise RuntimeError("employee authorization projection integrity invalid")
    if integrity.get("algorithm") != "ed25519" or not isinstance(integrity.get("signature"), str):
        raise RuntimeError("employee authorization projection integrity invalid")
    unsigned = {key: value[key] for key in _AUTHORIZATION_FIELDS}
    def text(key: str) -> str:
        item = unsigned.get(key)
        if not isinstance(item, str) or not item.strip():
            raise RuntimeError("employee authorization projection invalid")
        return item.strip()
    if text("employee_id") != expected_employee_id or text("bound_employee_id") != expected_employee_id:
        raise RuntimeError("employee authorization employee mismatch")
    if text("status") not in {"connected", "active"} or text("access") not in {"read", "draft", "controlled-write"}:
        raise RuntimeError("employee authorization state invalid")
    scope = unsigned.get("scope")
    if not isinstance(scope, list) or not scope or any(not isinstance(item, str) or not item.strip() for item in scope):
        raise RuntimeError("employee authorization scope invalid")
    def roots(key: str) -> list[str]:
        items = unsigned.get(key)
        if not isinstance(items, list):
            raise RuntimeError("employee authorization roots invalid")
        result = []
        for item in items:
            if not isinstance(item, str) or not item.strip():
                raise RuntimeError("employee authorization roots invalid")
            normalized = os.path.normcase(os.path.normpath(item.strip()))
            if normalized not in result:
                result.append(normalized)
        return result
    canonical = {
        "employee_id": text("employee_id"), "binding_id": text("binding_id"),
        "bound_employee_id": text("bound_employee_id"), "status": text("status"),
        "access": text("access"),
        "scope": list(dict.fromkeys(item.strip() for item in scope)),
        "allowed_roots": roots("allowed_roots"),
        "forbidden_roots": roots("forbidden_roots"),
    }
    if unsigned != canonical:
        raise RuntimeError("employee authorization projection integrity invalid")
    payload = json.dumps(canonical, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return canonical, integrity["signature"], payload


def validate_worker_authorization_projection(
    employee_id: str | None = None,
    binding_id: str | None = None,
    public_key_sha256: str | None = None,
):
    """Validate the immutable parent projection before loading runtime code."""
    raw = os.environ.get("BOSIMAO_EMPLOYEE_AUTHORIZATION_PROJECTION")
    if not raw:
        raise RuntimeError("employee authorization projection missing")
    try:
        value = json.loads(raw)
    except (TypeError, ValueError) as exc:
        raise RuntimeError("employee authorization projection invalid") from exc
    expected = employee_id or os.environ.get("BOSIMAO_EMPLOYEE_ID")
    if not isinstance(expected, str) or not expected.strip():
        raise RuntimeError("employee identity missing")
    expected_binding = binding_id or os.environ.get("BOSIMAO_EMPLOYEE_BINDING_ID")
    if not isinstance(expected_binding, str) or not expected_binding.strip():
        raise RuntimeError("employee binding identity missing")
    raw_key = os.environ.get("BOSIMAO_EMPLOYEE_AUTHORIZATION_PUBLIC_KEY")
    try:
        public_key_bytes = base64.b64decode(raw_key or "", validate=True)
        public_key = Ed25519PublicKey.from_public_bytes(public_key_bytes)
    except (ValueError, TypeError) as exc:
        raise RuntimeError("employee authorization public key invalid") from exc
    if public_key_sha256 is not None and not isinstance(public_key_sha256, str):
        raise RuntimeError("employee authorization public key identity invalid")
    if public_key_sha256 is not None and hashlib.sha256(public_key_bytes).hexdigest() != public_key_sha256:
        raise RuntimeError("employee authorization public key identity mismatch")
    canonical, signature_text, payload = _canonical_worker_projection(value, expected.strip())
    try:
        signature = base64.b64decode(signature_text, validate=True)
        public_key.verify(signature, payload)
    except (InvalidSignature, ValueError, TypeError) as exc:
        raise RuntimeError("employee authorization projection integrity invalid") from exc
    if canonical["binding_id"] != expected_binding.strip():
        raise RuntimeError("employee authorization binding mismatch")
    return SimpleNamespace(**{
        **canonical,
        "scope": tuple(canonical["scope"]),
        "allowed_roots": tuple(canonical["allowed_roots"]),
        "forbidden_roots": tuple(canonical["forbidden_roots"]),
    })


def authorize_projected_path(projection, path: str) -> bool:
    """Check scope with forbidden roots taking precedence over allowed roots."""
    if not isinstance(path, str) or not path.strip() or not projection.scope:
        return False
    candidate = os.path.normcase(os.path.normpath(path))
    def under(root: str) -> bool:
        return candidate == root or candidate.startswith(root.rstrip("\\/") + os.sep)
    if any(under(root) for root in projection.forbidden_roots):
        return False
    return any(under(root) for root in projection.allowed_roots)


def main() -> None:
    fingerprint_flag = "--authorization-public-key-sha256"
    if fingerprint_flag not in sys.argv:
        raise RuntimeError("employee authorization public key identity missing")
    index = sys.argv.index(fingerprint_flag)
    if index + 1 >= len(sys.argv):
        raise RuntimeError("employee authorization public key identity missing")
    public_key_sha256 = sys.argv[index + 1]
    del sys.argv[index:index + 2]
    verify_only = "--authorization-verify-only" in sys.argv
    if verify_only:
        sys.argv.remove("--authorization-verify-only")
    validate_worker_authorization_projection(public_key_sha256=public_key_sha256)
    if verify_only:
        return
    from tui_gateway.bosimao_employees import _verify_installed_employee_harness
    _verify_installed_employee_harness(str(Path.cwd()))
    from hermes_cli.main import main as runtime_main
    runtime_main()


if __name__ == "__main__":
    main()
