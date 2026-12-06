import { el } from "./dom";
import { infoButton } from "./info";
import { METRICS, listJoin, ordinal } from "./metrics";
import { rampColour, textOn, type MapTheme } from "./theme";
import type { Meta, School, Scored, State, Station } from "./types";

const LINE_NAMES: Record<string, string> = {
  "hammersmith-city": "Hammersmith & City",
  "waterloo-city": "Waterloo & City",
  dlr: "DLR",
  elizabeth: "Elizabeth",
};
export const lineName = (id: string) => LINE_NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

/** One sentence on what stands out, among the factors that currently count. */
function summary(scored: Scored, state: State): string {
  const counted = METRICS.filter((m) => state.weights[m.key] > 0 && scored.pct[m.key] != null).map((m) => ({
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
    private meta: Meta,
    private lineColours: Map<string, string>,
    private schools: Map<string, School>,
    private onClose: () => void,
    private onSchool: (urn: string) => void,
  ) {}

  hide() {
    this.root.hidden = true;
  }

  show(s: Station, scored: Scored, total: number, state: State, theme: MapTheme, rampPosition: number) {
    const close = el("button", { type: "button", class: "close", "aria-label": "Close station details" });
    close.addEventListener("click", () => this.onClose());

    const lines = el("div", { class: "lines" });
    for (const l of s.lines) {
      lines.append(el("span", { class: "line-chip" }, el("i", { style: `background:${this.lineColours.get(l) ?? "#888"}` }), lineName(l)));
    }

    const inPlay = scored.pass && scored.score != null;
    const colour = inPlay ? rampColour(theme.ramp, rampPosition) : theme.muted;
    const standing =
      scored.score == null ? "No score for the factors you picked" : scored.rank != null ? `${ordinal(scored.rank)} of ${total} stations` : "Outside your limits";

    const rows = el("div", { class: "metrics" });
    for (const m of METRICS) {
      const p = scored.pct[m.key];
      const weight = state.weights[m.key];
      const pips = el("span", { class: "pips", title: weight ? `Counts ${weight} of 5` : "Switched off", "aria-hidden": "true" });
      for (let i = 0; i < 5; i++) pips.append(el("i", { class: i < weight ? "on" : undefined }));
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

    const urns = (s.school_urns as string[] | undefined) ?? [];
    const schools = urns
      .map((u) => this.schools.get(u))
      .filter((x): x is School => !!x)
      .sort((a, b) => Number(b.is_secondary) - Number(a.is_secondary) || (b.ofsted_score ?? 0) - (a.ofsted_score ?? 0));
    const schoolList = el("ul", { class: "schools" });
    for (const sc of schools) {
      const dot = sc.is_primary && sc.is_secondary ? theme.allThrough : sc.is_secondary ? theme.secondary : theme.primary;
      const bits = [sc.ofsted, sc.a8 != null ? `Attainment 8 of ${sc.a8.toFixed(1)}` : null, sc.selective ? "selective" : null, sc.faith]
        .filter(Boolean)
        .join(", ");
      const open = el(
        "button",
        { type: "button", class: "school-link" },
        el("i", { class: "dot", style: `background:${dot}` }),
        el("span", {}, el("span", { class: "school-name", text: sc.name }), el("span", { class: "school-meta", text: bits || "No recent inspection" })),
      );
      open.addEventListener("click", () => this.onSchool(sc.urn));
      schoolList.append(el("li", {}, open));
    }

    this.root.replaceChildren(
      close,
      el("h2", { text: s.name }),
      lines,
      el(
        "div",
        { class: "verdict" },
        el("span", { class: "swatch", style: `background:${colour};color:${textOn(colour)}`, text: scored.score == null ? "–" : Math.round(scored.score).toString() }),
        el("div", {}, el("p", { class: "standing", text: standing }), el("p", { class: "summary", text: inPlay ? summary(scored, state) : "" })),
      ),
      rows,
      el(
        "details",
        { class: "schools-block", open: schools.length <= 8 },
        el("summary", { text: schools.length ? `${schools.length} state schools within the walk` : "No state schools within the walk" }),
        el(
          "div",
          { class: "school-legend" },
          el("span", {}, el("i", { class: "dot", style: `background:${theme.primary}` }), "Primary"),
          el("span", {}, el("i", { class: "dot", style: `background:${theme.secondary}` }), "Secondary"),
          el("span", {}, el("i", { class: "dot", style: `background:${theme.allThrough}` }), "All-through"),
        ),
        schoolList,
      ),
    );
    this.root.hidden = false;
  }
}
