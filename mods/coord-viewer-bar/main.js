// Header bar above the live worker terminal in the RHS viewer.
// Shows Back button, thread status, title, branch, model/thinking badge, Keep as tab, and Cleanup.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  terminals,
  agents,
  spaces,
  panes,
  shared,
  setShared,
  run,
  exec,
  notify,
  theme,
  home,
} from "herdr";
import { openThreadInViewer, shownTerminal } from "./viewer.js";

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const STATUS_WORD = { working: "working", blocked: "needs you", done: "done", idle: "idle" };

function shortModel(m) {
  if (!m) return "";
  const parts = String(m).split("/");
  return parts[parts.length - 1];
}

export default class CoordViewerBar extends View {
  init() {
    this.cleaning = false;
    this.lastSpaceId = null;
  }

  back() {
    run("layout.select", { stack: "rhs", child: "threads" });
  }

  cleanup(addr, force, cx) {
    if (this.cleaning || !addr) return;
    this.cleaning = true;
    cx.notify();
    const slash = addr.indexOf("/");
    const machine = slash > 0 ? addr.slice(0, slash) : null;
    const localAddr = machine ? addr.slice(slash + 1) : addr;
    const args = force ? [localAddr, "--force"] : [localAddr];
    cx.spawn(async (cx) => {
      try {
        const r = await exec(
          "sh",
          ["-lc", 'exec "$HOME/.pi/agent/skills/project-coordinator/cleanup-thread.sh" "$@"', "_", ...args],
          { ...(machine ? { on: machine } : {}), timeout: 30000 },
        );
        if (r.code === 0) {
          notify({ title: "Thread cleaned up", body: `Removed ${addr} and its worktree.`, level: "info" });
          run("layout.select", { stack: "rhs", child: "threads" });
        } else {
          notify({
            title: "Cleanup refused",
            body: (r.stderr || r.stdout || "Could not clean up thread.").trim(),
            level: "warning",
          });
        }
      } catch (err) {
        notify({ title: "Cleanup failed", body: String(err), level: "error" });
      } finally {
        this.cleaning = false;
        cx.notify();
      }
    });
  }

  render(cx) {
    const t = theme();
    const activeSpace = spaces().find((s) => s.active) ?? null;
    const pending = shared("coord.openThread");
    const request = pending?.space === activeSpace?.id ? pending : null;
    if (!request && activeSpace && this.lastSpaceId && this.lastSpaceId !== activeSpace.id) {
      // A worker request for the new project can bring this bar back into view.
      this.back();
    }
    this.lastSpaceId = activeSpace?.id ?? null;

    if (request && !this.opening) {
      this.opening = true;
      cx.spawn(async (cx) => {
        try {
          setShared("coord.openThread", null);
          await openThreadInViewer(request.addr, request.space, cx);
        } catch (err) {
          if (spaces().find((s) => s.active)?.id === request.space) this.back();
          notify({ title: "Could not open thread", body: String(err), level: "error" });
        } finally {
          this.opening = false;
          cx.notify();
        }
      });
    }

    const opening = Boolean(request || this.opening);
    const addr = opening ? null : shownTerminal();
    const term = addr ? terminals().find((x) => x.address === addr) : null;
    const agent = addr ? agents().find((a) => a.address === addr) : null;
    const st = agent?.status ?? term?.status ?? (term?.state === "finished" ? "done" : null);
    const labels = term?.labels ?? {};
    const title = opening ? "Opening thread…" : labels.task || term?.name || addr || "Thread";
    const branch = labels.branch || null;
    const model = shortModel(labels.model);
    const thinking = labels.thinking || "";
    const modelBadge = [model, thinking].filter(Boolean).join(" · ");
    const hasPane = addr ? panes().some((p) => p.terminal === addr) : false;

    const glyph = st === "working" ? SPIN[0] : st === "idle" ? "○" : st ? "●" : "·";

    const btn = (id, label, onClick, danger = false) =>
      div()
        .id(id)
        .flex_none()
        .px(8)
        .py(3)
        .rounded(6)
        .border_1()
        .border_color(danger ? t.blocked : t.border)
        .bg(t.raised)
        .text_size(11.5)
        .text_color(danger ? t.blocked : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(danger ? t.blocked : t.foreground))
        .on_click(onClick)
        .child(label);

    return h_flex()
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .text_size(12)
      .child(btn("cvb-back", "← Threads", () => this.back()))
      .child(
        div()
          .w(12)
          .flex_none()
          .text_color(t[st] ?? t.dim)
          .when(st === "working", (el) => el.frames(SPIN, 90))
          .child(glyph),
      )
      .child(div().min_w(0).truncate().font_semibold().text_color(t.foreground).child(title))
      .when(Boolean(st), (el) =>
        el.child(div().flex_none().text_size(11).text_color(t[st] ?? t.dim).child(STATUS_WORD[st] ?? st)),
      )
      .when(Boolean(branch), (el) =>
        el.child(
          div()
            .flex_none()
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
            .flex_none()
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
      .child(div().flex_1())
      .when(Boolean(addr) && !hasPane && term?.state === "live", (el) =>
        el.child(
          btn("cvb-keep", "↗ Tab", () => {
            run("terminal.keep", { terminal: addr });
          }),
        ),
      )
      .when(Boolean(addr), (el) =>
        el.child(
          btn("cvb-cleanup", this.cleaning ? "Cleaning…" : "Cleanup", (_e, cx) => this.cleanup(addr, false, cx), true),
        ),
      );
  }
}
