# herdr-config

Personal [Herdr](https://github.com/herdr-dev) configuration, layouts, mods, and the **Project Coordinator** workflow for `pi-bolt`.

## What's inside

- **`layouts/coordinator.json`** — No-sidebar, 50/50 split layout: interactive Coordinator `pi-bolt` terminal on the left, live worker thread list & interactive thread viewer on the right, with a minimal top bar.
- **`mods/`** — Custom Herdr UI mods:
  - `coord-bar` — Top bar with project switcher pill, repo/branch status, Start Coordinator button, `MEMORY N/150` badge, and `+ Thread`. It also remembers which thread each project had open in the viewer and reopens it when you switch back.
  - `coord-picker` — Compact, keyboard-first project switcher (`Cmd+.`) grouping projects by status (`Needs attention` → `Working` → `Projects`), nesting git worktrees under their parent repo, and indicating remote machines.
  - `coord-threads` — Live worker list grouped by status with branch, `model · thinking` pill, elapsed time, and PR badges.
  - `coord-viewer-bar` / `coord-viewer-empty` — Header bar for the interactive worker terminal (back, promote to tab, cleanup).
  - `coord-memory` — Editor dialog for per-project `~/.herdr/projects/<project>/MEMORY.md` with a hard 150-line cap.
  - `coord-spawn` — Manual thread spawner dialog.
- **`skill/project-coordinator/`** — Coordinator skill (`SKILL.md`) and helper scripts (`spawn-thread.sh`, `cleanup-thread.sh`, `memory.sh`) for managing isolated git worktree workers via `hc`.
- **`extension/herdr-coordinator.ts`** — Tiny Pi extension that automatically enables Coordinator context when Herdr is in the `coordinator` layout (and stays a no-op outside it or inside worker threads). In the Coordinator pane it also blocks edits, builds, test runs, and commits so the work goes to worker threads; `/coord-direct` lifts the block for the current session. It also follows `hc events` for the Coordinator's worker threads and wakes the Coordinator with a short `[herdr] Worker … stopped` message when one finishes its turn (or blocks, errors, or exits without an hc note), so it reports back without being nudged.

## Install

Local machine (Herdr GUI + skill + Pi extension):

```bash
./install.sh
```

Remote machine (headless — skill + Pi extension only):

```bash
./install.sh --remote
```

This copies `layouts/coordinator.json` into `~/.config/herdr-app/layouts/` (local only) and symlinks the mods, skill, and Pi extension into place so edits hot-reload immediately.

Optional keybinding in `~/.config/herdr-app/keys.json` under `"layout:coordinator"`:

```json
{
  "layout:coordinator": {
    "cmd-.": "mod.open:coord-picker"
  }
}
```

## Security

Secret scanning runs via [gitleaks](https://github.com/gitleaks/gitleaks) in GitHub Actions (`.github/workflows/gitleaks.yml`) and locally via `.githooks/pre-commit`.
