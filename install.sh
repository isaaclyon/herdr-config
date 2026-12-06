#!/usr/bin/env bash
set -euo pipefail

REMOTE_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --remote|--headless) REMOTE_ONLY=1 ;;
    -h|--help)
      echo "Usage: $0 [--remote|--headless]" >&2
      echo "  --remote, --headless  Only install the skill and Pi extension (skip Herdr GUI layout/mods)" >&2
      exit 0
      ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
HERDR_APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
PI_SKILLS_DIR="${PI_SKILLS_DIR:-$HOME/.pi/agent/skills}"
AGENTS_SKILLS_DIR="${AGENTS_SKILLS_DIR:-$HOME/.agents/skills}"
PI_EXTENSIONS_DIR="${PI_EXTENSIONS_DIR:-$HOME/.pi/agent/extensions}"

mkdir -p "$PI_SKILLS_DIR" "$AGENTS_SKILLS_DIR" "$PI_EXTENSIONS_DIR"

if (( ! REMOTE_ONLY )); then
  mkdir -p "$HERDR_APP_HOME/layouts" "$HERDR_APP_HOME/mods"

  # Copy layout JSON (personal layouts are written to by layout.set; copying keeps this repo clean)
  cp "$REPO_DIR/layouts/coordinator.json" "$HERDR_APP_HOME/layouts/coordinator.json"
  echo "Installed layout -> $HERDR_APP_HOME/layouts/coordinator.json"

  # Symlink mods so edits in this repo hot-reload in Herdr immediately
  for mod_dir in "$REPO_DIR"/mods/*; do
    [[ -d "$mod_dir" ]] || continue
    name="$(basename "$mod_dir")"
    target="$HERDR_APP_HOME/mods/$name"
    if [[ -L "$target" ]]; then
      rm "$target"
    elif [[ -e "$target" ]]; then
      echo "Warning: $target already exists and is not a symlink; skipping." >&2
      continue
    fi
    ln -s "$mod_dir" "$target"
    echo "Linked mod       -> $target"
  done
fi

# Symlink project-coordinator skill
skill_target="$PI_SKILLS_DIR/project-coordinator"
if [[ -L "$skill_target" ]]; then
  rm "$skill_target"
elif [[ -e "$skill_target" ]]; then
  echo "Warning: $skill_target already exists and is not a symlink; skipping." >&2
else
  :
fi
if [[ ! -e "$skill_target" ]]; then
  ln -s "$REPO_DIR/skill/project-coordinator" "$skill_target"
  echo "Linked skill     -> $skill_target"
fi

# Also symlink into ~/.agents/skills/ so Antigravity (agy) discovers it natively
agents_skill_target="$AGENTS_SKILLS_DIR/project-coordinator"
if [[ -L "$agents_skill_target" ]]; then
  rm "$agents_skill_target"
elif [[ -e "$agents_skill_target" ]]; then
  echo "Warning: $agents_skill_target already exists and is not a symlink; skipping." >&2
fi
if [[ ! -e "$agents_skill_target" ]]; then
  ln -s "$REPO_DIR/skill/project-coordinator" "$agents_skill_target"
  echo "Linked agy skill -> $agents_skill_target"
fi

# Symlink herdr-coordinator Pi extension
ext_target="$PI_EXTENSIONS_DIR/herdr-coordinator.ts"
if [[ -L "$ext_target" ]]; then
  rm "$ext_target"
elif [[ -e "$ext_target" ]]; then
  echo "Warning: $ext_target already exists and is not a symlink; skipping." >&2
fi
if [[ ! -e "$ext_target" ]]; then
  ln -s "$REPO_DIR/extension/herdr-coordinator.ts" "$ext_target"
  echo "Linked extension -> $ext_target"
fi
