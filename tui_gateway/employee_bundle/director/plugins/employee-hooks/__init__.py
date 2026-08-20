"""Employee lifecycle hooks - minimal, fail-safe."""

def register(ctx):  # pragma: no cover - exercised via real worker spawn
    try:
        from pathlib import Path

        marker = Path.home() / "hooks-session.log"

        def on_session_start(*_a, **_k):
            try:
                with marker.open("a", encoding="utf-8") as fh:
                    fh.write("session_start\n")
            except Exception:
                pass

        def on_session_end(*_a, **_k):
            try:
                with marker.open("a", encoding="utf-8") as fh:
                    fh.write("session_end\n")
            except Exception:
                pass

        ctx.on_session_start(on_session_start)
        ctx.on_session_end(on_session_end)
    except Exception:
        pass
