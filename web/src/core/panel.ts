import type { CityConfig, LimitDef } from "./city";
import { el } from "./dom";
import { infoButton } from "./info";
import { PHONE } from "./sheet";
import { PALETTES, currentMode, rampColour, rampGradient, textOn, type PaletteId } from "./theme";
import { MAX_WEIGHT, type Area, type Meta, type Scored, type State } from "./types";


export interface PanelHandlers {
  onChange(patch: Partial<State>): void;
  onPick(id: number): void;
}

function segmented(name: string, options: [string, string][], value: string, onPick: (v: string) => void) {
  const group = el("div", { class: "segmented", role: "radiogroup", "aria-label": name });
  for (const [v, label] of options) {
    const b = el("button", { type: "button", role: "radio", "aria-checked": String(v === value), text: label });
    b.addEventListener("click", () => {
      group.querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", String(x === b)));
      onPick(v);
    });
    group.append(b);
  }
  return group;
}

/**
 * Importance as ten bars of rising height. Click or drag to set; clicking the top filled bar
 * again switches the factor off. Keyboard: arrows, Home/End, or the digits 0-9 (End for 10).
 */
function meter(label: string, value: number, row: HTMLElement, onPick: (v: number) => void) {
  // a staircase of bars, each a little taller than the last
  const bars = Array.from({ length: MAX_WEIGHT }, (_, i) => el("i", { style: `height: ${6 + (i * 18) / (MAX_WEIGHT - 1)}px` }));
  const root = el(
    "div",
    { class: "meter", role: "slider", tabindex: 0, "aria-label": `How much ${label.toLowerCase()} matters`, "aria-valuemin": 0, "aria-valuemax": MAX_WEIGHT },
    ...bars,
  );
  let v = value;
  const set = (next: number, emit = true) => {
    next = Math.max(0, Math.min(MAX_WEIGHT, next));
    if (next === v && emit) return;
    v = next;
    bars.forEach((b, i) => b.classList.toggle("on", i < v));
    root.setAttribute("aria-valuenow", String(v));
    root.setAttribute("aria-valuetext", v === 0 ? "Off" : `${v} of ${MAX_WEIGHT}`);
    row.classList.toggle("off", v === 0);
    if (emit) onPick(v);
  };
  const fromX = (x: number) => {
    const r = root.getBoundingClientRect();
    return Math.ceil(((x - r.left) / r.width) * MAX_WEIGHT);
  };
  let press: { start: number; same: boolean; moved: boolean } | null = null;
  root.addEventListener("pointerdown", (e) => {
    root.setPointerCapture(e.pointerId);
    const start = fromX(e.clientX);
    press = { start, same: start === v, moved: false };
    set(start);
  });
  root.addEventListener("pointermove", (e) => {
    if (!press) return;
    const x = fromX(e.clientX);
    if (x !== press.start) press.moved = true;
    set(x);
  });
  root.addEventListener("pointerup", () => {
    if (press?.same && !press.moved) set(0);
    press = null;
  });
  root.addEventListener("keydown", (e) => {
    const keys: Record<string, number> = { ArrowRight: v + 1, ArrowUp: v + 1, ArrowLeft: v - 1, ArrowDown: v - 1, Home: 0, End: MAX_WEIGHT };
    const next = /^[0-9]$/.test(e.key) ? Number(e.key) : keys[e.key];
    if (next === undefined) return;
    e.preventDefault();
    set(next);
  });
  set(value, false);
  return root;
}

/** A range slider over a list of steps where the last position means "no limit". */
function limitSlider(label: string, steps: number[], value: number | null, fmt: (v: number) => string, onPick: (v: number | null) => void) {
  const idx = value == null ? steps.length : Math.max(steps.findIndex((s) => s >= value), 0);
  const out = el("output", { class: "value" });
  const input = el("input", { type: "range", class: "range", min: 0, max: steps.length, step: 1, value: idx, "aria-label": label });
  const show = () => {
    const i = Number(input.value);
    out.textContent = i >= steps.length ? "No limit" : fmt(steps[i]);
    input.style.setProperty("--p", `${(i / steps.length) * 100}%`);
    out.classList.toggle("unset", i >= steps.length);
  };
  input.addEventListener("input", () => {
    show();
    const i = Number(input.value);
    onPick(i >= steps.length ? null : steps[i]);
  });
  show();
  return el("label", { class: "limit" }, el("span", { class: "limit-head" }, el("span", { text: label }), out), input);
}

export class Panel {
  readonly root: HTMLElement;
  private rankList: HTMLOListElement;
  private legend: HTMLElement;
  private legendBar: HTMLElement;
  private legendLo: HTMLElement;
  private legendMid: HTMLElement;
  private legendHi: HTMLElement;
  private legendNote: HTMLElement;
  private legendMuted: HTMLElement;
  private countLine: HTMLElement;
  private paletteChips: [PaletteId, HTMLButtonElement][] = [];
  /** limits that only apply in some states (`when`), shown only then */
  private limitRows: [LimitDef, HTMLElement][] = [];

  constructor(
    host: HTMLElement,
    legendHost: HTMLElement,
    private city: CityConfig,
    private areas: Map<number, Area>,
    meta: Meta,
    private state: State,
    private ramp: string[],
    available: Set<string>,
    /** links to the other cities, above the heading */
    switcher: HTMLElement | null,
    private handlers: PanelHandlers,
  ) {
    this.root = host;
    const { many } = city.nouns;

    const weights = el("div", { class: "weights" });
    for (const m of city.metrics) {
      const row = el("div", { class: "weight" }, el("span", { class: "label" }, m.label, infoButton(m.label, m.about)));
      if (available.has(m.key)) {
        row.append(meter(m.label, state.weights[m.key], row, (v) => handlers.onChange({ weights: { ...state.weights, [m.key]: v } })));
      } else {
        row.classList.add("off");
        row.append(el("span", { class: "unavailable", text: "No data yet" }));
      }
      weights.append(row);
    }

    this.countLine = el("p", { class: "count" });
    this.rankList = el("ol", { class: "ranking" });

    const sources = el("ul", { class: "sources" });
    for (const [key, s] of Object.entries(meta.sources)) {
      sources.append(el("li", {}, el("strong", { text: key }), ` ${s.source} (${s.period})`));
    }

    let linesSwitch: HTMLElement | null = null;
    if (city.lines) {
      const input = el("input", { type: "checkbox", role: "switch", checked: state.showLines });
      input.addEventListener("change", () => handlers.onChange({ showLines: input.checked }));
      linesSwitch = el("label", { class: "switch" }, input, el("span", { text: city.lines.label }));
    }

    const sections: (HTMLElement | null)[] = [
      el("header", { class: "panel-head" }, switcher, el("h1", { text: city.title }), el("p", { text: city.intro(meta, areas.size) })),
      el(
        "section",
        { "aria-labelledby": "h-weights" },
        el("h2", { id: "h-weights" }, "What matters", infoButton("the score", city.scoreAbout)),
        el("p", {
          class: "hint",
          text: `Taller bars count for more. ${window.matchMedia("(hover: hover)").matches ? "Click" : "Tap"} the top bar again to switch a factor off.`,
        }),
        weights,
      ),
      city.options.length
        ? el(
            "section",
            { class: "options" },
            ...city.options.map((o) =>
              el(
                "div",
                { class: "option" },
                el("span", { class: "label", text: o.label }),
                segmented(o.label, o.choices, state.options[o.key], (v) => handlers.onChange({ options: { ...state.options, [o.key]: v } })),
              ),
            ),
          )
        : null,
      ...city.toggles.map((t, i) =>
        el(
          "section",
          { "aria-labelledby": `h-toggle-${i}` },
          el("h2", { id: `h-toggle-${i}`, text: t.heading }),
          t.hint ? el("p", { class: "hint", text: t.hint }) : null,
          this.toggleChips(t.tag, many),
        ),
      ),
      city.limits.length
        ? el(
            "section",
            { "aria-labelledby": "h-limits" },
            el("h2", { id: "h-limits", text: "Rule out" }),
            ...city.limits.map((l) => {
              const row = limitSlider(l.label, l.steps, state.limits[l.key], l.format, (v) => handlers.onChange({ limits: { ...state.limits, [l.key]: v } }));
              this.limitRows.push([l, row]);
              return row;
            }),
          )
        : null,
      el("section", { "aria-labelledby": "h-best" }, el("h2", { id: "h-best", text: "Best matches" }), this.countLine, this.rankList),
      el(
        "footer",
        {},
        linesSwitch,
        el("details", {}, el("summary", { text: "About the data" }), sources, el("p", { class: "fine", text: `Built ${meta.generated}.` })),
      ),
    ];
    host.append(...sections.filter((x): x is HTMLElement => x != null));

    // the legend floats on the map, next to what it explains
    this.legendBar = el("div", { class: "legend-bar" });
    this.legendLo = el("span");
    this.legendMid = el("span", { class: "mid" });
    this.legendHi = el("span");
    this.legendNote = el("p", { class: "legend-note" });
    this.legendMuted = el("p", { class: "legend-muted" }, el("i"), "Outside your limits");
    this.legend = legendHost;
    this.legend.append(
      el("div", { class: "legend-scale" }, el("span", { text: "Worse fit" }), this.legendBar, el("span", { text: "Better fit" })),
      el("div", { class: "legend-range" }, this.legendLo, this.legendMid, this.legendHi),
      this.legendMuted,
      this.legendNote,
      this.palettePicker(),
    );
    // phones show a compact legend; a tap opens the note and the colour choices
    this.legend.addEventListener("click", (e) => {
      if (!PHONE.matches || (e.target instanceof Element && e.target.closest(".palettes button, .info"))) return;
      const open = this.legend.classList.toggle("expanded");
      this.legend.setAttribute("aria-expanded", String(open));
    });
    this.setRamp(ramp);
  }

  /** One on/off chip per category of a toggle (London: networks), with how many areas each covers. */
  private toggleChips(tag: string, many: string) {
    const def = this.city.toggles.find((t) => t.tag === tag)!;
    const row = el("div", { class: "modes" });
    const tagsOf = (a: Area) => {
      const raw = a[tag];
      return Array.isArray(raw) ? (raw as string[]) : raw == null ? [] : [String(raw)];
    };
    for (const cat of def.categories) {
      const n = [...this.areas.values()].filter((a) => tagsOf(a).includes(cat.id)).length;
      const chip = el(
        "button",
        { type: "button", class: "mode-chip", "aria-pressed": String(this.state.toggles[tag].includes(cat.id)), style: `--mode:${cat.colour}` },
        el("i", { "aria-hidden": "true" }),
        el("span", { text: cat.label }),
        el("span", { class: "n", text: String(n), "aria-label": `${n} ${many}` }),
      );
      chip.addEventListener("click", () => {
        const on = !this.state.toggles[tag].includes(cat.id);
        chip.setAttribute("aria-pressed", String(on));
        const ids = def.categories.map((c) => c.id).filter((id) => (id === cat.id ? on : this.state.toggles[tag].includes(id)));
        this.handlers.onChange({ toggles: { ...this.state.toggles, [tag]: ids } });
      });
      row.append(chip);
    }
    return row;
  }

  /** A row of gradient chips; the chosen palette colours the map, the legend and the swatches. */
  private palettePicker() {
    const row = el("div", { class: "palettes", role: "radiogroup", "aria-label": "Map colours" }, el("span", { text: "Colours" }));
    for (const [id, p] of Object.entries(PALETTES) as [PaletteId, (typeof PALETTES)[PaletteId]][]) {
      const chip = el("button", { type: "button", role: "radio", title: p.label, "aria-label": p.label, "aria-checked": String(id === this.state.palette) });
      chip.addEventListener("click", () => {
        this.paletteChips.forEach(([, c]) => c.setAttribute("aria-checked", String(c === chip)));
        this.handlers.onChange({ palette: id });
      });
      this.paletteChips.push([id, chip]);
      row.append(chip);
    }
    return row;
  }

  setRamp(ramp: string[]) {
    this.ramp = ramp;
    this.legendBar.style.background = rampGradient(ramp);
    for (const [id, chip] of this.paletteChips) chip.style.background = rampGradient(PALETTES[id][currentMode()]);
  }

  update(scored: Scored[], stops: [number, number, number] | null, rampPosition: (score: number | null) => number, selected: number | null) {
    const ranked = scored.filter((s) => s.rank != null).sort((a, b) => a.rank! - b.rank!);
    const shown = scored.filter((s) => s.shown);
    const anyScore = shown.some((s) => s.score != null);
    const outside = shown.filter((s) => !s.pass).length;

    for (const [l, row] of this.limitRows) row.hidden = l.when != null && !l.when(this.state);
    this.legend.classList.toggle("empty", !anyScore);
    const [lo, mid, hi] = stops ?? [0, 0, 0];
    this.legendLo.textContent = Math.round(lo).toString();
    this.legendMid.textContent = `median ${Math.round(mid)}`;
    this.legendHi.textContent = Math.round(hi).toString();
    this.legendMuted.hidden = outside === 0 || !anyScore;
    const weighted = Object.values(this.state.weights).some((w) => w > 0);
    const many = this.city.nouns.many;
    this.legendNote.textContent = !shown.length
      ? (this.city.text.noneShown ?? `Switch something on to see ${many}.`)
      : !anyScore
      ? weighted
        ? "There's no data yet for the factors you picked."
        : "Give at least one factor a bar to colour the map."
      : this.city.text.legendNote;

    this.countLine.textContent = !anyScore
      ? "Nothing to rank yet."
      : outside
        ? `${ranked.length} of ${shown.length} ${many} are within your limits.`
        : `All ${shown.length} ${many}, best first.`;

    const items = ranked.slice(0, 20).map((s) => {
      const st = this.areas.get(s.id)!;
      const colour = rampColour(this.ramp, rampPosition(s.score));
      const ticks = el("span", { class: "ticks", "aria-hidden": "true" });
      for (const c of this.city.areaTicks?.(st) ?? []) ticks.append(el("i", { style: `background:${c}` }));
      const button = el(
        "button",
        { type: "button", class: s.id === selected ? "active" : undefined, "aria-current": s.id === selected ? "true" : undefined },
        el("span", { class: "rank", text: String(s.rank) }),
        el("span", { class: "name" }, el("span", { text: st.name }), ticks),
        el("span", { class: "swatch", style: `background:${colour};color:${textOn(colour)}`, text: Math.round(s.score!).toString() }),
      );
      button.addEventListener("click", () => this.handlers.onPick(s.id));
      return el("li", {}, button);
    });
    this.rankList.replaceChildren(...items);
  }
}
