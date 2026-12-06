// Dialog overlay to manually spawn a new worktree worker thread from the UI.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import {
  props,
  closeOverlay,
  exec,
  layout,
  run,
  setShared,
  notify,
  theme,
  home,
} from "herdr";

const THINKING_LEVELS = ["default", "low", "medium", "high", "xhigh"];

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

export default class CoordSpawn extends View {
  init(_p, cx) {
    const p = props() ?? {};
    this.project = p.project || "project";
    this.repo = p.repo || "";
    this.parent = p.parent || "";
    this.machine = p.machine ?? null;
    this.thinking = "default";
    this.submitting = false;
    this.error = null;

    this.branchInput = InputState.new({ value: "", placeholder: "feat/my-task" });
    this.taskInput = InputState.new({ value: "", placeholder: "Short task summary for the thread card" });
    this.modelInput = InputState.new({ value: "", placeholder: "Optional (e.g. anthropic/claude-sonnet-4-5)" });
    this.promptInput = TextareaState.new({ value: "", placeholder: "Initial instructions for the worker…", rows: 5 });

    this.branchInput.on("change", (_e, cx) => { this.error = null; cx.notify(); });
    this.taskInput.on("change", (_e, cx) => { this.error = null; cx.notify(); });
    this.branchInput.focus();
    this.handle = cx.focus_handle();
  }

  submit(cx) {
    if (this.submitting) return;
    const branch = this.branchInput.value().trim().replace(/\s+/g, "-");
    const task = this.taskInput.value().trim();
    const model = this.modelInput.value().trim();
    const prompt = this.promptInput.value().trim();

    if (!this.repo) {
      this.error = "Active space has no git repository folder.";
      cx.notify();
      return;
    }
    if (!branch) {
      this.error = "Branch name is required.";
      cx.notify();
      return;
    }
    if (!task) {
      this.error = "Task summary is required.";
      cx.notify();
      return;
    }

    this.submitting = true;
    this.error = null;
    cx.notify();

    const localParent =
      this.machine && this.parent && this.parent.startsWith(`${this.machine}/`)
        ? this.parent.slice(this.machine.length + 1)
        : this.parent;
    const args = [
      "--project", this.project,
      "--repo", this.repo,
      "--branch", branch,
      "--task", task,
    ];
    if (model) args.push("--model", model);
    if (this.thinking !== "default") args.push("--thinking", this.thinking);
    if (localParent) args.push("--parent", localParent);
    if (prompt) args.push("--prompt", prompt);

    cx.spawn(async (cx) => {
      try {
        const r = await exec(
          "sh",
          ["-lc", 'exec "$HOME/.pi/agent/skills/project-coordinator/spawn-thread.sh" "$@"', "_", ...args],
          { ...(this.machine ? { on: this.machine } : {}), timeout: 30000 },
        );
        if (r.code !== 0) {
          this.error = (r.stderr || r.stdout || "Failed to spawn thread.").trim();
          this.submitting = false;
          cx.notify();
          return;
        }
        let addr = null;
        try {
          addr = JSON.parse(r.stdout).address ?? null;
        } catch {}
        if (addr && this.machine && !addr.includes("/")) {
          addr = `${this.machine}/${addr}`;
        }

        closeOverlay(props().overlay);
        if (addr) {
          setShared("coord.viewerTerminal", addr);
          const cur = layout();
          if (cur) {
            const next = JSON.parse(JSON.stringify(cur));
            setNode(next, "viewer-term", (n) => {
              n.content = { terminal: addr };
            });
            setNode(next, "rhs", (n) => {
              n.active = "viewer";
            });
            run("layout.set", { layout: next });
          }
          run("pane.focus", { terminal: addr });
        }
        notify({ title: "Thread spawned", body: `${branch} · ${task}`, level: "info" });
      } catch (err) {
        this.error = String(err);
        this.submitting = false;
        cx.notify();
      }
    });
  }

  key(e, cx) {
    if (e.key === "escape") {
      closeOverlay(props().overlay);
      cx.stop_propagation();
    }
  }

  render(cx) {
    const t = theme();

    const fieldLabel = (text) => div().pt(8).pb(4).text_size(11.5).text_color(t.dim).child(text);
    const inputBox = (state) =>
      Input.new(state)
        .h(34)
        .px(10)
        .rounded(8)
        .border_1()
        .border_color(t.border)
        .bg(t.background)
        .text_size(12.5)
        .text_color(t.foreground);

    const btn = (id, label, primary, onClick) =>
      h_flex()
        .id(id)
        .h(32)
        .px(14)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : t.foreground)
        .text_size(12.5)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(onClick)
        .child(label);

    return v_flex()
      .id("coord-spawn-dialog")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(18)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .child(
            div()
              .flex_1()
              .text_size(15)
              .font_semibold()
              .child(this.machine ? `New Worker Thread · ${this.machine}` : "New Worker Thread"),
          )
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(fieldLabel("Branch (creates git worktree)"))
      .child(inputBox(this.branchInput))
      .child(fieldLabel("Task summary"))
      .child(inputBox(this.taskInput))
      .child(fieldLabel("Model (optional)"))
      .child(inputBox(this.modelInput))
      .child(fieldLabel("Thinking level"))
      .child(
        h_flex()
          .gap(6)
          .children(
            THINKING_LEVELS.map((lvl) => {
              const active = this.thinking === lvl;
              return div()
                .id(`cs-think-${lvl}`)
                .px(10)
                .py(4)
                .rounded(7)
                .border_1()
                .border_color(active ? t.accent : t.border)
                .bg(active ? t.selected : t.raised)
                .text_size(12)
                .text_color(active ? t.foreground : t.muted)
                .cursor_pointer()
                .on_click((_e, cx) => {
                  this.thinking = lvl;
                  cx.notify();
                })
                .child(lvl);
            }),
          ),
      )
      .child(fieldLabel("Instructions (optional)"))
      .child(
        div()
          .flex_1()
          .min_h(80)
          .child(
            Textarea.new(this.promptInput)
              .size_full()
              .p(8)
              .rounded(8)
              .border_1()
              .border_color(t.border)
              .bg(t.background)
              .text_size(12.5)
              .text_color(t.foreground),
          ),
      )
      .when(Boolean(this.error), (el) =>
        el.child(div().pt(8).text_size(12).text_color(t.blocked).child(this.error)),
      )
      .child(
        h_flex()
          .pt(14)
          .gap(8)
          .justify_end()
          .child(btn("cs-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
          .child(btn("cs-launch", this.submitting ? "Spawning…" : "Spawn Thread", true, (_e, cx) => this.submit(cx))),
      );
  }
}
