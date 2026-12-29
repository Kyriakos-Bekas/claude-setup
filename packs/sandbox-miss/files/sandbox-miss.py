#!/usr/bin/env python3
"""PostToolUse / PostToolUseFailure hook for Bash.

When a sandboxed command fails because the sandbox blocked a host or a path,
tell the user (systemMessage) and remind Claude (additionalContext) to offer
the matching settings change. It never edits settings itself.
Each miss is logged to ~/.claude/sandbox-misses.log, once per session and target.
"""
import datetime
import json
import os
import re
import sys

LOG = os.path.expanduser("~/.claude/sandbox-misses.log")

NET_PATTERNS = [
    r"getaddrinfo (?:ENOTFOUND|EAI_AGAIN) ([A-Za-z0-9.-]+)",
    r"Could not resolve host:? ([A-Za-z0-9.-]+)",
    r"(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED)[^\n]*?https?://([A-Za-z0-9.-]+)",
    r"[Cc]onnection to ([A-Za-z0-9.-]+) (?:blocked|denied|not allowed)",
    r"(?:blocked|denied|not allowed)[^\n]*?host[:= ]+([A-Za-z0-9.-]+)",
]
NET_HINTS = re.compile(
    r"ENOTFOUND|EAI_AGAIN|Could not resolve host|Temporary failure in name resolution"
    r"|Name or service not known|sandbox_violations|CONNECT tunnel failed|403 Forbidden"
)
FS_HINTS = re.compile(r"Read-only file system|EROFS|Operation not permitted|EPERM")
FS_PATH = [
    r"(?:EROFS|EPERM)[^\n']*'([^']+)'",
    r"cannot [a-z ]+'([^']+)': (?:Read-only file system|Operation not permitted)",
    r"(?:Read-only file system|Operation not permitted): '([^']+)'",
    r"([~/][^\s:'\"]+): (?:Read-only file system|Operation not permitted)",
]
URL_HOST = re.compile(r"https?://([A-Za-z0-9.-]+)")


def first(patterns, text):
    for p in patterns:
        m = re.search(p, text)
        if m:
            return m.group(1).strip("‘’\"'").rstrip(".")
    return None


def flatten(v):
    if isinstance(v, dict):
        return "\n".join(flatten(x) for x in v.values())
    if isinstance(v, list):
        return "\n".join(flatten(x) for x in v)
    return v if isinstance(v, str) else ""


def seen(session, target):
    try:
        with open(LOG) as f:
            return any(session in line and f"\t{target}\t" in line for line in f)
    except OSError:
        return False


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        return
    tin = data.get("tool_input") or {}
    if tin.get("dangerouslyDisableSandbox"):
        return
    cmd = tin.get("command", "")
    resp = data.get("tool_response")
    # stderr and error text carry the failure; stdout only matters for network errors.
    err = flatten({k: v for k, v in resp.items() if k != "stdout"}) if isinstance(resp, dict) else flatten(resp)
    err += "\n" + flatten(data.get("error"))
    out = resp.get("stdout", "") if isinstance(resp, dict) else ""
    # Only a failed command, or one whose output carries a sandbox violation block,
    # can be a sandbox miss. Successful output that merely mentions errors is ignored.
    failed = data.get("hook_event_name") == "PostToolUseFailure"
    if not failed and "sandbox_violations" not in err + out:
        return

    kind = target = None
    if NET_HINTS.search(err) or NET_HINTS.search(out):
        kind = "network"
        target = first(NET_PATTERNS, err) or first(NET_PATTERNS, out)
        if not target:
            m = URL_HOST.search(cmd)
            target = m.group(1) if m else "unknown-host"
    elif FS_HINTS.search(err):
        kind = "filesystem"
        target = first(FS_PATH, err) or "unknown-path"
    if not kind:
        return

    session = data.get("session_id", "")
    if seen(session, target):
        return
    try:
        with open(LOG, "a") as f:
            ts = datetime.datetime.now().isoformat(timespec="seconds")
            f.write(f"{ts}\t{session}\t{kind}\t{target}\t{data.get('cwd', '')}\t{cmd[:200]!r}\n")
    except OSError:
        pass

    first_word = cmd.strip().split()[0] if cmd.strip() else "cmd"
    if kind == "network":
        fix = f'add "{target}" to sandbox.network.allowedDomains'
        alt = f'or "{first_word} *" to sandbox.excludedCommands'
    else:
        parent = os.path.dirname(target.rstrip("/")) or target
        fix = f'add "{parent}" to sandbox.filesystem.allowWrite'
        alt = f'or "{first_word} *" to sandbox.excludedCommands'
    user_msg = f"Sandbox may have blocked {kind} access to {target}. Fix in ~/.claude/settings.json: {fix}, {alt}."
    ctx = (
        f"sandbox-miss hook: this Bash command likely failed because the sandbox blocked {kind} access "
        f"to {target}. After handling the failure, ask the user whether to {fix} ({alt}) in "
        f"~/.claude/settings.json, and show the exact JSON entry. Do not edit settings without a yes. "
        f"Never propose credentials, ~/.ssh or shell rc files. If the target is not needed for the task, say so instead."
    )
    print(json.dumps({
        "systemMessage": user_msg,
        "hookSpecificOutput": {
            "hookEventName": data.get("hook_event_name", "PostToolUse"),
            "additionalContext": ctx,
        },
    }))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
