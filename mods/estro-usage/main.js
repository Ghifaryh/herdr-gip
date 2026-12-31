// Usage panel for Estro. Each card is one account from accounts.json:
// the signed-in Cursor profile now, and DeepSeek once a key is present.
// Another Cursor account is another accounts.json entry with its own folder.
// Connected SSH machines are read the same way, on that machine.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, exec, machines, readTextFile, setShared, theme } from "herdr";

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `$${n.toFixed(2)}`;
}

function tokens(value) {
  const n = Number(value) || 0;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B tok`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M tok`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k tok`;
  return `${n} tok`;
}

function bar(t, percent) {
  const width = Math.max(0, Math.min(100, Number(percent) || 0));
  const color = width >= 90 ? t.blocked : width >= 70 ? t.ansi3 : t.ansi2;
  return div()
    .h(4)
    .w_full()
    .rounded(2)
    .bg(t.border)
    .child(div().h(4).w(Math.round(width * 3.2)).rounded(2).bg(color));
}

function parseReading(stdout) {
  const parsed = JSON.parse((stdout || "").trim() || "null");
  if (!parsed?.ok) throw new Error("Usage helper returned no reading");
  return parsed;
}

export default class Usage extends View {
  init(_props, cx) {
    this.data = null;
    this.error = null;
    this.loading = false;
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(120000, (cx) => this.refresh(cx));
  }

  targets() {
    const list = [{ name: null, label: "This computer", python: "python" }];
    for (const machine of machines()) {
      if (!machine.name) continue;
      list.push({
        name: machine.name,
        label: machine.name,
        python: "python3",
        layout: machine.layout,
      });
    }
    return list;
  }

  async readLocal() {
    const script = `${appHome()}/mods/estro-usage/usage.py`;
    const res = await exec("python", [script], { timeout: 45000 });
    return parseReading(res.stdout);
  }

  async readRemote(machine) {
    const script = await readTextFile(`${appHome()}/mods/estro-usage/usage.py`);
    if (!script) throw new Error("Usage helper is missing");
    const dest = ".cache/estro-usage/usage.py";
    const wrote = await exec(
      "python3",
      [
        "-c",
        "import os,sys; p=os.path.expanduser(sys.argv[1]); os.makedirs(os.path.dirname(p), exist_ok=True); open(p,'w',encoding='utf-8').write(sys.argv[2])",
        `~/${dest}`,
        script,
      ],
      { on: machine, timeout: 20000 },
    );
    if (wrote.code !== 0) throw new Error(wrote.stderr.trim() || "Could not copy the usage helper");
    const res = await exec(
      "python3",
      ["-c", "import os,runpy; runpy.run_path(os.path.expanduser('~/.cache/estro-usage/usage.py'), run_name='__main__')"],
      { on: machine, timeout: 45000 },
    );
    if (res.code !== 0) throw new Error((res.stderr || res.stdout || "").trim() || "Usage helper failed on this machine");
    return parseReading(res.stdout);
  }

  refresh(cx) {
    if (checking() || this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const groups = [];
        const localPrints = new Set();
        for (const target of this.targets()) {
          if (target.name && target.layout && target.layout !== "ready") {
            groups.push({
              machine: target.label,
              sources: [],
              error: target.layout === "loading" ? "This machine is still connecting." : "This machine is unavailable.",
            });
            continue;
          }
          try {
            const reading = target.name ? await this.readRemote(target.name) : await this.readLocal();
            const sources = (reading.sources ?? []).map((source) => {
              const same =
                Boolean(target.name) &&
                source.kind === "cursor" &&
                source.fingerprint &&
                localPrints.has(source.fingerprint);
              if (!target.name && source.kind === "cursor" && source.fingerprint) localPrints.add(source.fingerprint);
              return { ...source, machine: target.label, sameAccount: same };
            });
            groups.push({ machine: target.label, sources, error: null, updated: reading.updated });
          } catch (err) {
            groups.push({
              machine: target.label,
              sources: [],
              error: err?.message || "Usage could not be read",
            });
          }
        }
        this.data = {
          updated: groups.find((group) => group.updated)?.updated || null,
          at: Date.now(),
          groups,
        };
        setShared("estro-usage", this.data);
        this.error = groups.every((group) => group.error) ? groups[0].error : null;
      } catch (err) {
        this.error = err?.message || "Usage could not be read";
      }
      this.loading = false;
      cx.notify();
    });
  }

  cursorCard(t, source) {
    const cycle = source.cycle;
    return v_flex()
      .gap(6)
      .p(10)
      .rounded(8)
      .bg(t.raised)
      .child(
        h_flex()
          .justify_between()
          .items_center()
          .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(source.label))
          .child(div().text_size(11).text_color(t.dim).child([source.plan, source.team].filter(Boolean).join(" · "))),
      )
      .child(div().text_size(11).text_color(t.dim).child(source.machine || "This computer"))
      .when(Boolean(source.sameAccount), (el) =>
        el.child(div().text_size(11).text_color(t.muted).child("Same Cursor account as this computer")),
      )
      .when(source.limit != null, (el) =>
        el
          .child(
            h_flex()
              .justify_between()
              .child(div().text_size(12).text_color(t.foreground).child(`${money(source.included ?? source.spent)} of ${money(source.limit)} included`))
              .child(div().text_size(12).text_color(t.muted).child(source.percent == null ? "" : `${source.percent}%`)),
          )
          .child(bar(t, source.percent))
          .child(
            div()
              .text_size(11)
              .text_color(t.dim)
              .child(
                `${money(source.spent)} total` +
                  (source.bonus ? ` · ${money(source.bonus)} bonus` : "") +
                  (cycle ? ` · ${cycle.days_left}d left` : "") +
                  (source.status === "offline" ? " · local snapshot" : ""),
              ),
          ),
      )
      .when(Boolean(source.message), (el) => el.child(div().text_size(11).text_color(t.blocked).child(source.message)))
      .when(Boolean(source.error), (el) => el.child(div().text_size(11).text_color(t.blocked).child(source.error)))
      .children(
        (source.models ?? []).map((model) =>
          h_flex()
            .justify_between()
            .gap(8)
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(model.name))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(model.spent ? money(model.spent) : tokens(model.tokens))),
        ),
      );
  }

  deepseekCard(t, source) {
    const ready = source.status === "live" || source.status === "offline";
    const unit = source.currency === "CNY" ? "¥" : "$";
    return v_flex()
      .gap(6)
      .p(10)
      .rounded(8)
      .bg(t.raised)
      .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(source.label))
      .child(div().text_size(11).text_color(t.dim).child(source.machine || "This computer"))
      .when(ready, (el) =>
        el.child(
          div()
            .text_size(16)
            .text_color(t.foreground)
            .child(source.balance == null ? "—" : `${unit}${source.balance}`),
        ),
      )
      .when(ready, (el) =>
        el.child(div().text_size(11).text_color(t.dim).child(source.currency ? `${source.currency} balance` : "Balance")),
      )
      .when(Boolean(source.error), (el) => el.child(div().text_size(11).text_color(t.muted).child(source.error)));
  }

  render() {
    const t = theme();
    const groups = this.data?.groups ?? [];
    const cards = [];
    for (const group of groups) {
      if (group.error) {
        cards.push(
          v_flex()
            .gap(4)
            .p(10)
            .rounded(8)
            .bg(t.raised)
            .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(group.machine))
            .child(div().text_size(11).text_color(t.blocked).child(group.error)),
        );
      }
      for (const source of group.sources) {
        cards.push(source.kind === "deepseek" ? this.deepseekCard(t, source) : this.cursorCard(t, source));
      }
    }
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.surface)
      .child(
        h_flex()
          .h(32)
          .px(12)
          .flex_none()
          .items_center()
          .justify_between()
          .border_b(1)
          .border_color(t.border)
          .child(div().text_size(12.5).font_medium().text_color(t.foreground).child("Usage"))
          .child(
            div()
              .id("usage-refresh")
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.text_color(t.foreground))
              .on_click((_e, cx) => this.refresh(cx))
              .child(this.loading ? "Reading…" : this.data?.updated ? `Updated ${this.data.updated}` : "Refresh"),
          ),
      )
      .child(
        v_flex()
          .id("usage-list")
          .flex_1()
          .min_h(0)
          .px(8)
          .py(8)
          .gap(8)
          .overflow_y_scrollbar()
          .when(Boolean(this.error), (el) => el.child(div().px(4).text_size(12).text_color(t.blocked).child(this.error)))
          .when(!this.error && cards.length === 0, (el) =>
            el.child(div().px(4).text_size(12).text_color(t.dim).child(this.loading ? "Reading usage…" : "No usage sources yet.")),
          )
          .children(cards),
      );
  }
}
