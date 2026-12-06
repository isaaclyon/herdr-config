// Dialog overlay for viewing and editing a project's MEMORY.md with a hard 300-line cap.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import {
  props,
  closeOverlay,
  readTextFile,
  writeTextFile,
  exec,
  notify,
  theme,
  home,
  checking,
} from "herdr";

const MAX_LINES = 300;

function countLines(text) {
  if (!text) return 0;
  return text.replace(/\n$/, "").split("\n").length;
}

export default class CoordMemory extends View {
  init(_p, cx) {
    const p = props() ?? {};
    this.project = p.project || "project";
    this.machine = p.machine ?? null;
    this.path = `${home()}/.herdr/projects/${this.project}/MEMORY.md`;
    this.loaded = false;
    this.saving = false;
    this.error = null;
    this.original = null;
    this.text = "";
    this.area = TextareaState.new({
      value: "",
      placeholder: "# Project Memory\n\n## Decisions\n\n## Pitfalls\n\n## Preferences\n\n## Open Items\n",
      rows: 18,
    });
    this.area.on("change", (_e, cx) => {
      this.text = this.area.value();
      this.error = null;
      cx.notify();
    });
    this.handle = cx.focus_handle();

    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        let existing = null;
        if (this.machine) {
          const r = await exec(
            "sh",
            ["-lc", 'f="$HOME/.herdr/projects/$1/MEMORY.md"; if [ -f "$f" ]; then printf "1\\n"; cat "$f"; else printf "0\\n"; fi', "_", this.project],
            { on: this.machine, timeout: 10000 },
          );
          if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to read remote MEMORY.md").trim());
          if (r.stdout.startsWith("1\n")) existing = r.stdout.slice(2);
        } else {
          existing = await readTextFile(this.path);
        }
        this.original = existing;
        this.text =
          existing ??
          `# Project Memory: ${this.project}\n\n<!-- Coordinator-managed shared memory. Hard limit: ${MAX_LINES} lines. -->\n\n## Decisions\n\n## Pitfalls\n\n## Preferences\n\n## Open Items\n`;
        this.area.set_value(this.text);
        this.loaded = true;
        this.area.focus();
      } catch (err) {
        this.error = String(err);
      }
      cx.notify();
    });
  }

  save(cx) {
    const lines = countLines(this.text);
    if (lines > MAX_LINES) {
      this.error = `MEMORY.md has ${lines} lines (hard limit: ${MAX_LINES}). Prune ${lines - MAX_LINES} lines before saving.`;
      cx.notify();
      return;
    }
    this.saving = true;
    this.error = null;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        if (this.machine) {
          const r = await exec(
            "sh",
            ["-lc", 'dir="$HOME/.herdr/projects/$1"; mkdir -p "$dir"; printf "%s" "$2" > "$dir/MEMORY.md"', "_", this.project, this.text],
            { on: this.machine, timeout: 10000 },
          );
          if (r.code !== 0) throw new Error((r.stderr || r.stdout || "Failed to write remote MEMORY.md").trim());
        } else {
          // Ensure parent directory exists
          const dir = `${home()}/.herdr/projects/${this.project}`;
          await exec("mkdir", ["-p", dir]);
          await writeTextFile(this.path, this.text, this.original);
        }
        const where = this.machine ? `${this.project} @ ${this.machine}` : this.project;
        notify({ title: "Saved MEMORY.md", body: `${where} (${lines}/${MAX_LINES} lines)`, level: "info" });
        closeOverlay(props().overlay);
      } catch (err) {
        this.error = `Save failed: ${err}`;
        this.saving = false;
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
    const lines = countLines(this.text);
    const over = lines > MAX_LINES;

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
      .id("coord-memory-dialog")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(18)
      .gap(12)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(
            div()
              .flex_1()
              .text_size(15)
              .font_semibold()
              .child(this.machine ? `MEMORY.md · ${this.project} · ${this.machine}` : `MEMORY.md · ${this.project}`),
          )
          .child(
            div()
              .px(8)
              .py(2)
              .rounded(6)
              .border_1()
              .border_color(over ? t.blocked : t.border)
              .bg(t.raised)
              .text_size(11.5)
              .text_color(over ? t.blocked : t.muted)
              .child(`${lines} / ${MAX_LINES} lines`),
          )
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(
        div()
          .text_size(11.5)
          .text_color(t.dim)
          .child("Shared across every worker thread via --append-system-prompt. Repo rules stay in AGENTS.md."),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .child(
            Textarea.new(this.area)
              .size_full()
              .p(10)
              .rounded(9)
              .border_1()
              .border_color(over ? t.blocked : t.border)
              .bg(t.background)
              .text_size(12.5)
              .text_color(t.foreground),
          ),
      )
      .when(Boolean(this.error), (el) =>
        el.child(div().text_size(12).text_color(t.blocked).child(this.error)),
      )
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(btn("cm-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
          .child(btn("cm-save", this.saving ? "Saving…" : "Save", true, (_e, cx) => this.save(cx))),
      );
  }
}
