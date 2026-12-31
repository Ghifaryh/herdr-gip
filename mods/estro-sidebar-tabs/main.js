// Left-sidebar tabs for Estro: Spaces (with Agents below) and Changes.
import { View } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, run, theme } from "herdr";

const TABS = [
  { id: "spaces", label: "Spaces" },
  { id: "changes", label: "Changes" },
];

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class SidebarTabs extends View {
  active() {
    return find(layout(), "sidebar-body")?.active ?? "spaces";
  }

  narrow() {
    return (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
  }

  pick(id) {
    run("layout.show", { id: "sidebar" });
    run("layout.select", { stack: "sidebar-body", child: id });
  }

  render() {
    const t = theme();
    if (this.narrow()) return h_flex().id("estro-sidebar-tabs").size_full().bg(t.chrome);
    const active = this.active();
    const tab = ({ id, label }) =>
      h_flex()
        .id(`sidebar-tab-${id}`)
        .px(10)
        .h(24)
        .gap(5)
        .justify_center()
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .text_size(11.5)
        .font_medium()
        .text_color(active === id ? t.foreground : t.dim)
        .when(active === id, (el) => el.bg(t.selected))
        .when(active !== id, (el) => el.hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_click(() => this.pick(id))
        .child(label);
    return h_flex()
      .id("estro-sidebar-tabs")
      .size_full()
      .px(8)
      .gap(2)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .children(TABS.map(tab));
  }
}
