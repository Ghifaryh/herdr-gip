// Personal Estro status bar. Same facts as workspace-status, plus a small
// AI Usage chip that opens the Usage panel.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, checking, exec, machines, readTextFile, appHome, shared, setShared } from "herdr";

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

function parseReading(stdout) {
  const parsed = JSON.parse((stdout || "").trim() || "null");
  if (!parsed?.ok) throw new Error("Usage helper returned no reading");
  return parsed;
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `$${n.toFixed(0)}`;
}

export default class EstroStatus extends View {
  init(_props, cx) {
    this.loading = false;
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(120000, (cx) => this.refresh(cx));
  }

  hint() {
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const key = formatShortcut(b?.keys, window()?.platform === "macos");
    return key ? `${key}  commands` : "commands";
  }

  usage() {
    const data = shared("estro-usage");
    return data && typeof data === "object" ? data : null;
  }

  chips() {
    const groups = this.usage()?.groups ?? [];
    const chips = [];
    const seen = new Set();
    for (const group of groups) {
      for (const source of group.sources ?? []) {
        if (source.kind === "cursor" && source.status === "live") {
          const key = source.fingerprint || `${source.machine}:${source.label}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const percent = source.percent == null ? null : Math.round(source.percent);
          chips.push({
            text: percent == null ? `Cursor ${money(source.included ?? source.spent)}` : `Cursor ${percent}%`,
            percent,
            hot: percent != null && percent >= 90,
          });
        }
        if (source.kind === "deepseek" && (source.status === "live" || source.status === "offline") && source.balance != null) {
          const unit = source.currency === "CNY" ? "¥" : "$";
          chips.push({ text: `DeepSeek ${unit}${source.balance}`, percent: null, hot: false });
        }
      }
    }
    return chips;
  }

  async readLocal() {
    const script = `${appHome()}/mods/estro-usage/usage.py`;
    const res = await exec("python", [script], { timeout: 45000 });
    return parseReading(res.stdout);
  }

  async readRemote(machine) {
    const script = await readTextFile(`${appHome()}/mods/estro-usage/usage.py`);
    if (!script) throw new Error("Usage helper is missing");
    const wrote = await exec(
      "python3",
      [
        "-c",
        "import os,sys; p=os.path.expanduser(sys.argv[1]); os.makedirs(os.path.dirname(p), exist_ok=True); open(p,'w',encoding='utf-8').write(sys.argv[2])",
        "~/.cache/estro-usage/usage.py",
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
    const current = this.usage();
    if (current?.at && Date.now() - current.at < 110000) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const groups = [];
        const localPrints = new Set();
        const targets = [{ name: null, label: "This computer" }];
        for (const machine of machines()) {
          if (machine.name) targets.push({ name: machine.name, label: machine.name, layout: machine.layout });
        }
        for (const target of targets) {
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
        setShared("estro-usage", {
          updated: groups.find((group) => group.updated)?.updated || null,
          at: Date.now(),
          groups,
        });
      } catch (_err) {
        // Keep the last reading on the bar if a refresh fails.
      }
      this.loading = false;
      cx.notify();
    });
  }

  openUsage() {
    run("layout.show", { id: "panel" });
    run("layout.select", { stack: "panel-body", child: "usage" });
  }

  usageChip(t) {
    const chips = this.chips();
    const first = chips[0];
    const percent = first?.percent;
    const color = first?.hot ? t.blocked : t.muted;
    const label = this.loading && chips.length === 0
      ? "AI Usage …"
      : chips.length === 0
        ? "AI Usage"
        : `AI Usage  ${chips.map((chip) => chip.text).join("  ·  ")}`;
    return h_flex()
      .id("ai-usage")
      .gap(6)
      .items_center()
      .cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .on_click(() => this.openUsage())
      .child(svg("mods/estro-status/icons/usage.svg").size(13).text_color(color))
      .child(div().text_color(color).child(label))
      .when(percent != null, (el) =>
        el.child(
          div()
            .w(36)
            .h(4)
            .rounded(2)
            .bg(t.border)
            .child(div().h(4).w(Math.round(Math.max(0, Math.min(100, percent)) * 0.36)).rounded(2).bg(first.hot ? t.blocked : t.ansi2)),
        ),
      );
  }

  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), el => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .child(this.usageChip(t))
      .child(div().id("palette").text_color(t.dim).cursor_pointer().on_click(() => run("app.palette")).child(this.hint()));
  }
}
