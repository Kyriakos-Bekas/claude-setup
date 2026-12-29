#!/usr/bin/env python3
"""PreToolUse safety guard for Claude Code.

Runs before Bash, Edit, Write, MultiEdit, NotebookEdit and Read calls.
- deny: destructive or irreversible actions (blocked, Claude sees the reason).
- ask:  legitimate but important actions (you get a prompt even if a rule or
        the sandbox would auto-approve them).
- anything else: no output, normal permission flow continues.

Test it with:  python3 ~/.claude/hooks/guard_test.py
"""
import json
import os
import re
import shlex
import subprocess
import sys

HOME = os.path.expanduser("~")
# Claude Code's per-user scratch root (/tmp/claude-<uid>); no uid on Windows.
SCRATCH = f"/tmp/claude-{os.getuid()}" if hasattr(os, "getuid") else os.path.join(HOME, ".claude", "tmp")

# Build and cache folders that are always safe to delete recursively.
SAFE_RM_NAMES = {
    ".next", "node_modules", "dist", "out", "build", ".turbo", "coverage",
    ".vite", ".cache", "playwright-report", "test-results", ".parcel-cache",
    "__pycache__", ".pytest_cache", "tsconfig.tsbuildinfo", "next-env.d.ts",
}

DENY_BASH = [
    (r"(^|[;&|(\s])(sudo|doas)\s", "sudo/doas is blocked"),
    (r"(^|[;&|(\s])su(\s+-|\s*$)", "su is blocked"),
    (r"\b(mkfs(\.\w+)?|fdisk|sfdisk|parted|wipefs|shred)\b", "disk/filesystem tool is blocked"),
    (r"(^|[;&|(\s])dd\s[^;&|]*\bof=", "dd writing to a target is blocked"),
    (r"(^|[;&|(\s])(shutdown|reboot|poweroff|halt)\b", "power commands are blocked"),
    (r"\bsystemctl\s+(stop|disable|mask|kill|poweroff|reboot)\b", "systemctl stop/disable is blocked"),
    (r"\bchmod\s+(-\w*R\w*|--recursive)\b", "recursive chmod is blocked"),
    (r"(^|[;&|(\s])chown\s", "chown is blocked"),
    (r":\(\)\s*\{", "fork bomb pattern"),
    (r"\b(curl|wget)\b[^;&]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b", "piping a download into a shell is blocked"),
    (r"\bfind\b[^;&|]*\s-delete\b", "find -delete is blocked"),
    (r"\bfind\b[^;&|]*-exec(dir)?\s+rm\b", "find -exec rm is blocked"),
    (r"\bxargs\b[^;&|]*\brm\b", "xargs rm is blocked"),
    # git: anything that throws away work or rewrites shared history
    (r"\bgit\b[^;&|]*\breset\b[^;&|]*--hard\b", "git reset --hard discards work"),
    (r"\bgit\b[^;&|]*\bclean\b[^;&|]*\s-\w*[fdxX]", "git clean deletes untracked files"),
    (r"\bgit\b[^;&|]*\bcheckout\b[^;&|]*\s(--\s|\.(\s|$)|-f\b|--force\b)", "git checkout that discards changes"),
    # `restore` must be the subcommand (after git's own options), not a word in a message or a path.
    (r"\bgit\b(?:\s+-(?:[cC]\s+\S+|-?[\w-]+(?:=\S+)?))*\s+restore\b(?![^;&|]*--staged)(?![^;&|]*--help)", "git restore discards working-tree changes (use --staged)"),
    (r"\bgit\b[^;&|]*\bbranch\b[^;&|]*\s(-D\b|--delete\s+--force|-d\s+-f\b|-f\s+-d\b)", "force-deleting a branch"),
    (r"\bgit\b[^;&|]*\bpush\b[^;&|]*(\s-f\b|\s--force|\s--mirror\b|\s\+\S)", "force push"),
    (r"\bgit\b[^;&|]*\bstash\s+(drop|clear)\b", "git stash drop/clear loses work"),
    (r"\bgit\b[^;&|]*\breflog\s+(expire|delete)\b", "reflog expire/delete"),
    (r"\bgit\b[^;&|]*\bgc\b[^;&|]*--prune", "git gc --prune"),
    (r"\bgit\b[^;&|]*\b(filter-branch|filter-repo)\b", "history rewrite"),
    (r"\bgit\b[^;&|]*\bupdate-ref\s+-d\b", "update-ref -d"),
    # publishing / remote destruction
    (r"\b(npm|pnpm|yarn)\s+(publish|unpublish)\b", "package publish is blocked"),
    (r"\bdrizzle-kit\s+push\b", "drizzle-kit push is blocked (generate + migrate instead)"),
    (r"\bgh\s+repo\s+(delete|archive|rename)\b", "gh repo delete/archive/rename"),
    (r"\bgh\s+release\s+delete\b", "gh release delete"),
    (r"\bgh\s+api\b[^;&|]*(-X|--method)\s*['\"]?DELETE", "gh api DELETE"),
    (r"\bvercel\s+(remove|rm)\b", "vercel remove"),
    (r"\bdocker\s+((system|volume|image|container|network|builder)\s+(prune|rm)|rm|rmi)\b", "docker removal"),
    (r"\bdocker\s+compose\b[^;&|]*\bdown\b[^;&|]*\s(-v|--volumes)\b", "docker compose down -v deletes volumes"),
    (r"\b(apt|apt-get|dpkg|snap)\s+(remove|purge|autoremove|-r|-P)\b", "removing system packages"),
    # secrets
    (r"\.ssh/|id_(rsa|ed25519|ecdsa)\b|\.aws/credentials|\.claude/\.credentials", "credential files are off limits"),
    # shell startup / system config writes
    (r">>?\s*['\"]?(~|\$HOME|/home/[^/\s]+)/\.(bashrc|zshrc|profile|bash_profile|zprofile|gitconfig)\b", "writing shell/git config"),
    (r">>?\s*['\"]?/(etc|usr|bin|sbin|boot|lib|var|opt)/", "writing system paths"),
]

ASK_BASH = [
    (r"\bgit\b[^;&|]*\bpush\b[^;&|]*\b(main|master)\b", "push to main/master"),
    (r"\bgit\b[^;&|]*\bpush\b[^;&|]*(\s--delete\b|\s-d\b|\s:\S)", "deletes a remote branch"),
    (r"\b(npm|pnpm|yarn|bun)\s+(add|install|i)\s+(?!-)[^;&|]*[a-z@]", "adds/changes a dependency"),
    (r"\bvercel\s+(deploy|--prod|promote|rollback|alias)\b|\bvercel\b[^;&|]*--prod\b", "vercel deploy/promote"),
    (r"\bvercel\s+env\s+(add|rm|remove|pull)\b", "vercel env change/pull"),
    (r"\bgh\s+pr\s+(merge|close)\b", "gh pr merge/close"),
    (r"\bgh\s+(workflow\s+run|release\s+create|secret\s+set|secret\s+delete|variable\s+(set|delete))\b", "gh workflow/release/secret action"),
    (r"\bgh\s+api\b[^;&|]*(-X|--method)\s*['\"]?(POST|PUT|PATCH)", "gh api write"),
    (r"\bgit\s+(config\s+--global|remote\s+(add|remove|rm|set-url|rename))\b", "git global config / remote change"),
    (r"\b(npm|pnpm)\s+config\s+set\b", "package manager config change"),
    (r"\bgit\b[^;&|]*\brm\b(?![^;&|]*--cached)", "git rm deletes files"),
    (r"DATABASE_URL(_UNPOOLED)?=['\"]?\w+://[^@\s]*@(?!localhost|127\.0\.0\.1|\[::1\])", "command targets a remote database"),
    (r"(^|[;&|(\s])(kill\s+-9\s+1\b|killall)\b", "killall / kill init"),
    (r"(^|[;&|(\s])truncate\s", "truncate empties files"),
]


def out(decision, reason):
    print(json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse",
        "permissionDecision": decision,
        "permissionDecisionReason": f"guard: {reason}",
    }}))
    sys.exit(0)


def norm(p, cwd):
    p = os.path.expanduser(p.replace("$HOME", HOME))
    if not os.path.isabs(p):
        p = os.path.join(cwd, p)
    return os.path.normpath(p)


def inside(path, root):
    return path == root or path.startswith(root.rstrip("/") + "/")


def segments(cmd):
    return [s.strip() for s in re.split(r"&&|\|\||[;|\n]|\$\(|`", cmd) if s.strip()]


def words(seg):
    try:
        return shlex.split(seg)
    except ValueError:
        return seg.split()


def strip_heredocs(cmd):
    """Drop heredoc bodies: their text is data (docs, scripts), not shell commands."""
    return re.sub(r"<<-?\s*(['\"]?)(\w+)\1([^\n]*)\n.*?\n[ \t]*\2[ \t]*(?=\n|$)",
                  r"<<HEREDOC\3", cmd, flags=re.S)


def expand_vars(cmd):
    """Resolve simple VAR=value assignments made earlier in the same command ($S/x, ${W}/y)."""
    env = {"HOME": HOME}
    for name, _q, val in re.findall(r"(?:^|[\s;&(])([A-Za-z_]\w*)=(['\"]?)([^\s;&|'\"]+)\2", cmd):
        env[name] = val
    for _ in range(2):
        cmd = re.sub(r"\$\{?([A-Za-z_]\w*)\}?", lambda m: env.get(m.group(1), m.group(0)), cmd)
    return cmd


def strip_prefix(w):
    """Skip VAR=value, env, timeout N, nice, time, command before the real command."""
    while w:
        if re.match(r"^\w+=", w[0]) or w[0] in ("env", "command", "nice", "time", "nohup", "exec"):
            w = w[1:]
        elif w[0] == "timeout" and len(w) > 1:
            w = w[2:]
        else:
            break
    return w


def walk(cmd, cwd):
    """Yield (words, cwd) per command segment, following `cd` along the way."""
    cur = cwd
    for seg in segments(cmd):
        w = strip_prefix(words(seg.lstrip("({ ")))
        if not w:
            continue
        if w[0] == "cd" and len(w) > 1 and "$" not in w[1]:
            cur = norm(w[1], cur)
            continue
        yield w, cur


ENV_FILE = re.compile(r"\.env(\.(?!example$)[\w\-]+)*")


def git_clean_tracked(path, cwd):
    """True when path is a git-tracked file with no uncommitted changes (so rm is recoverable)."""
    try:
        d = os.path.dirname(path) or cwd
        t = subprocess.run(["git", "-C", d, "ls-files", "--error-unmatch", path], capture_output=True, timeout=3)
        c = subprocess.run(["git", "-C", d, "diff", "--quiet", "HEAD", "--", path], capture_output=True, timeout=3)
        return t.returncode == 0 and c.returncode == 0
    except Exception:
        return False


def check_rm(w, cwd):
    if w[0] not in ("rm", "rmdir", "unlink"):
        return
    flags = [x for x in w[1:] if x.startswith("-")]
    targets = [x for x in w[1:] if not x.startswith("-")]
    recursive = any(re.match(r"^-\w*[rR]", f) or f == "--recursive" for f in flags)
    for t in targets:
        if "$" in t:
            out("ask", f"rm with an unresolved variable ({t})")
        p = norm(t, cwd)
        if inside(p, SCRATCH):
            continue
        if any(c in t for c in "*?"):
            if recursive:
                out("deny", f"recursive rm with a glob ({t})")
            out("ask", f"rm with a glob ({t})")
        if p in ("/", HOME, "/tmp") or p == cwd and recursive:
            out("deny", f"rm of a root folder ({t})")
        if inside(p, "/tmp") and not recursive:
            continue
        project = inside(p, cwd)
        rel = p[len(cwd):].split("/") if project else []
        if project and ".git" in rel:
            out("deny", f"rm inside .git ({t})")
        if project and (SAFE_RM_NAMES.intersection(rel) or ".superpowers" in rel or "__generated__" in rel):
            continue
        if recursive:
            out("deny", f"recursive rm of a non-build folder ({t}); delete it yourself if intended")
        if project and git_clean_tracked(p, cwd):
            continue  # committed and unchanged: git can restore it
        out("ask", f"rm deletes a file not safe in git ({t})")


def check_writes_outside(body, cwd):
    roots = [cwd, SCRATCH, "/tmp", "/dev", os.path.join(HOME, ".cache")]
    dests = re.findall(r"(?:^|\s)(?:\d?>>?|&>>?)\s*['\"]?([~/][\w./~@+\-]*)", body)
    dests += re.findall(r"\btee\s+(?:-a\s+)?['\"]?([~/][\w./~@+\-]*)", body)
    for w, cur in walk(body, cwd):
        args = [x for x in w[1:] if not x.startswith("-")]
        if w[0] in ("cp", "mv", "ln", "rsync", "install") and len(args) >= 2:
            dests.append(args[-1])
        if w[0] == "mkdir":
            dests.extend(args)
        if w[0] == "sed" and any(x.startswith("-i") for x in w):
            dests.extend(x for x in args if x.startswith(("/", "~")))
    for d in dests:
        if not d or "$" in d:
            continue
        p = norm(d, cwd)
        if not any(inside(p, r) for r in roots):
            out("ask", f"writes outside the project ({d})")


def git_branch(cwd):
    try:
        return subprocess.run(["git", "-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"],
                              capture_output=True, text=True, timeout=3).stdout.strip()
    except Exception:
        return ""


INLINE_DELETE = re.compile(r"\b(python3?|node)\b.*\b(rmtree|os\.remove|os\.unlink|unlinkSync|rmSync|rmdirSync|fs\.rm\b|fs\.unlink\b|shutil\.move|os\.rename)", re.S)


def check_bash(cmd, cwd, depth=0):
    body = expand_vars(strip_heredocs(cmd))
    # Commands wrapped in `bash -c '...'`, `sh -c "..."` or `eval '...'` are checked on their own too.
    if depth < 3:
        for m in re.finditer(r"\b(?:(?:ba|z|da|k)?sh\s+-\w*c|eval)\s+(['\"])(.*?)(?<!\\)\1", body, re.S):
            check_bash(m.group(2), cwd, depth + 1)
    for pat, why in DENY_BASH:
        if re.search(pat, body):
            out("deny", why)
    steps = list(walk(body, cwd))
    for w, cur in steps:
        if any(ENV_FILE.fullmatch(os.path.basename(a)) for a in w[1:]) or ENV_FILE.fullmatch(os.path.basename(w[0])):
            out("deny", ".env files are off limits (only .env.example)")
        check_rm(w, cur)
    for pat, why in ASK_BASH:
        if re.search(pat, body):
            out("ask", why)
    if INLINE_DELETE.search(cmd):
        out("ask", "inline script deletes or moves files")
    for w, cur in steps:
        if w[0] == "git":
            sub = [x for x in w[1:] if not x.startswith("-")]
            if w[1:3] == ["-C", w[2] if len(w) > 2 else ""]:
                sub = [x for x in w[3:] if not x.startswith("-")]
            if sub[:1] == ["push"] and len(sub) <= 2 and git_branch(cur) in ("main", "master"):
                out("ask", "push while on main/master")
    check_writes_outside(body, cwd)


PROTECTED_DENY = [
    (r"(^|/)\.env(?!\.example$)(\.[\w\-]+)*$", ".env files are off limits"),
    (r"/\.git/", "editing .git internals"),
    (r"^" + re.escape(HOME) + r"/\.(ssh|aws|gnupg)/", "credential folder"),
    (r"^" + re.escape(HOME) + r"/\.(bashrc|zshrc|profile|bash_profile|zprofile|gitconfig)$", "shell/git config"),
    (r"^" + re.escape(HOME) + r"/\.claude/\.credentials", "Claude credentials"),
    (r"^/(etc|usr|bin|sbin|boot|lib|var|opt)/", "system path"),
]
PROTECTED_ASK = [
    (r"/\.claude/settings(\.local)?\.json$", "permission settings file"),
    (r"^" + re.escape(HOME) + r"/\.claude/hooks/", "safety hook script"),
    (r"^" + re.escape(HOME) + r"/\.claude/CLAUDE\.md$", "global instructions"),
]


def check_file(tool, path, cwd):
    p = norm(path, cwd)
    for pat, why in PROTECTED_DENY:
        if re.search(pat, p):
            if tool == "Read" and why not in (".env files are off limits", "credential folder", "Claude credentials"):
                continue
            out("deny", f"{why} ({p})")
    if tool == "Read":
        return
    for pat, why in PROTECTED_ASK:
        if re.search(pat, p):
            out("ask", f"{why} ({p})")


def main():
    try:
        data = json.load(sys.stdin)
    except Exception:
        return
    tool = data.get("tool_name", "")
    ti = data.get("tool_input") or {}
    cwd = data.get("cwd") or os.getcwd()
    if tool == "Bash":
        check_bash(ti.get("command", ""), cwd)
    elif tool in ("Edit", "Write", "MultiEdit", "NotebookEdit", "Read"):
        path = ti.get("file_path") or ti.get("notebook_path") or ""
        if path:
            check_file(tool, path, cwd)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:  # fail safe: a guard bug turns into a prompt, never a silent pass
        out("ask", f"guard error ({type(e).__name__}: {e}); check ~/.claude/hooks/guard.py")
