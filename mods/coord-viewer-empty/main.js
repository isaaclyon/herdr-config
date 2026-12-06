import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { run, theme } from "herdr";

export default class CoordViewerEmpty extends View {
  render() {
    const t = theme();
    return v_flex()
      .size_full()
      .items_center()
      .justify_center()
      .gap(10)
      .bg(t.surface)
      .text_color(t.muted)
      .text_size(13)
      .child("Select a worker thread to inspect its live terminal.")
      .child(
        div()
          .id("cve-back")
          .px(12)
          .py(6)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .text_color(t.foreground)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("layout.select", { stack: "rhs", child: "threads" }))
          .child("← Back to Threads"),
      );
  }
}
