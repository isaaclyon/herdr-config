#!/usr/bin/env bash
set -euo pipefail

MAX_LINES=300
PROJECTS_DIR="${HERDR_PROJECTS_DIR:-$HOME/.herdr/projects}"

usage() {
  cat <<'EOF' >&2
Usage:
  memory.sh path <project>     Print path to MEMORY.md
  memory.sh init <project>     Create MEMORY.md with skeleton if missing
  memory.sh check <project>    Verify MEMORY.md is <= 300 lines (exits 1 if over)
  memory.sh count <project>    Print current line count
EOF
  exit 2
}

slugify() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9._-]+/-/g; s/^-+//; s/-+$//'
}

[[ $# -ge 2 ]] || usage
cmd="$1"
project="$(slugify "$2")"
[[ -n "$project" ]] || { echo "Error: invalid project name" >&2; exit 2; }

dir="$PROJECTS_DIR/$project"
file="$dir/MEMORY.md"

line_count() {
  if [[ ! -f "$file" ]]; then
    echo 0
    return
  fi
  wc -l < "$file" | tr -d '[:space:]'
}

case "$cmd" in
  path)
    echo "$file"
    ;;
  init)
    mkdir -p "$dir"
    if [[ ! -f "$file" ]]; then
      cat > "$file" <<EOF
# Project Memory: $project

<!-- Coordinator-managed shared memory. Hard limit: $MAX_LINES lines. -->

## Decisions

## Pitfalls

## Preferences

## Open Items
EOF
    fi
    echo "$file"
    ;;
  count)
    line_count
    ;;
  check)
    count="$(line_count)"
    if (( count > MAX_LINES )); then
      echo "Error: $file has $count lines (hard limit: $MAX_LINES). Prune MEMORY.md before spawning new threads." >&2
      exit 1
    fi
    echo "$count/$MAX_LINES"
    ;;
  *)
    usage
    ;;
esac
