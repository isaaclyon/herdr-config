// Compact, worktree-aware Project Switcher for the Project Coordinator layout.
// - One dense row per project (no redundant "1" tab rows)
// - Nests git worktree spaces under their parent space (or a compact virtual repo header)
// - Shows a computer icon on the far left for remote-machine projects
// - Sorts groups by urgency (blocked/done -> working -> idle), with keyboard navigation

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import {
  spaces,
  panes,
  terminals,
  agents,
  props,
  closeOverlay,
  run,
  theme,
  home,
  checking,
} from "herdr";

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

function slugify(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function shortPath(p) {
  if (!p) return "";
  const h = home();
  return p === h ? "~" : p.startsWith(h + "/") ? "~" + p.slice(h.length) : p;
}

function basename(p) {
  if (!p) return "";
  const clean = p.replace(/\/+$/, "");
  const i = clean.lastIndexOf("/");
  return i >= 0 ? clean.slice(i + 1) : clean;
}

function urgencyRank(status) {
  if (status === "blocked" || status === "error") return 0;
  if (status === "done") return 1;
  if (status === "working") return 2;
  return 3;
}

function bestStatus(a, b) {
  return urgencyRank(a) <= urgencyRank(b) ? a : b;
}

// Detect if a folder is a git worktree and infer its parent repo path / name.
function detectWorktreeParent(folder) {
  if (!folder) return null;
  const clean = folder.replace(/\/+$/, "");

  // Pattern 1: <repo>/.worktrees/<wt> or <repo>/.claude/worktrees/<wt> or <repo>/worktrees/<wt>
  const nested = clean.match(/^(.*)\/(?:\.worktrees|\.claude\/worktrees)\/[^/]+$/);
  if (nested && nested[1]) {
    return { repoPath: nested[1], repoName: basename(nested[1]) };
  }

  // Pattern 2: .../.herdr/worktrees/<repo>/<wt> or .../worktrees/<repo>/<wt>
  const central = clean.match(/\/worktrees\/([^/]+)\/[^/]+$/);
  if (central && central[1]) {
    return { repoPath: null, repoName: central[1] };
  }

  return null;
}

function buildProjects() {
  const allSpaces = spaces();
  const allPanes = panes();
  const allTerms = terminals();
  const agentMap = new Map(agents().map((a) => [a.address, a]));

  return allSpaces.map((space) => {
    const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
    const spacePanes = allPanes.filter((p) => tabIds.has(p.tab));
    const paneAddrs = new Set(spacePanes.map((p) => p.terminal).filter(Boolean));
    const lead = spacePanes.find((p) => p.focused) ?? spacePanes[0] ?? null;
    const repo = lead?.cwd || space.folder || null;
    const branch = lead?.branch || space.branch || null;
    const projectSlug = slugify(space.name || (repo ? basename(repo) : "project"));

    const workers = allTerms.filter((term) => {
      const labels = term.labels ?? {};
      if (labels.project && labels.project === projectSlug) {
        if (labels.role === "worker") return true;
        return !paneAddrs.has(term.address);
      }
      if (term.parent && paneAddrs.has(term.parent) && !paneAddrs.has(term.address)) {
        return true;
      }
      return false;
    });

    let status = space.status || "idle";
    let workingWorkers = 0;
    let blockedWorkers = 0;
    for (const w of workers) {
      if (w.state && w.state !== "live") continue;
      const st = agentMap.get(w.address)?.status ?? w.status ?? "idle";
      status = bestStatus(status, st);
      if (st === "working") workingWorkers++;
      if (st === "blocked" || st === "error") blockedWorkers++;
    }

    const wtParent = detectWorktreeParent(repo);

    return {
      id: space.id,
      name: space.name,
      active: Boolean(space.active),
      machine: space.machine || null,
      repo,
      branch,
      status,
      workerCount: workers.length,
      workingWorkers,
      blockedWorkers,
      wtParent,
    };
  });
}

// Build hierarchical entries:
// - Parent spaces with their nested worktree spaces underneath
// - Virtual repo headers for worktree spaces whose main repo isn't open as its own space
// - Standalone spaces
function buildHierarchy(all, query) {
  const q = query.trim().toLowerCase();

  // Map non-worktree spaces by (machine + repoPath) and (machine + repoName lower)
  const parentsByPath = new Map();
  const parentsByName = new Map();
  const nonWorktrees = [];
  const worktrees = [];

  for (const p of all) {
    if (p.wtParent) {
      worktrees.push(p);
    } else {
      nonWorktrees.push(p);
      const m = p.machine ?? "";
      if (p.repo) {
        const clean = p.repo.replace(/\/+$/, "");
        parentsByPath.set(`${m}::${clean}`, p);
        parentsByName.set(`${m}::${basename(clean).toLowerCase()}`, p);
      }
      parentsByName.set(`${m}::${p.name.toLowerCase()}`, p);
    }
  }

  // Group nodes: { parent: Project|null, virtualTitle?: string, machine: string|null, children: Project[] }
  const groupsByKey = new Map();
  for (const p of nonWorktrees) {
    groupsByKey.set(`space:${p.id}`, {
      key: `space:${p.id}`,
      parent: p,
      machine: p.machine,
      children: [],
    });
  }

  for (const wt of worktrees) {
    const m = wt.machine ?? "";
    const { repoPath, repoName } = wt.wtParent;
    let host = null;
    if (repoPath) host = parentsByPath.get(`${m}::${repoPath.replace(/\/+$/, "")}`) ?? null;
    if (!host && repoName) host = parentsByName.get(`${m}::${repoName.toLowerCase()}`) ?? null;

    if (host) {
      groupsByKey.get(`space:${host.id}`).children.push(wt);
    } else {
      const vKey = `virtual:${m}::${(repoPath || repoName).toLowerCase()}`;
      if (!groupsByKey.has(vKey)) {
        groupsByKey.set(vKey, {
          key: vKey,
          parent: null,
          virtualTitle: repoName || basename(repoPath),
          virtualPath: repoPath,
          machine: wt.machine,
          children: [],
        });
      }
      groupsByKey.get(vKey).children.push(wt);
    }
  }

  const matches = (p, extra = "") => {
    if (!q) return true;
    const hay = `${p.name} ${p.machine ?? ""} ${p.branch ?? ""} ${p.repo ?? ""} ${extra}`.toLowerCase();
    return hay.includes(q);
  };

  // Filter & compute group urgency
  const groups = [];
  for (const g of groupsByKey.values()) {
    const groupHint = g.virtualTitle || g.parent?.name || "";
    const parentMatches = g.parent ? matches(g.parent, groupHint) : false;
    const matchedChildren = g.children.filter((c) => matches(c, groupHint));

    if (q) {
      if (!parentMatches && matchedChildren.length === 0) continue;
    }

    const visibleChildren = q && !parentMatches ? matchedChildren : g.children;
    // Sort children by urgency
    visibleChildren.sort((a, b) => urgencyRank(a.status) - urgencyRank(b.status));

    let groupStatus = g.parent ? g.parent.status : "idle";
    for (const c of visibleChildren) {
      groupStatus = bestStatus(groupStatus, c.status);
    }

    groups.push({
      ...g,
      children: visibleChildren,
      status: groupStatus,
    });
  }

  // Sort groups by urgency (blocked/done -> working -> idle), preserving relative order on ties
  groups.sort((a, b) => urgencyRank(a.status) - urgencyRank(b.status));

  // Bucket into Attention / Working / Projects sections
  const attention = [];
  const working = [];
  const rest = [];
  for (const g of groups) {
    if (g.status === "blocked" || g.status === "error" || g.status === "done") {
      attention.push(g);
    } else if (g.status === "working") {
      working.push(g);
    } else {
      rest.push(g);
    }
  }

  const sections = [];
  if (attention.length) sections.push({ key: "attention", label: "Needs attention", groups: attention });
  if (working.length) sections.push({ key: "working", label: "Working", groups: working });
  if (rest.length) sections.push({ key: "projects", label: "Projects", groups: rest });

  const flat = [];
  for (const s of sections) {
    for (const g of s.groups) {
      if (g.parent) flat.push(g.parent);
      for (const c of g.children) flat.push(c);
    }
  }

  return { sections, flat };
}

export default class CoordPicker extends View {
  init(_props, cx) {
    this.query = "";
    this.selected = 0;
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ value: "", placeholder: "Switch project or worktree…" });
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.selected = 0;
      cx.notify();
    });
    this.input.on("submit", () => this.chooseSelected());
    this.input.focus();
    if (!checking()) cx.timer.after(50, () => this.input.focus());
    this.handle = cx.focus_handle();
  }

  getData() {
    return buildHierarchy(buildProjects(), this.query);
  }

  selectSpace(id) {
    closeOverlay(props().overlay);
    run("space.select", { id });
  }

  chooseSelected() {
    const { flat } = this.getData();
    const item = flat[Math.min(this.selected, Math.max(0, flat.length - 1))];
    if (item) this.selectSpace(item.id);
  }

  onKey(e, cx) {
    const { flat } = this.getData();
    if (e.key === "escape") {
      closeOverlay(props().overlay);
      cx.stop_propagation();
      return;
    }
    if (e.key === "down" || (e.key === "n" && e.modifiers?.control)) {
      if (flat.length) {
        this.selected = (this.selected + 1) % flat.length;
        cx.notify();
      }
      cx.stop_propagation();
      return;
    }
    if (e.key === "up" || (e.key === "p" && e.modifiers?.control)) {
      if (flat.length) {
        this.selected = (this.selected - 1 + flat.length) % flat.length;
        cx.notify();
      }
      cx.stop_propagation();
      return;
    }
    if (e.key === "enter") {
      this.chooseSelected();
      cx.stop_propagation();
    }
  }

  renderRow(p, idx, t, { hasAnyRemote, nested }) {
    const isSel = idx === this.selected;
    const st = p.status;
    const statusColor = st === "idle" ? t.dim : t[st] ?? t.dim;
    const glyph = st === "working" ? SPIN[0] : st === "idle" ? "○" : "●";

    const threadLabel =
      p.workerCount > 0
        ? p.blockedWorkers > 0
          ? `${p.workerCount}t · ${p.blockedWorkers} blocked`
          : p.workingWorkers > 0
            ? `${p.workerCount}t · ${p.workingWorkers} active`
            : `${p.workerCount}t`
        : null;

    const showBranch = Boolean(p.branch) && p.branch !== p.name;
    const showPath = !nested && !showBranch && Boolean(p.repo);

    return h_flex()
      .id(`cp-${p.id}`)
      .h(nested ? 30 : 34)
      .px(8)
      .gap(8)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .bg(isSel ? t.selected : "#00000000")
      .hover((s) => s.bg(isSel ? t.selected : t.hover))
      .on_click(() => this.selectSpace(p.id))
      // Far-left computer icon column (only shown on top-level rows; nested rows align under parent)
      .when(hasAnyRemote, (el) =>
        el.child(
          div()
            .w(14)
            .flex_none()
            .flex()
            .items_center()
            .justify_center()
            .text_color(t.muted)
            .when(!nested && Boolean(p.machine), (iconEl) =>
              iconEl.child(svg("mods/coord-picker/computer.svg").size(13)),
            ),
        ),
      )
      // Tree connector for nested worktrees
      .when(nested, (el) =>
        el.child(
          div()
            .w(16)
            .flex_none()
            .text_size(12)
            .text_color(t.dim)
            .child("└"),
        ),
      )
      // Status glyph
      .child(
        div()
          .w(14)
          .flex_none()
          .text_size(12)
          .text_color(statusColor)
          .when(st === "working", (el) => el.frames(SPIN, 90))
          .child(glyph),
      )
      // Project / worktree name
      .child(
        div()
          .flex_none()
          .max_w(200)
          .truncate()
          .text_size(nested ? 12.5 : 13)
          .when(p.active || isSel || !nested, (el) => el.font_semibold())
          .text_color(nested ? (p.active || isSel ? t.foreground : t.muted) : t.foreground)
          .child(p.name),
      )
      // Current badge
      .when(p.active, (el) =>
        el.child(
          div()
            .flex_none()
            .px(5)
            .py(1)
            .rounded(4)
            .bg(t.raised)
            .text_size(10)
            .text_color(t.accent)
            .child("current"),
        ),
      )
      // Branch pill (only if different from name)
      .when(showBranch, (el) =>
        el.child(
          div()
            .flex_shrink(1)
            .min_w(0)
            .truncate()
            .px(6)
            .py(1)
            .rounded(5)
            .bg(t.raised)
            .text_size(11)
            .text_color(t.muted)
            .child(p.branch),
        ),
      )
      // Short repo path (only for standalone top-level spaces without a distinct branch)
      .when(showPath, (el) =>
        el.child(
          div()
            .flex_shrink(1)
            .min_w(0)
            .truncate()
            .text_size(11.5)
            .text_color(t.dim)
            .child(shortPath(p.repo)),
        ),
      )
      .child(div().flex_1())
      // Worker threads pill
      .when(Boolean(threadLabel), (el) =>
        el.child(
          div()
            .flex_none()
            .px(6)
            .py(1)
            .rounded(5)
            .border_1()
            .border_color(p.blockedWorkers > 0 ? t.blocked : t.border)
            .text_size(11)
            .text_color(p.blockedWorkers > 0 ? t.blocked : t.muted)
            .child(threadLabel),
        ),
      )
      // Status label when non-idle
      .when(st !== "idle", (el) =>
        el.child(
          div()
            .flex_none()
            .text_size(11)
            .text_color(statusColor)
            .child(st === "blocked" ? "needs you" : st === "done" ? "done" : st),
        ),
      );
  }

  render() {
    const t = theme();
    const { sections, flat } = this.getData();
    if (this.selected >= flat.length) this.selected = Math.max(0, flat.length - 1);
    const hasAnyRemote = flat.some((p) => Boolean(p.machine));

    let flatIdx = 0;
    const rows = [];

    for (const sec of sections) {
      let secCount = 0;
      for (const g of sec.groups) secCount += (g.parent ? 1 : 0) + g.children.length;

      rows.push(
        h_flex()
          .pt(rows.length === 0 ? 2 : 8)
          .pb(3)
          .px(8)
          .gap(6)
          .items_center()
          .child(
            div()
              .text_size(10.5)
              .font_semibold()
              .text_color(t.dim)
              .child(sec.label.toUpperCase()),
          )
          .child(div().text_size(10.5).text_color(t.dim).child(String(secCount))),
      );

      for (const g of sec.groups) {
        if (g.parent) {
          rows.push(this.renderRow(g.parent, flatIdx++, t, { hasAnyRemote, nested: false }));
        } else {
          // Virtual repo header for orphaned worktrees (parent repo has no open space)
          rows.push(
            h_flex()
              .pt(4)
              .pb(1)
              .px(8)
              .gap(8)
              .items_center()
              .when(hasAnyRemote, (el) =>
                el.child(
                  div()
                    .w(14)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_color(t.muted)
                    .when(Boolean(g.machine), (iconEl) =>
                      iconEl.child(svg("mods/coord-picker/computer.svg").size(13)),
                    ),
                ),
              )
              .child(div().text_size(12.5).font_semibold().text_color(t.muted).child(g.virtualTitle))
              .when(Boolean(g.machine), (el) =>
                el.child(
                  div()
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .bg(t.raised)
                    .text_size(10.5)
                    .text_color(t.dim)
                    .child(g.machine),
                ),
              )
              .child(
                div()
                  .text_size(11)
                  .text_color(t.dim)
                  .child(`${g.children.length} worktree${g.children.length === 1 ? "" : "s"}`),
              ),
          );
        }

        for (const child of g.children) {
          rows.push(this.renderRow(child, flatIdx++, t, { hasAnyRemote, nested: true }));
        }
      }
    }

    return v_flex()
      .id("coord-picker-root")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .size_full()
      .p(12)
      .gap(8)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            div()
              .flex_1()
              .child(
                Input.new(this.input)
                  .h(34)
                  .px(10)
                  .rounded(8)
                  .border_1()
                  .border_color(t.accent)
                  .bg(t.background)
                  .text_size(13)
                  .text_color(t.foreground),
              ),
          )
          .child(
            div()
              .id("cp-new-space")
              .flex_none()
              .h(34)
              .px(10)
              .rounded(8)
              .border_1()
              .border_color(t.border)
              .bg(t.raised)
              .flex()
              .items_center()
              .text_size(12)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click(() => {
                closeOverlay(props().overlay);
                run("space.new");
              })
              .child("+ New"),
          ),
      )
      .child(
        v_flex()
          .id("cp-list")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .track_scroll(this.scroll)
          .gap(2)
          .when(rows.length === 0, (el) =>
            el.child(
              div()
                .p(16)
                .text_size(12.5)
                .text_color(t.dim)
                .child("No matching projects"),
            ),
          )
          .when(rows.length > 0, (el) => el.children(rows)),
      )
      .child(
        h_flex()
          .pt(4)
          .px(4)
          .border_t(1)
          .border_color(t.border)
          .gap(12)
          .text_size(11)
          .text_color(t.dim)
          .child("↑↓ navigate")
          .child("↵ switch")
          .child("⌘. / Esc close"),
      );
  }
}
