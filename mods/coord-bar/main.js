// Top bar for the Project Coordinator layout.
// Inherits global Herdr theme(). Draggable titlebar with Project switcher,
// repo/branch info, Launch Coordinator action, MEMORY.md line counter, and + New Thread.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  spaces,
  panes,
  terminals,
  run,
  exec,
  theme,
  home,
  readTextFile,
  openOverlay,
  shared,
  setShared,
  notify,
  nextCommand,
  checking,
  window as win,
} from "herdr";
import { openThreadInViewer } from "./viewer.js";

const MAX_MEMORY_LINES = 150;
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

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

function own(el) {
  return el
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_mouse_down("right", (_e, cx) => cx.stop_propagation());
}

function shortPath(p, machine) {
  if (!p) return "";
  if (machine) {
    return p.replace(/^\/(?:home|Users)\/[^/]+(?=\/|$)/, "~");
  }
  const h = home();
  return p === h ? "~" : p.startsWith(h + "/") ? "~" + p.slice(h.length) : p;
}

function activeSpaceInfo() {
  const space = spaces().find((s) => s.active) ?? spaces()[0] ?? null;
  if (!space) return { space: null, machine: null, project: "", repo: null, branch: null, hasCoordinator: false, coordAddr: null };
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const spacePanes = panes().filter((p) => tabIds.has(p.tab));
  const activeTab = space.tabs?.find((t) => t.active) ?? space.tabs?.[0] ?? null;
  const activeTabPanes = activeTab ? spacePanes.filter((p) => p.tab === activeTab.id) : [];
  const lead = activeTabPanes.find((p) => p.focused) ?? activeTabPanes[0] ?? spacePanes[0] ?? null;

  const machine = space.machine ?? null;
  const repo = lead?.cwd || space.folder || null;
  const branch = lead?.branch || space.branch || null;
  const project = resolveProjectSlug(space.name, repo);

  // Check if any pane in the active tab is running pi-bolt / pi / an agent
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
    branch,
    hasCoordinator: Boolean(coordPane),
    coordAddr: coordPane?.terminal ?? lead?.terminal ?? null,
  };
}

export default class CoordBar extends View {
  init(_props, cx) {
    this.memKey = null;
    this.memLines = 0;
    this.memExists = false;
    if (checking()) return;
    this.listenCommands(cx);
    this.refreshMemory(cx);
    cx.timer.every(5000, (cx) => {
      if (win()?.visible === false) return;
      this.refreshMemory(cx);
    });
  }

  openProjectPicker() {
    run("mod.open", { name: "coord-picker" });
  }

  listenCommands(cx) {
    cx.spawn(async (cx) => {
      while (true) {
        const cmd = await nextCommand();
        if (cmd === "pick-project") {
          this.openProjectPicker();
        } else if (cmd === "open-thread") {
          const addr = shared("coord.openThread");
          if (!addr) continue;
          setShared("coord.openThread", null);
          try {
            await openThreadInViewer(addr, cx);
          } catch (err) {
            notify({ title: "Could not open thread", body: String(err), level: "error" });
          }
        }
      }
    });
  }

  refreshMemory(cx) {
    const { project, machine } = activeSpaceInfo();
    if (!project) return;
    const key = `${machine || ""}:${project}`;
    this.memKey = key;
    cx.spawn(async (cx) => {
      try {
        let text = null;
        if (machine) {
          const r = await exec(
            "sh",
            ["-lc", 'f="$HOME/.herdr/projects/$1/MEMORY.md"; if [ -f "$f" ]; then printf "1\\n"; cat "$f"; else printf "0\\n"; fi', "_", project],
            { on: machine, timeout: 8000 },
          );
          if (r.code === 0 && r.stdout.startsWith("1\n")) {
            text = r.stdout.slice(2);
          }
        } else {
          const path = `${home()}/.herdr/projects/${project}/MEMORY.md`;
          text = await readTextFile(path);
        }
        if (this.memKey !== key) return;
        if (text === null) {
          this.memExists = false;
          this.memLines = 0;
        } else {
          this.memExists = true;
          this.memLines = text.length === 0 ? 0 : text.replace(/\n$/, "").split("\n").length;
        }
      } catch {
        if (this.memKey !== key) return;
        this.memExists = false;
        this.memLines = 0;
      }
      cx.notify();
    });
  }

  launchCoordinator(info) {
    if (!info.space) return;
    const argv = ["env", "HERDR_COORDINATOR=1", "pi-bolt", "--name", `coord-${info.project}`];
    run("tab.new", {
      space: info.space.id,
      name: "Coordinator",
      ...(info.repo ? { folder: info.repo } : {}),
      argv,
    });
  }

  openMemory(info) {
    openOverlay({
      mod: "coord-memory",
      kind: "dialog",
      width: 700,
      height: 540,
      props: { project: info.project, machine: info.machine },
    });
  }

  openSpawn(info) {
    openOverlay({
      mod: "coord-spawn",
      kind: "dialog",
      width: 560,
      height: 460,
      props: {
        project: info.project,
        repo: info.repo,
        parent: info.coordAddr,
        machine: info.machine,
      },
    });
  }

  render(cx) {
    const t = theme();
    const w = win() ?? {};
    const info = activeSpaceInfo();
    if (!info.space) {
      return h_flex().size_full().items_center().px(12).text_size(13).text_color(t.muted).child("No project space");
    }

    const memKey = `${info.machine || ""}:${info.project}`;
    if (!checking() && this.memKey !== memKey) {
      this.refreshMemory(cx);
    }

    const st = info.space.status;
    const dotColor = st && st !== "idle" ? t[st] ?? t.dim : null;
    const memOver = this.memLines > MAX_MEMORY_LINES;
    const memWarn = this.memLines >= 135;
    const memColor = memOver ? t.blocked : memWarn ? t.working : t.muted;

    const pillBtn = (id, label, onClick, accent = false) =>
      own(h_flex())
        .id(id)
        .flex_none()
        .h(28)
        .px(10)
        .gap(6)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(accent ? t.solid : t.border)
        .bg(accent ? t.solid : t.surface)
        .text_size(12)
        .font_medium()
        .text_color(accent ? t.solid_foreground : t.foreground)
        .cursor_pointer()
        .hover((s) => (accent ? s.opacity(0.9) : s.bg(t.raised)))
        .on_click(onClick)
        .child(label);

    return h_flex()
      .size_full()
      .gap(8)
      .items_center()
      .when(w.platform === "macos" && w.titlebar === "none" && !w.fullscreen, (el) => el.pl(72))
      // Project switcher pill
      .child(
        own(h_flex())
          .id("cb-project")
          .flex_none()
          .h(30)
          .pl(10)
          .pr(12)
          .gap(8)
          .items_center()
          .rounded_full()
          .border_1()
          .border_color(t.border)
          .bg(t.surface)
          .cursor_pointer()
          .text_size(13)
          .hover((s) => s.bg(t.raised))
          .on_click(() => this.openProjectPicker())
          .when(Boolean(dotColor), (el) =>
            el.child(
              div()
                .w(8)
                .h(8)
                .rounded_full()
                .bg(dotColor)
                .when(st === "working", (d) => d.loop("opacity", { from: 0.4, to: 1, period: 1100 })),
            ),
          )
          .when(!dotColor, (el) =>
            el.child(div().w(7).h(7).rounded_full().border_1().border_color(t.dim)),
          )
          .child(div().max_w(200).truncate().font_semibold().text_color(t.foreground).child(info.space.name))
          .child(div().text_size(11).text_color(t.dim).child("▾")),
      )
      // Repo path + branch
      .when(Boolean(info.repo || info.branch), (el) =>
        el.child(
          h_flex()
            .min_w(0)
            .flex_shrink(1)
            .gap(6)
            .items_center()
            .text_size(12)
            .when(Boolean(info.machine), (m) =>
              m.child(
                div()
                  .flex_none()
                  .px(7)
                  .py(2)
                  .rounded(6)
                  .border_1()
                  .border_color(t.border)
                  .text_color(t.dim)
                  .child(info.machine),
              ),
            )
            .when(Boolean(info.branch), (b) =>
              b.child(
                div()
                  .flex_none()
                  .px(7)
                  .py(2)
                  .rounded(6)
                  .bg(t.raised)
                  .text_color(t.muted)
                  .child(info.branch),
              ),
            )
            .when(Boolean(info.repo), (r) =>
              r.child(div().truncate().text_color(t.dim).child(shortPath(info.repo, info.machine))),
            ),
        ),
      )
      .child(div().flex_1())
      // Launch Coordinator button when active tab has no pi-bolt running
      .when(!info.hasCoordinator, (el) =>
        el.child(pillBtn("cb-start-coord", "▶ Start Coordinator", () => this.launchCoordinator(info), true)),
      )
      // MEMORY.md counter badge
      .child(
        own(h_flex())
          .id("cb-memory")
          .flex_none()
          .h(28)
          .px(9)
          .gap(5)
          .items_center()
          .rounded(8)
          .border_1()
          .border_color(memOver ? t.blocked : t.border)
          .bg(t.surface)
          .text_size(11.5)
          .text_color(memColor)
          .cursor_pointer()
          .hover((s) => s.bg(t.raised).text_color(t.foreground))
          .on_click(() => this.openMemory(info))
          .child(div().font_medium().child("MEMORY"))
          .child(div().text_color(memOver ? t.blocked : t.dim).child(`${this.memLines}/${MAX_MEMORY_LINES}`)),
      )
      // + New Thread button
      .child(pillBtn("cb-new-thread", "+ Thread", () => this.openSpawn(info), false))
      // Command palette button
      .child(
        own(h_flex())
          .id("cb-palette")
          .flex_none()
          .w(28)
          .h(28)
          .items_center()
          .justify_center()
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.surface)
          .text_size(12)
          .text_color(t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.raised).text_color(t.foreground))
          .on_click(() => run("app.palette"))
          .child("⌘"),
      )
      .when(Boolean(w.buttons), (el) =>
        el.child(
          h_flex()
            .flex_none()
            .pl(4)
            .gap(6)
            .child(pillBtn("cb-min", "–", () => run("window.minimize")))
            .child(pillBtn("cb-max", w.maximized ? "❐" : "□", () => run("window.maximize")))
            .child(pillBtn("cb-close", "✕", () => run("window.close"))),
        ),
      );
  }
}
