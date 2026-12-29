#!/usr/bin/env python3
"""Tests for sandbox-miss.py. Run: python3 sandbox_miss_test.py"""
import json
import os
import subprocess
import sys
import tempfile

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sandbox-miss.py")


def run(event, response, command="ls"):
    payload = {
        "tool_name": "Bash",
        "hook_event_name": event,
        "session_id": "s1",
        "cwd": "/x",
        "tool_input": {"command": command},
        "tool_response": response,
    }
    env = dict(os.environ, HOME=tempfile.mkdtemp())
    os.makedirs(os.path.join(env["HOME"], ".claude"), exist_ok=True)
    out = subprocess.run([sys.executable, "-I", HOOK], input=json.dumps(payload), capture_output=True, text=True, env=env)
    return json.loads(out.stdout) if out.stdout.strip() else None


CASES = [
    # A successful command (a grep of this hook's source) that only prints error names: silent.
    ("PostToolUse", {"stdout": "24:NET_HINTS = re.compile(\n25-    r\"ENOTFOUND|EAI_AGAIN|Could not resolve host\"", "stderr": ""}, None),
    # A failed command with a DNS error: reported, host parsed.
    ("PostToolUseFailure", {"stdout": "", "stderr": "getaddrinfo ENOTFOUND api.example.org"}, "api.example.org"),
    # A failed write: the curly quote is not part of the path.
    ("PostToolUseFailure", {"stdout": "", "stderr": "mkdir: cannot create directory ‘/srv/u/dev/x’: Read-only file system"}, "/srv/u/dev/x"),
    # A successful command whose output carries a sandbox violation block: reported.
    ("PostToolUse", {"stdout": "", "stderr": "<sandbox_violations>getaddrinfo ENOTFOUND cdn.example.org</sandbox_violations>"}, "cdn.example.org"),
]


def main():
    failures = 0
    for event, response, want in CASES:
        got = run(event, response)
        ctx = got["hookSpecificOutput"]["additionalContext"] if got else None
        ok = (ctx is None) if want is None else (ctx is not None and want in ctx and f"{want}’" not in ctx)
        if not ok:
            failures += 1
            print(f"FAIL {event} {response!r}: got {ctx!r}, want {want!r}")
    print(f"{len(CASES) - failures}/{len(CASES)} passed")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
