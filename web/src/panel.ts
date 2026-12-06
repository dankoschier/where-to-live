import { el } from "./dom";
import { infoButton } from "./info";
import { PHONE } from "./sheet";
import { METRICS, fmtPrice } from "./metrics";
import { PALETTES, currentMode, rampColour, rampGradient, textOn, type PaletteId } from "./theme";
import { TRANSPORT_MODES, type CommuteMode, type Meta, type MetricKey, type PriceType, type Scored, type State, type Station, type TransportMode } from "./types";

// the colours TfL uses for each network
export const MODE_INFO: Record<TransportMode, { label: string; colour: string }> = {
  tube: { label: "Tube", colour: "#dc241f" },
  overground: { label: "Overground", colour: "#ee7623" },
  "elizabeth-line": { label: "Elizabeth line", colour: "#6950a1" },
  dlr: { label: "DLR", colour: "#00afad" },
};

const PRICE_STEPS = [250_000, 300_000, 350_000, 400_000, 450_000, 500_000, 600_000, 700_000, 800_000, 1_000_000, 1_250_000, 1_500_000, 2_000_000];
const COMMUTE_STEPS = [20, 25, 30, 35, 40, 45, 50, 60, 75, 90];
const MAX_WEIGHT = 5;

export interface PanelHandlers {
  onChange(patch: Partial<State>): void;
  onPick(id: number): void;
}

function segmented<T extends string>(name: string, options: [T, string][], value: T, onPick: (v: T) => void) {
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
 * Importance as five bars of rising height. Click or drag to set; clicking the top filled bar
 * again switches the factor off. Keyboard: arrows, Home/End, or the digits 0-5.
 */
function meter(label: string, value: number, row: HTMLElement, onPick: (v: number) => void) {
  const bars = Array.from({ length: MAX_WEIGHT }, () => el("i"));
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
    const next = /^[0-5]$/.test(e.key) ? Number(e.key) : keys[e.key];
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

  constructor(
    host: HTMLElement,
    legendHost: HTMLElement,
    private stations: Map<number, Station>,
    private lineColours: Map<string, string>,
    meta: Meta,
    private state: State,
    private ramp: string[],
    available: Set<MetricKey>,
    private handlers: PanelHandlers,
  ) {
    this.root = host;

    const weights = el("div", { class: "weights" });
    for (const m of METRICS) {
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

    const linesSwitch = el("input", { type: "checkbox", role: "switch", checked: state.showLines });
    linesSwitch.addEventListener("change", () => handlers.onChange({ showLines: linesSwitch.checked }));

    host.append(
      el(
        "header",
        { class: "panel-head" },
        el("h1", { text: "Where should we live?" }),
        el("p", {
          text: `Every street within a ${meta.walk_minutes}-minute walk of ${stations.size} Tube, Overground, Elizabeth line and DLR stations, coloured by how well it fits what matters to you.`,
        }),
      ),
      el(
        "section",
        { "aria-labelledby": "h-weights" },
        el(
          "h2",
          { id: "h-weights" },
          "What matters",
          infoButton(
            "the score",
            "Each factor becomes a percentile: where the station ranks among all stations, 100 being the best. A station's score is the average of its percentiles, weighted by your bars. Factors with no data for a station are left out of its average.",
          ),
        ),
        el("p", {
          class: "hint",
          text: `Taller bars count for more. ${window.matchMedia("(hover: hover)").matches ? "Click" : "Tap"} the top bar again to switch a factor off.`,
        }),
        weights,
      ),
      el(
        "section",
        { class: "options" },
        el(
          "div",
          { class: "option" },
          el("span", { class: "label", text: "Judge the two commutes by" }),
          segmented<CommuteMode>("Judge commutes by", [["avg", "Average of both"], ["max", "The longer one"]], state.commuteMode, (v) =>
            handlers.onChange({ commuteMode: v }),
          ),
        ),
        el(
          "div",
          { class: "option" },
          el("span", { class: "label", text: "Compare prices of" }),
          segmented<PriceType>("Compare prices of", [["flat", "Flats"], ["house", "Houses"], ["all", "All homes"]], state.priceType, (v) =>
            handlers.onChange({ priceType: v }),
          ),
        ),
      ),
      el(
        "section",
        { "aria-labelledby": "h-modes" },
        el("h2", { id: "h-modes", text: "Stations on" }),
        el("p", { class: "hint", text: "Switch a network off to hide stations only it serves. Interchanges stay while any of their lines is on." }),
        this.modeToggles(),
      ),
      el(
        "section",
        { "aria-labelledby": "h-limits" },
        el("h2", { id: "h-limits", text: "Rule out" }),
        limitSlider("Median price up to", PRICE_STEPS, state.maxPrice, fmtPrice, (v) => handlers.onChange({ maxPrice: v })),
        limitSlider("Each commute up to", COMMUTE_STEPS, state.maxCommute, (v) => `${v} min`, (v) => handlers.onChange({ maxCommute: v })),
      ),
      el("section", { "aria-labelledby": "h-best" }, el("h2", { id: "h-best", text: "Best matches" }), this.countLine, this.rankList),
      el(
        "footer",
        {},
        el("label", { class: "switch" }, linesSwitch, el("span", { text: "Show rail lines" })),
        el("details", {}, el("summary", { text: "About the data" }), sources, el("p", { class: "fine", text: `Built ${meta.generated}.` })),
      ),
    );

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

  private modeToggles() {
    const row = el("div", { class: "modes" });
    for (const mode of TRANSPORT_MODES) {
      const n = [...this.stations.values()].filter((s) => s.modes.includes(mode)).length;
      const chip = el(
        "button",
        { type: "button", class: "mode-chip", "aria-pressed": String(this.state.modes.includes(mode)), style: `--mode:${MODE_INFO[mode].colour}` },
        el("i", { "aria-hidden": "true" }),
        el("span", { text: MODE_INFO[mode].label }),
        el("span", { class: "n", text: String(n), "aria-label": `${n} stations` }),
      );
      chip.addEventListener("click", () => {
        const on = !this.state.modes.includes(mode);
        chip.setAttribute("aria-pressed", String(on));
        const modes = TRANSPORT_MODES.filter((m) => (m === mode ? on : this.state.modes.includes(m)));
        this.handlers.onChange({ modes });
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

    this.legend.classList.toggle("empty", !anyScore);
    const [lo, mid, hi] = stops ?? [0, 0, 0];
    this.legendLo.textContent = Math.round(lo).toString();
    this.legendMid.textContent = `median ${Math.round(mid)}`;
    this.legendHi.textContent = Math.round(hi).toString();
    this.legendMuted.hidden = outside === 0 || !anyScore;
    const weighted = Object.values(this.state.weights).some((w) => w > 0);
    this.legendNote.textContent = !shown.length
      ? "Switch on at least one network to see stations."
      : !anyScore
      ? weighted
        ? "There's no data yet for the factors you picked."
        : "Give at least one factor a bar to colour the map."
      : "Each colour covers about the same number of stations. Where walks overlap, the best station in reach shows.";

    this.countLine.textContent = !anyScore
      ? "Nothing to rank yet."
      : outside
        ? `${ranked.length} of ${shown.length} stations are within your limits.`
        : `All ${shown.length} stations, best first.`;

    const items = ranked.slice(0, 20).map((s) => {
      const st = this.stations.get(s.id)!;
      const colour = rampColour(this.ramp, rampPosition(s.score));
      const ticks = el("span", { class: "ticks", "aria-hidden": "true" });
      for (const l of st.lines.slice(0, 5)) ticks.append(el("i", { style: `background:${this.lineColours.get(l) ?? "#888"}` }));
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
