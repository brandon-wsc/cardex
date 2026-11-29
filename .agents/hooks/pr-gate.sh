#!/bin/bash
# A hook payload carries no cwd, so the hook cannot tell which worktree
# `gh pr create` targets — resolving `git rev-parse` here (even relative
# to DEVIN_PROJECT_DIR) always sees the main checkout. Instead of
# checking in the wrong tree, the Devin path rewrites the command via
# `updatedInput`: the `gh pr create` token is wrapped in
# .agents/hooks/pr-gate-check.sh, which runs inside the agent's shell
# and verifies stamps against the real worktree's HEAD before exec'ing
# the wrapped command. Cursor's beforeShellExecution cannot rewrite
# input, so that path runs the shared check from the hook's own cwd —
# correct when the workspace root is the working tree, stale when a
# session rooted elsewhere drives commands in a worktree.
#
# Stamps are written by the skills in the agent's own cwd — open-pr
# stamps after the comment-sicko sweep, code-review stamps itself —
# never here: a PostToolUse hook only sees DEVIN_PROJECT_DIR and would
# stamp the wrong tree's HEAD.
#
#   Devin  PreToolUse   stdin has .hook_event_name + .tool_input.command
#   Cursor shell       stdin has .command (top level)

set -u

input=$(cat)

# Invocation-position matches only: a leading separator (or start) before
# `gh` and a non-word boundary after `create`, so quoted mentions and
# `gh pr createX` are left alone.
GATED_RE='(^|[;&|`$(])[[:space:]]*gh[[:space:]]+pr[[:space:]]+create([^[:alnum:]_-]|$)'
WRAP_RE='(^|[;&|`$(])[[:space:]]*gh[[:space:]]+pr[[:space:]]+create([^[:alnum:]_-]|$)'
WRAP_TO='\1 bash "$(git rev-parse --show-toplevel)/.agents/hooks/pr-gate-check.sh" gh pr create\2'

event=$(printf '%s' "$input" | jq -r '.hook_event_name // empty' 2>/dev/null)

if [ -n "$event" ]; then
  [ "$event" = "PreToolUse" ] || exit 0
  cmd=$(printf '%s' "$input" | jq -r '.tool_input.command // empty')
  printf '%s' "$cmd" | grep -qE "$GATED_RE" || exit 0
  new_cmd=$(printf '%s' "$cmd" | sed -E "s#$WRAP_RE#$WRAP_TO#g")
  jq -n --arg c "$new_cmd" \
    '{hookSpecificOutput: {hookEventName: "PreToolUse", updatedInput: {command: $c}}}'
else
  cmd=$(printf '%s' "$input" | jq -r '.command // empty' 2>/dev/null)
  [ -n "$cmd" ] || exit 0
  printf '%s' "$cmd" | grep -qE "$GATED_RE" || exit 0

  cd "${DEVIN_PROJECT_DIR:-.}" || exit 0
  reason=$(bash .agents/hooks/pr-gate-check.sh 2>&1) || {
    jq -n --arg r "$reason" \
      '{permission: "deny", agent_message: $r, user_message: "Blocked: run the comment-sicko sweep and the code-review pass on the diff before creating the PR — see .agents/skills/open-pr."}'
    exit 0
  }
  echo '{"permission": "allow"}'
fi

exit 0
