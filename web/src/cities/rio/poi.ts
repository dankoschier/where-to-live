import type { ExpressionSpecification } from "@maplibre/maplibre-gl-style-spec";
import type { PoiPlugin } from "../../core/city";
import { el } from "../../core/dom";
import { searchItem, type SearchItem } from "../../core/search";

interface School {
  sid: string;
  name: string;
  website: string | null;
}

const schools = new Map<string, School>();
const byName = new Map<string, string>();
const coords = new Map<string, [number, number]>();
const ids = (area: Record<string, unknown>) =>
  [area.intl_transit_to, area.intl_car_to].filter((n): n is string => typeof n === "string").map((n) => byName.get(n)).filter((x): x is string => !!x);

const href = (url: string) => (/^https?:\/\//.test(url) ? url : `https://${url}`);

/** International schools: the nearest one is shown with a selected bairro; each has a small card. */
export const intlSchools: PoiPlugin = {
  file: "schools.geojson",
  idProp: "sid",
  peekSelector: ".facts",
  searchGroups: ["schools"],

  init(points) {
    for (const f of points.features) {
      const s = f.properties as School;
      schools.set(s.sid, s);
      byName.set(s.name, s.sid);
      const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates;
      coords.set(s.sid, [lon, lat]);
    }
  },

  colour(t): ExpressionSpecification {
    return ["to-color", t.secondary];
  },

  idsForArea(area) {
    return [...new Set(ids(area))];
  },

  tooltip(p) {
    return { name: String(p.name), sub: "International school" };
  },

  async renderCard(root, sid, ctx) {
    const s = schools.get(sid);
    if (!s) return false;
    const close = el("button", { type: "button", class: "close", "aria-label": "Close" });
    close.addEventListener("click", ctx.close);
    const nodes: (Node | null)[] = [close];
    if (ctx.back) {
      const back = el("button", { type: "button", class: "back", text: ctx.back.label });
      back.addEventListener("click", ctx.back.onBack);
      nodes.push(back);
    }
    const f = coords.get(sid);
    const inArea = f ? ctx.areasAt(f[0], f[1]) : [];
    const bairro = inArea.length
      ? el(
          "div",
          { class: "school-stations" },
          ...inArea.map((a) => {
            const b = el("button", { type: "button", class: "station-chip" }, el("span", { class: "swatch", style: `background:${a.colour};color:${a.ink}`, text: a.score }), a.name);
            b.addEventListener("click", () => ctx.openArea(a.id));
            return b;
          }),
        )
      : null;
    nodes.push(
      el("h2", { text: s.name }),
      el("div", { class: "facts" }, el("span", { class: "fact", text: "International school" })),
      el("p", { class: "school-note", text: "Curriculum, ages and fees vary; check with the school." }),
      bairro ? el("section", { class: "school-section" }, el("h3", { text: "In the bairro" }), bairro) : null,
      s.website ? el("div", { class: "school-links" }, el("a", { href: href(s.website), target: "_blank", rel: "noopener noreferrer", class: "ext-link", text: "School website" })) : null,
    );
    root.replaceChildren(...nodes.filter((n): n is Node => n != null));
    root.hidden = false;
    return true;
  },

  searchItems(_group, rows): SearchItem[] {
    // [name, kind, lon, lat, sid, website]
    return rows.map(([name, , lon, lat, sid]) =>
      searchItem("School", String(name), Number(lon), Number(lat), 0, { poiId: String(sid), detail: "International school" }),
    );
  },
};
