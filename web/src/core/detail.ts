import type { CityConfig, MetricDef, PoiContext, PoiPlugin } from "./city";
import { el } from "./dom";
import { listJoin, ordinal } from "./format";
import { infoButton } from "./info";
import { rampColour, textOn, type MapTheme } from "./theme";
import { MAX_WEIGHT, type Area, type Meta, type Scored, type State } from "./types";

/** One sentence on what stands out, among the factors that currently count. */
function summary(metrics: MetricDef[], scored: Scored, state: State): string {
  const counted = metrics.filter((m) => state.weights[m.key] > 0 && scored.pct[m.key] != null).map((m) => ({
    label: m.phrase ?? m.label.toLowerCase(),
    p: scored.pct[m.key]!,
  }));
  const strong = counted.filter((x) => x.p >= 70).sort((a, b) => b.p - a.p).slice(0, 3);
  const weak = counted.filter((x) => x.p < 40).sort((a, b) => a.p - b.p).slice(0, 2);
  const parts = [];
  if (strong.length) parts.push(`Strong on ${listJoin(strong.map((x) => x.label))}.`);
  if (weak.length) parts.push(`Weaker on ${listJoin(weak.map((x) => x.label))}.`);
  return parts.join(" ") || "Middle of the pack on everything you've picked.";
}

export class Detail {
  constructor(
    private root: HTMLElement,
    private city: CityConfig,
    private meta: Meta,
    private onClose: () => void,
  ) {}

  hide() {
    this.root.hidden = true;
  }

  show(s: Area, scored: Scored, total: number, state: State, theme: MapTheme, rampPosition: number, poiCtx: (p: PoiPlugin) => PoiContext) {
    const close = el("button", { type: "button", class: "close", "aria-label": `Close ${this.city.nouns.one} details` });
    close.addEventListener("click", () => this.onClose());

    const lines = el("div", { class: "lines" });
    for (const c of this.city.areaChips?.(s) ?? []) {
      lines.append(el("span", { class: "line-chip" }, el("i", { style: `background:${c.colour}` }), c.label));
    }

    const inPlay = scored.pass && scored.score != null;
    const colour = inPlay ? rampColour(theme.ramp, rampPosition) : theme.muted;
    const standing =
      scored.score == null ? "No score for the factors you picked" : scored.rank != null ? `${ordinal(scored.rank)} of ${total} ${this.city.nouns.many}` : "Outside your limits";

    const rows = el("div", { class: "metrics" });
    for (const m of this.city.metrics) {
      const p = scored.pct[m.key];
      const weight = state.weights[m.key];
      const pips = el("span", { class: "pips", title: weight ? `Counts ${weight} of ${MAX_WEIGHT}` : "Switched off", "aria-hidden": "true" });
      for (let i = 0; i < MAX_WEIGHT; i++) {
        pips.append(el("i", { class: i < weight ? "on" : undefined, style: `height: ${3 + (i * 7) / (MAX_WEIGHT - 1)}px` }));
      }
      rows.append(
        el(
          "div",
          { class: `metric${weight === 0 ? " off" : ""}` },
          el(
            "div",
            { class: "metric-head" },
            el("span", { class: "label" }, m.label, pips, infoButton(m.label, m.about)),
            el("span", { class: "pct", text: p == null ? "No data" : `Better than ${Math.round(p)}%` }),
          ),
          el(
            "div",
            { class: "bar", role: "img", "aria-label": p == null ? "No data" : `${Math.round(p)}th percentile` },
            // tinted like the map; starts a little up the ramp so short bars still stand out from the track
            el("i", { style: `width:${p ?? 0}%;background:${rampColour(theme.ramp, 0.2 + (0.8 * (p ?? 0)) / 100)}` }),
          ),
          el("p", { class: "metric-desc", text: m.describe(s, state, this.meta) }),
        ),
      );
    }

    // each point layer's own section (London: schools, new homes), in the city's order
    const sections = (this.city.pois ?? []).map((p) => p.areaSection?.(s, poiCtx(p), state)).filter((x): x is HTMLElement => !!x);
    this.root.replaceChildren(
      close,
      el("h2", { text: s.name }),
      lines,
      el(
        "div",
        { class: "verdict" },
        el("span", { class: "swatch", style: `background:${colour};color:${textOn(colour)}`, text: scored.score == null ? "–" : Math.round(scored.score).toString() }),
        el("div", {}, el("p", { class: "standing", text: standing }), el("p", { class: "summary", text: inPlay ? summary(this.city.metrics, scored, state) : "" })),
      ),
      rows,
      ...sections,
    );
    this.root.hidden = false;
  }
}
