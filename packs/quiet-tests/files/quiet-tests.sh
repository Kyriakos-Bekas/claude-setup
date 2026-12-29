#!/usr/bin/env bash
# PreToolUse hook for Bash: keep only the last 80 lines of test and build output,
# so long logs do not stay in the session context.
input=$(cat)
cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
cwd=$(jq -r '.cwd // empty' <<<"$input")

# Projects listed in ~/.claude/quiet-tests.skip (one path substring per line) are left alone.
skip_file="$HOME/.claude/quiet-tests.skip"
if [ -f "$skip_file" ]; then
  while IFS= read -r pattern; do
    [ -n "$pattern" ] || continue
    case "$cwd" in *"$pattern"*) exit 0 ;; esac
  done < "$skip_file"
fi
# Already filtered or already short: leave it alone.
case "$cmd" in *"|"*|*"--reporter"*) exit 0 ;; esac

case "$cmd" in
  "npm test"*|"npm run test"*|"npm run build"*|"npx vitest"*|"pnpm test"*|"pnpm build"*|"pnpm run test"*|"pnpm run build"*|"yarn test"*|"yarn build"*)
    # Keep the other tool inputs (timeout, description) and swap only the command.
    jq --arg c "$cmd 2>&1 | tail -n 80" \
      '{hookSpecificOutput:{hookEventName:"PreToolUse",updatedInput:(.tool_input + {command:$c})}}' <<<"$input"
    ;;
esac
exit 0
