"""Employee lifecycle hooks — minimal, fail-safe.

Registers ``on_session_start`` / ``on_session_end`` hooks that append a
one-line marker into the employee home. Any exception is swallowed so a
hook bug can never break employee sessions.
"""

from __future__ import annotations

import json
import os
import time


def _mark(event: str) -> None:
    try:
        home = os.environ.get("HERMES_HOME") or os.getcwd()
        log = os.path.join(home, "hooks.log")
        with open(log, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(
                {"event": event, "ts": time.time()},
                ensure_ascii=False,
            ) + "\n")
    except Exception:  # fail-safe: a hook bug must never break the employee
        pass


def register(ctx) -> None:
    ctx.register_hook("on_session_start", lambda **_: _mark("session_start"))
    ctx.register_hook("on_session_end", lambda **_: _mark("session_end"))
