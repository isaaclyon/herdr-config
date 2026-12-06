// RHS Thread List mod for the Project Coordinator layout.
// Lists all worker threads belonging to the active project space, grouped by status.
// Clicking a thread opens its live interactive pi-bolt terminal in the RHS viewer.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  spaces,
  panes,
  terminals,
  agents,
  layout,
  run,
  exec,
  theme,
  home,
  setShared,
  openOverlay,
  checking,
  window as win,
} from "herdr";

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const GROUPS = [
  { key: "blocked", label: "Needs you", colorKey: "blocked" },
  { key: "working", label: "Working", colorKey: "working" },
  { key: "done", label: "Finished", colorKey: "done" },
  { key: "idle", label: "Idle", colorKey: "dim" },
  { key: "exited", label: "Exited", colorKey: "dim" },
];

function slugify(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function resolveProjectSlug(spaceName, repoPath) {
  if (repoPath) {
    const wt = repoPath.match(/\/([^/]+)\/\.worktrees\/[^/]+/);
    if (wt) return slugify(wt[1]);
    const hwt = repoPath.match(/\/\.herdr\/worktrees\/([^/]+)\//);
    if (hwt) return slugify(hwt[1]);
  }
  return slugify(spaceName || (repoPath ? repoPath.split("/").pop() : "project"));
}

function shortModel(m) {
  if (!m) return "";
  const parts = String(m).split("/");
  return parts[parts.length - 1];
}

function formatAge(sinceMs) {
  if (!sinceMs || typeof sinceMs !== "number") return "";
  const sec = Math.max(0, Math.floor((Date.now() - sinceMs) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}

function setNode(node, id, fn) {
  if (!node) return false;
  if (node.id === id) {
    fn(node);
    return true;
  }
  if (Array.isArray(node.children)) {
    for (const c of node.children) {
      if (setNode(c, id, fn)) return true;
    }
  }
  return false;
}

function openThreadInViewer(addr) {
  setShared("coord.viewerTerminal", addr);
  const current = layout();
  if (current) {
    const next = JSON.parse(JSON.stringify(current));
    setNode(next, "viewer-term", (n) => {
      n.content = { terminal: addr };
    });
    setNode(next, "rhs", (n) => {
      n.active = "viewer";
    });
    run("layout.set", { layout: next });
  } else {
    run("layout.select", { stack: "rhs", child: "viewer" });
  }
  run("pane.focus", { terminal: addr });
}

function activeProjectContext() {
  const space = spaces().find((s) => s.active) ?? spaces()[0] ?? null;
  if (!space) {
    return { space: null, machine: null, project: "", repo: null, coordAddr: null, hasCoordinator: false, paneAddrs: new Set() };
  }
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const spacePanes = panes().filter((p) => tabIds.has(p.tab));
  const paneAddrs = new Set(spacePanes.map((p) => p.terminal).filter(Boolean));
  const activeTab = space.tabs?.find((t) => t.active) ?? space.tabs?.[0] ?? null;
  const activeTabPanes = activeTab ? spacePanes.filter((p) => p.tab === activeTab.id) : [];
  const lead = activeTabPanes.find((p) => p.focused) ?? activeTabPanes[0] ?? spacePanes[0] ?? null;
  const machine = space.machine ?? null;
  const repo = lead?.cwd || space.folder || null;
  const project = resolveProjectSlug(space.name, repo);

  const allTerms = terminals();
  const coordPane = activeTabPanes.find((p) => {
    if (p.program?.agent) return true;
    const term = allTerms.find((t) => t.address === p.terminal);
    const argv0 = Array.isArray(term?.argv) ? String(term.argv[0] ?? "") : "";
    return argv0.includes("pi-bolt") || argv0 === "pi" || argv0.endsWith("/pi");
  });

  return {
    space,
    machine,
    project,
    repo,
    coordAddr: coordPane?.terminal ?? lead?.terminal ?? null,
    hasCoordinator: Boolean(coordPane),
    paneAddrs,
  };
}

function sameMachine(address, machine) {
  if (!address) return false;
  if (machine) return address.startsWith(`${machine}/`);
  return !address.includes("/");
}

function classifyStatus(term, agent) {
  if (term?.state && term.state !== "live") return "exited";
  const st = agent?.status ?? term?.status ?? null;
  if (st === "blocked" || st === "error") return "blocked";
  if (st === "working") return "working";
  if (st === "done") return "done";
  return "idle";
}

export default class CoordThreads extends View {
  init(_props, cx) {
    this.prsByBranch = {};
    this.lastRepo = null;
    if (checking()) return;
    this.refreshPRs(cx);
    cx.timer.every(30000, (cx) => {
      if (win()?.visible === false) return;
      this.refreshPRs(cx);
    });
  }

  refreshPRs(cx) {
    const { repo, machine } = activeProjectContext();
    if (!repo) return;
    const repoKey = `${machine || ""}:${repo}`;
    this.lastRepo = repoKey;
    cx.spawn(async (cx) => {
      try {
        const r = await exec(
          "gh",
          ["pr", "list", "--state", "open", "--limit", "50", "--json", "headRefName,number,isDraft,url"],
          { cwd: repo, ...(machine ? { on: machine } : {}), timeout: 8000 },
        );
        if (this.lastRepo !== repoKey) return;
        if (r.code === 0 && r.stdout.trim()) {
          const list = JSON.parse(r.stdout);
          const map = {};
          for (const pr of list) {
            if (pr.headRefName) map[pr.headRefName] = pr;
          }
          this.prsByBranch = map;
          cx.notify();
        }
      } catch {
        // gh unavailable or not a GitHub repo — ignore silently.
      }
    });
  }

  launchCoordinator(ctx) {
    if (!ctx.space) return;
    run("tab.new", {
      space: ctx.space.id,
      name: "Coordinator",
      ...(ctx.repo ? { folder: ctx.repo } : {}),
      argv: ["env", "HERDR_COORDINATOR=1", "pi-bolt", "--name", `coord-${ctx.project}`],
    });
  }

  openSpawn(ctx) {
    openOverlay({
      mod: "coord-spawn",
      kind: "dialog",
      width: 560,
      height: 460,
      props: {
        project: ctx.project,
        repo: ctx.repo,
        parent: ctx.coordAddr,
        machine: ctx.machine,
      },
    });
  }

  render(cx) {
    const t = theme();
    const ctx = activeProjectContext();
    const repoKey = ctx.repo ? `${ctx.machine || ""}:${ctx.repo}` : null;
    if (!checking() && repoKey && this.lastRepo !== repoKey) {
      this.prsByBranch = {};
      this.refreshPRs(cx);
    }

    const allAgents = new Map(agents().map((a) => [a.address, a]));
    const allTerms = terminals();

    // Find all worker threads for this project on the same machine:
    // 1. Explicitly labeled project=<slug> (role=worker or not a pane in this space)
    // 2. Or any child terminal whose parent is one of this space's panes (and not itself a pane)
    const workers = allTerms.filter((term) => {
      if (!sameMachine(term.address, ctx.machine)) return false;
      const labels = term.labels ?? {};
      if (labels.project && labels.project === ctx.project) {
        if (labels.role === "worker") return true;
        return !ctx.paneAddrs.has(term.address);
      }
      if (term.parent && ctx.paneAddrs.has(term.parent) && !ctx.paneAddrs.has(term.address)) {
        return true;
      }
      return false;
    });

    const grouped = new Map(GROUPS.map((g) => [g.key, []]));
    for (const term of workers) {
      const agent = allAgents.get(term.address) ?? null;
      const bucket = classifyStatus(term, agent);
      grouped.get(bucket).push({ term, agent, bucket });
    }

    const header = h_flex()
      .flex_none()
      .h(38)
      .px(12)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Threads"))
      .child(
        div()
          .px(6)
          .py(1)
          .rounded_full()
          .bg(t.raised)
          .text_size(11)
          .text_color(t.muted)
          .child(String(workers.length)),
      )
      .child(div().flex_1())
      .child(
        div()
          .id("ct-new")
          .px(9)
          .py(4)
          .rounded(7)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .text_size(11.5)
          .font_medium()
          .text_color(t.foreground)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.openSpawn(ctx))
          .child("+ New Thread"),
      );

    if (workers.length === 0) {
      return v_flex()
        .size_full()
        .bg(t.surface)
        .child(header)
        .child(
          v_flex()
            .flex_1()
            .items_center()
            .justify_center()
            .p(28)
            .gap(12)
            .child(div().text_size(14).font_semibold().text_color(t.foreground).child("No worker threads yet"))
            .child(
              div()
                .max_w(360)
                .text_size(12.5)
                .text_color(t.muted)
                .child(
                  ctx.hasCoordinator
                    ? "Ask the Coordinator on the left to spin up parallel worktree threads, or launch one directly."
                    : "Start a Coordinator session on the left to decompose tasks and spawn isolated worktree threads.",
                ),
            )
            .child(
              h_flex()
                .pt(6)
                .gap(8)
                .when(!ctx.hasCoordinator && Boolean(ctx.space), (el) =>
                  el.child(
                    div()
                      .id("ct-empty-start-coord")
                      .px(12)
                      .py(7)
                      .rounded(8)
                      .bg(t.solid)
                      .text_size(12.5)
                      .font_medium()
                      .text_color(t.solid_foreground)
                      .cursor_pointer()
                      .hover((s) => s.opacity(0.9))
                      .on_click(() => this.launchCoordinator(ctx))
                      .child("▶ Start Coordinator"),
                  ),
                )
                .child(
                  div()
                    .id("ct-empty-spawn")
                    .px(12)
                    .py(7)
                    .rounded(8)
                    .border_1()
                    .border_color(t.border)
                    .bg(t.raised)
                    .text_size(12.5)
                    .font_medium()
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click(() => this.openSpawn(ctx))
                    .child("+ New Thread"),
                ),
            ),
        );
    }

    const sections = [];
    for (const group of GROUPS) {
      const items = grouped.get(group.key);
      if (!items || items.length === 0) continue;

      sections.push(
        h_flex()
          .pt(10)
          .pb(4)
          .px(4)
          .gap(6)
          .items_center()
          .child(
            div()
              .text_size(11)
              .font_semibold()
              .text_color(t[group.colorKey] ?? t.dim)
              .child(group.label.toUpperCase()),
          )
          .child(div().text_size(11).text_color(t.dim).child(String(items.length))),
      );

      for (const { term, agent, bucket } of items) {
        const labels = term.labels ?? {};
        const title = labels.task || term.name || term.title || term.address;
        const branch = labels.branch || null;
        const model = shortModel(labels.model);
        const thinking = labels.thinking || "";
        const modelBadge = [model, thinking].filter(Boolean).join(" · ");
        const age = formatAge(agent?.since ?? term.since);
        const pr = branch ? this.prsByBranch[branch] : null;
        const glyph = bucket === "working" ? SPIN[0] : bucket === "idle" || bucket === "exited" ? "○" : "●";
        const statusColor = t[group.colorKey] ?? t.dim;

        sections.push(
          v_flex()
            .id(`thread-${term.address}`)
            .p(10)
            .gap(6)
            .rounded(9)
            .border_1()
            .border_color(bucket === "blocked" ? t.blocked : t.border)
            .bg(t.background)
            .cursor_pointer()
            .hover((s) => s.bg(t.raised).border_color(t.accent))
            .on_click(() => openThreadInViewer(term.address))
            // Row 1: status glyph + title + elapsed time
            .child(
              h_flex()
                .gap(8)
                .items_center()
                .child(
                  div()
                    .w(14)
                    .flex_none()
                    .text_size(12)
                    .text_color(statusColor)
                    .when(bucket === "working", (el) => el.frames(SPIN, 90))
                    .child(glyph),
                )
                .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().text_color(t.foreground).child(title))
                .when(Boolean(age), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(age)))
                .child(div().flex_none().text_size(11).text_color(t.dim).child(term.address)),
            )
            // Row 2: metadata pills (branch, model/thinking, PR)
            .child(
              h_flex()
                .pl(22)
                .gap(6)
                .items_center()
                .when(Boolean(branch), (el) =>
                  el.child(
                    div()
                      .px(6)
                      .py(1)
                      .rounded(5)
                      .bg(t.raised)
                      .text_size(11)
                      .text_color(t.muted)
                      .child(branch),
                  ),
                )
                .when(Boolean(modelBadge), (el) =>
                  el.child(
                    div()
                      .px(6)
                      .py(1)
                      .rounded(5)
                      .border_1()
                      .border_color(t.border)
                      .text_size(11)
                      .text_color(t.dim)
                      .child(modelBadge),
                  ),
                )
                .when(Boolean(pr), (el) =>
                  el.child(
                    div()
                      .px(6)
                      .py(1)
                      .rounded(5)
                      .bg(t.raised)
                      .text_size(11)
                      .text_color(pr.isDraft ? t.muted : t.done)
                      .child(`PR #${pr.number}${pr.isDraft ? " draft" : ""}`),
                  ),
                ),
            ),
        );
      }
    }

    return v_flex()
      .size_full()
      .bg(t.surface)
      .child(header)
      .child(
        v_flex()
          .id("ct-scroll")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .px(12)
          .pb(14)
          .gap(6)
          .children(sections),
      );
  }
}
