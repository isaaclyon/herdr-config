#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF' >&2
Usage:
  cleanup-thread.sh <terminal-address> [--force]

Kills/removes the worker's hc terminal and removes its git worktree.
Refuses if the worktree has uncommitted changes unless --force is passed.
EOF
  exit 2
}

[[ $# -ge 1 ]] || usage
addr="$1"
shift
force=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --force) force=1; shift ;;
    -h|--help) usage ;;
    *) echo "Error: unknown argument: $1" >&2; usage ;;
  esac
done

info="$(hc get "$addr" --json)"

eval "$(python3 - "$info" <<'PY'
import json, shlex, sys
data = json.loads(sys.argv[1])
labels = data.get("labels") or {}
state = data.get("state") or ""
worktree = labels.get("worktree") or data.get("cwd") or ""
repo = labels.get("repo") or ""
print(f"STATE={shlex.quote(str(state))}")
print(f"WORKTREE={shlex.quote(str(worktree))}")
print(f"REPO={shlex.quote(str(repo))}")
PY
)"

if [[ -n "$WORKTREE" && -d "$WORKTREE" ]]; then
  if (( ! force )); then
    dirty="$(git -C "$WORKTREE" status --porcelain 2>/dev/null || true)"
    if [[ -n "$dirty" ]]; then
      echo "Error: worktree has uncommitted changes: $WORKTREE (re-run with --force to discard)" >&2
      exit 1
    fi
  fi
fi

if [[ "$STATE" == "live" ]]; then
  hc kill "$addr" >/dev/null 2>&1 || true
fi
hc rm "$addr" >/dev/null 2>&1 || true

if [[ -n "$WORKTREE" && -d "$WORKTREE" ]]; then
  git_target="${REPO:-$WORKTREE}"
  if (( force )); then
    git -C "$git_target" worktree remove --force "$WORKTREE"
  else
    git -C "$git_target" worktree remove "$WORKTREE"
  fi
fi

echo "Cleaned up thread $addr${WORKTREE:+ and worktree $WORKTREE}"
