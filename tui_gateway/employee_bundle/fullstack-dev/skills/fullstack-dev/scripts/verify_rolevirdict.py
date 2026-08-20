"""RoleVerdict 机器校验：检查回报文本是否满足 verdict/blocking/advisory/evidence 结构。"""
import re, sys, pathlib

def check(text: str) -> tuple[bool, list[str]]:
    problems = []
    has = {k: bool(re.search(rf"^\s*{k}\s*:", text, re.M | re.I)) for k in ("verdict", "blocking", "advisory", "evidence")}
    for k in ("verdict", "blocking", "advisory", "evidence"):
        if not has[k]:
            problems.append(f"missing {k}:")
    m = re.search(r"^\s*verdict\s*:\s*(\S+)", text, re.M | re.I)
    if m and m.group(1).lower() not in ("pass", "fail"):
        problems.append(f"verdict must be pass|fail, got {m.group(1)!r}")
    if not re.search(r"^\s*evidence\s*:", text, re.M | re.I):
        problems.append("evidence: required")
    return (len(problems) == 0, problems)

def main() -> int:
    src = sys.argv[1] if len(sys.argv) > 1 else "-"
    text = sys.stdin.read() if src == "-" else pathlib.Path(src).read_text(encoding="utf-8")
    ok, problems = check(text)
    if not ok:
        print("ROLEVERDICT_INVALID"); [print(" -", p) for p in problems]; return 1
    print("ROLEVERDICT_OK"); return 0

if __name__ == "__main__":
    sys.exit(main())