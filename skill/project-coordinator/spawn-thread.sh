#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HERDR_APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"

usage() {
  cat <<'EOF' >&2
Usage:
  spawn-thread.sh --project <name> --repo <path> --branch <branch> --task "<summary>" [options]

Options:
  --name <name>           Short hc terminal name (1-32 of a-z 0-9 - _)
  --model <pattern>       pi-bolt --model value (e.g. anthropic/claude-sonnet-4-5)
  --thinking <level>      pi-bolt --thinking level (off|minimal|low|medium|high|xhigh|max)
  --base <ref>            Base git ref when creating a new branch (default: HEAD)
  --parent <addr>         Explicit hc parent terminal address
  --prompt <text>         Initial instructions/prompt sent to the worker at launch
  --prompt-file <path>    Read initial instructions/prompt from file
EOF
  exit 2
}

slugify() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9._-]+/-/g; s/^-+//; s/-+$//'
}

hc_nameify() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9_-]+/-/g; s/^-+//; s/-+$//' | cut -c1-32
}

resolve_worktrees_dir() {
  if [[ -n "${HERDR_WORKTREES_DIR:-}" ]]; then
    echo "$HERDR_WORKTREES_DIR"
    return
  fi
  python3 - "$HERDR_APP_HOME/settings.json" <<'PY'
import json, os, sys
default = os.path.expanduser("~/.herdr/worktrees")
path = sys.argv[1]
try:
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    d = (data.get("worktrees") or {}).get("directory")
    if isinstance(d, str) and d.strip():
        print(os.path.expanduser(d.strip()))
    else:
        print(default)
except Exception:
    print(default)
PY
}

project=""
repo=""
branch=""
task=""
name=""
model=""
thinking=""
base="HEAD"
parent=""
prompt=""
prompt_file=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) project="${2:-}"; shift 2 ;;
    --repo) repo="${2:-}"; shift 2 ;;
    --branch) branch="${2:-}"; shift 2 ;;
    --task) task="${2:-}"; shift 2 ;;
    --name) name="${2:-}"; shift 2 ;;
    --model) model="${2:-}"; shift 2 ;;
    --thinking) thinking="${2:-}"; shift 2 ;;
    --base) base="${2:-}"; shift 2 ;;
    --parent) parent="${2:-}"; shift 2 ;;
    --prompt) prompt="${2:-}"; shift 2 ;;
    --prompt-file) prompt_file="${2:-}"; shift 2 ;;
    -h|--help) usage ;;
    *) echo "Error: unknown argument: $1" >&2; usage ;;
  esac
done

[[ -n "$project" && -n "$repo" && -n "$branch" && -n "$task" ]] || usage

if [[ -n "$prompt_file" ]]; then
  [[ -f "$prompt_file" ]] || { echo "Error: prompt file not found: $prompt_file" >&2; exit 1; }
  prompt="$(cat "$prompt_file")"
fi

if [[ -n "$thinking" ]]; then
  case "$thinking" in
    off|minimal|low|medium|high|xhigh|max) ;;
    *) echo "Error: invalid --thinking level: $thinking" >&2; exit 1 ;;
  esac
fi

repo="$(cd "$repo" && pwd)"
git -C "$repo" rev-parse --is-inside-work-tree >/dev/null 2>&1 || {
  echo "Error: not a git repository: $repo" >&2
  exit 1
}

project_slug="$(slugify "$project")"
memory_file="$("$SCRIPT_DIR/memory.sh" init "$project_slug")"
"$SCRIPT_DIR/memory.sh" check "$project_slug" >/dev/null

# Prepare worktree directory
worktrees_root="$(resolve_worktrees_dir)"
repo_name="$(basename "$repo")"
branch_dir="$(printf '%s' "$branch" | tr '/' '-' | sed -E 's/[^a-zA-Z0-9._-]+/-/g')"
worktree="$worktrees_root/$repo_name/$branch_dir"

mkdir -p "$(dirname "$worktree")"

if [[ -d "$worktree" ]]; then
  if ! git -C "$worktree" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "Error: target worktree path exists and is not a git worktree: $worktree" >&2
    exit 1
  fi
else
  if git -C "$repo" show-ref --verify --quiet "refs/heads/$branch"; then
    git -C "$repo" worktree add "$worktree" "$branch" >&2
  else
    git -C "$repo" worktree add -b "$branch" "$worktree" "$base" >&2
  fi
fi

# Write standing worker contract beside the project folder (not in the repo)
worker_contract="$(dirname "$memory_file")/.worker-contract.md"
cat > "$worker_contract" <<EOF
# Worker Thread Contract

You are an isolated worker thread for project \`$project_slug\`.
- Worktree: \`$worktree\` (branch \`$branch\`)
- Repo instructions: Follow the repository's \`AGENTS.md\` as-is.
- Communication: Report status, questions, blockers, and final results to your coordinator parent only (do not message other worker threads).
- Memory proposals: If you discover a lasting decision, pitfall, or convention, include a line starting with \`REMEMBER:\` in your final report for the coordinator to review.
EOF

# Build pi-bolt argv (mark HERDR_THREAD_ROLE=worker so the coordinator extension skips workers)
pi_cmd=("env" "HERDR_THREAD_ROLE=worker" "pi-bolt")
# Workers talk to the coordinator via hc only; drop cross-session messaging tools.
pi_cmd+=("--exclude-tools" "sessions_list,session_send,session_broadcast,session_ask,session_reply")
if [[ -n "$model" ]]; then
  pi_cmd+=("--model" "$model")
fi
if [[ -n "$thinking" ]]; then
  pi_cmd+=("--thinking" "$thinking")
fi
display_name="${name:-$branch_dir}"
pi_cmd+=("--name" "$display_name")
pi_cmd+=("--append-system-prompt" "$worker_contract")
pi_cmd+=("--append-system-prompt" "$memory_file")
if [[ -n "$prompt" ]]; then
  pi_cmd+=("--" "$prompt")
fi

# Build hc run args
hc_args=(
  "run" "--bg" "--keep" "--outlive-parent" "--json"
  "--cwd" "$worktree"
  "--label" "project=$project_slug"
  "--label" "role=worker"
  "--label" "repo=$repo"
  "--label" "branch=$branch"
  "--label" "worktree=$worktree"
  "--label" "task=$task"
)
if [[ -n "$model" ]]; then
  hc_args+=("--label" "model=$model")
fi
if [[ -n "$thinking" ]]; then
  hc_args+=("--label" "thinking=$thinking")
fi
if [[ -n "$name" ]]; then
  hc_name="$(hc_nameify "$name")"
  if [[ -n "$hc_name" ]]; then
    hc_args+=("--name" "$hc_name")
  fi
fi
if [[ -n "$parent" ]]; then
  hc_args+=("--parent" "$parent")
fi

hc_args+=("--" "${pi_cmd[@]}")

hc_out="$(hc "${hc_args[@]}")"

python3 - "$hc_out" "$project_slug" "$repo" "$branch" "$worktree" "$task" "$model" "$thinking" <<'PY'
import json, sys
raw, project, repo, branch, worktree, task, model, thinking = sys.argv[1:]
try:
    data = json.loads(raw)
except Exception:
    data = {"raw": raw}
data.update({
    "project": project,
    "repo": repo,
    "branch": branch,
    "worktree": worktree,
    "task": task,
    "model": model or None,
    "thinking": thinking or None,
})
print(json.dumps(data))
PY
