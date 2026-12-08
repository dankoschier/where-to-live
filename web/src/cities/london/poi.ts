import type { ExpressionSpecification } from "@maplibre/maplibre-gl-style-spec";
import type { PoiContext, PoiPlugin } from "../../core/city";
import { el } from "../../core/dom";
import { searchItem, type SearchItem } from "../../core/search";
import type { MapTheme } from "../../core/theme";
import type { Area } from "../../core/types";
import { loadSchoolDetails, londonAverages, renderSchool } from "./schools";

/** A state school as it appears on the map (schools.geojson properties). */
interface School {
  urn: string;
  name: string;
  phase: string;
  is_primary: boolean;
  is_secondary: boolean;
  selective: boolean;
  faith: string | null;
  ofsted: string | null;
  ofsted_score: number | null;
  a8: number | null;
}

const schools = new Map<string, School>();
let averages: ReturnType<typeof londonAverages> | undefined;

const dotColour = (s: Pick<School, "is_primary" | "is_secondary">, t: MapTheme) =>
  s.is_primary && s.is_secondary ? t.allThrough : s.is_secondary ? t.secondary : t.primary;

/** London's schools: dots on the map, the list in a station's card, their own card, and search results. */
export const schoolsPlugin: PoiPlugin = {
  id: "schools",
  file: "schools.geojson",
  idProp: "urn",
  peekSelector: ".facts",
  searchGroups: ["schools"],

  init(points) {
    for (const f of points.features) schools.set(String(f.properties!.urn), f.properties as School);
  },

  colour(t): ExpressionSpecification {
    return ["case", ["all", ["get", "is_primary"], ["get", "is_secondary"]], t.allThrough, ["get", "is_secondary"], t.secondary, t.primary];
  },

  idsForArea(area) {
    return (area.school_urns as string[] | undefined) ?? [];
  },

  tooltip(p) {
    const bits = [p.phase, p.ofsted, p.a8 != null ? `Attainment 8 of ${Number(p.a8).toFixed(1)}` : null].filter(Boolean).join(", ");
    return { name: String(p.name), sub: bits };
  },

  areaSection(area: Area, ctx: PoiContext) {
    const list = this.idsForArea(area)
      .map((u) => schools.get(u))
      .filter((x): x is School => !!x)
      .sort((a, b) => Number(b.is_secondary) - Number(a.is_secondary) || (b.ofsted_score ?? 0) - (a.ofsted_score ?? 0));
    const ul = el("ul", { class: "schools" });
    for (const sc of list) {
      const bits = [sc.ofsted, sc.a8 != null ? `Attainment 8 of ${sc.a8.toFixed(1)}` : null, sc.selective ? "selective" : null, sc.faith]
        .filter(Boolean)
        .join(", ");
      const open = el(
        "button",
        { type: "button", class: "school-link" },
        el("i", { class: "dot", style: `background:${dotColour(sc, ctx.theme)}` }),
        el("span", {}, el("span", { class: "school-name", text: sc.name }), el("span", { class: "school-meta", text: bits || "No recent inspection" })),
      );
      open.addEventListener("click", () => ctx.openPoi(sc.urn));
      ul.append(el("li", {}, open));
    }
    const t = ctx.theme;
    return el(
      "details",
      { class: "schools-block", open: list.length <= 8 },
      el("summary", { text: list.length ? `${list.length} state schools within the walk` : "No state schools within the walk" }),
      el(
        "div",
        { class: "school-legend" },
        el("span", {}, el("i", { class: "dot", style: `background:${t.primary}` }), "Primary"),
        el("span", {}, el("i", { class: "dot", style: `background:${t.secondary}` }), "Secondary"),
        el("span", {}, el("i", { class: "dot", style: `background:${t.allThrough}` }), "All-through"),
      ),
      ul,
    );
  },

  async renderCard(root, urn, ctx) {
    const d = await loadSchoolDetails(ctx.dataUrl("school_details.json"));
    const s = d.schools[urn];
    if (!s) return false;
    renderSchool(root, urn, s, {
      theme: ctx.theme,
      back: ctx.back,
      onClose: ctx.close,
      stations: ctx.areasAt(s.lon, s.lat),
      onStation: ctx.openArea,
      london: (averages ??= londonAverages(d)),
      ks4Year: d.ks4_year,
      walkMinutes: ctx.meta.walk_minutes ?? 15,
    });
    return true;
  },

  searchItems(_group, rows): SearchItem[] {
    // [name, kind, lon, lat, urn, phase, ofsted]
    return rows.map(([name, , lon, lat, urn, phase, ofsted]) =>
      searchItem("School", String(name), Number(lon), Number(lat), 0, {
        poiId: String(urn),
        detail: [phase && `${phase} school`, ofsted].filter(Boolean).join(", "),
      }),
    );
  },
};
