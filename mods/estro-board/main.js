// Compact agent board for Estro's right panel. Columns stack because the
// panel is too narrow for four side-by-side lists. Clicking a card focuses
// that agent. This mod reads live agent data only: no programs, no network.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, layout, run, setAgentOrder, theme } from "herdr";

const COLUMNS = [
  { status: "blocked", label: "Needs you" },
  { status: "working", label: "Working" },
  { status: "done", label: "Done" },
  { status: "idle", label: "Idle" },
];

const clean = (s) =>
  (s ?? "")
    .replace(
      /^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u,
      "",
    )
    .trim();

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function boardShown() {
  const root = layout();
  const panel = find(root, "panel");
  const body = find(root, "panel-body");
  return Boolean(panel && !panel.hidden && body?.active === "board");
}

function columnOf(status) {
  return COLUMNS.some((c) => c.status === status) ? status : "idle";
}

function duration(ms) {
  if (!ms || ms < 0) return "";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function label(a) {
  const title = clean(a.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test(title);
  if (a.pane_name) return a.pane_name;
  if (title && title !== a.address && title !== a.program?.name && !path && !title.includes("@")) return title;
  if (a.tab_name && !/^\d+$/.test(a.tab_name)) return a.tab_name;
  return a.program?.name || a.address;
}

function dot(color, filled) {
  return (filled ? div().bg(color) : div().border(1.5).border_color(color)).size(7).flex_none().rounded(4);
}

export default class Board extends View {
  init(_props, cx) {
    cx.timer.every(30000, (cx) => cx.notify());
  }

  status(t, status) {
    if (status === "working") {
      return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    }
    if (status === "blocked") {
      return h_flex()
        .flex_none()
        .px(5)
        .h(16)
        .rounded(4)
        .bg(t.blocked + "26")
        .items_center()
        .text_size(10)
        .font_semibold()
        .text_color(t.blocked)
        .child("Needs you");
    }
    if (status === "idle") return dot(t.idle ?? t.dim, false);
    return dot(status === "done" ? t.done : t.dim, true);
  }

  card(t, a, now) {
    const pic = icon(a.program, 14, t.foreground);
    const when = a.since ? duration(now - a.since) : "";
    const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
    const quiet = a.status === "idle" && !a.focused;
    return h_flex()
      .id(`board-${a.address}`)
      .px(8)
      .py(6)
      .gap(8)
      .rounded(8)
      .items_center()
      .bg(a.focused ? t.selected : t.raised)
      .hover((s) => s.bg(t.hover))
      .cursor_pointer()
      .on_click(() => run("agent.focus", { terminal: a.address }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(
            div()
              .min_w(0)
              .truncate()
              .text_size(12.5)
              .text_color(quiet ? t.muted : t.foreground)
              .child(a.space_name || a.address),
          )
          .child(
            h_flex()
              .min_w(0)
              .gap(5)
              .items_center()
              .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(label(a)))
              .when(Boolean(machine), (el) =>
                el.child(div().flex_none().text_size(10).text_color(t.dim).child(machine)),
              ),
          ),
      )
      .when(Boolean(when), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(when)))
      .child(this.status(t, a.status));
  }

  render() {
    const t = theme();
    const now = Date.now();
    const list = [...agents()].sort((x, y) => Number(y.pinned) - Number(x.pinned) || y.seq - x.seq);
    const grouped = Object.fromEntries(COLUMNS.map((c) => [c.status, []]));
    for (const a of list) grouped[columnOf(a.status)].push(a);
    if (boardShown()) setAgentOrder(COLUMNS.flatMap((c) => grouped[c.status].map((a) => a.address)));

    const columns = COLUMNS.map((c) => {
      const members = grouped[c.status];
      const color = t[c.status] ?? t.dim;
      return v_flex()
        .gap(6)
        .child(
          h_flex()
            .px(2)
            .h(22)
            .gap(6)
            .items_center()
            .child(dot(color, true))
            .child(div().text_size(11).font_medium().text_color(color).child(c.label))
            .child(div().text_size(11).text_color(t.dim).child(String(members.length))),
        )
        .when(members.length === 0, (el) =>
          el.child(div().px(2).pb(2).text_size(11).text_color(t.dim).child("None")),
        )
        .children(members.map((a) => this.card(t, a, now)));
    });

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.surface)
      .text_size(13)
      .child(
        h_flex()
          .h(32)
          .px(12)
          .flex_none()
          .items_center()
          .justify_between()
          .border_b(1)
          .border_color(t.border)
          .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Board"))
          .child(div().text_size(11).text_color(t.dim).child(list.length ? String(list.length) : "")),
      )
      .when(list.length === 0, (el) =>
        el.child(
          div()
            .px(12)
            .pt(10)
            .text_size(12)
            .text_color(t.dim)
            .child("No agents yet. They show up here when they report a status."),
        ),
      )
      .child(v_flex().id("board-list").flex_1().min_h(0).px(8).py(8).gap(12).overflow_y_scrollbar().children(columns));
  }
}
