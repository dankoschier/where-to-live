import type { ExpressionSpecification } from "@maplibre/maplibre-gl-style-spec";
import type { PoiContext, PoiPlugin } from "../../core/city";
import { el } from "../../core/dom";
import { searchItem, type SearchItem } from "../../core/search";
import type { MapTheme } from "../../core/theme";
import type { Area, State } from "../../core/types";
import { IDEB_CITY, schoolOf } from "./metrics";

/**
 * Schools, as in London: a selected bairro shows its schools and those of the bairros next door as dots, its card
 * lists them by kind, and each school has a small card of its own.
 * - schools.geojson: the ten international schools, and the census schools placed from the city's own layer or
 *   their address (sid "e" + INEP code, with the bairro they are in).
 * - bairro_schools.json, loaded with the first card: each bairro's name and every census school in it, placed or not.
 */
type Net = "intl" | "private" | "municipal" | "state" | "federal";
interface Point {
  sid: string;
  name: string;
  net: Net;
  bairro: number | null;
  approx: boolean;
  website: string | null;
  lon: number;
  lat: number;
}
/** name, network, stages, IDEB years 1–5, IDEB years 6–9, street address, sid if it has a dot, placed by street only */
type Listed = [name: string, network: Exclude<Net, "intl">, stages: string, idebAi: number | null, idebAf: number | null, address: string, sid: string | null, approx: boolean];

type BairroSchools = Record<string, { name: string; schools: Listed[] }>;

const points = new Map<string, Point>();
const byBairro = new Map<number, string[]>();

let listed: BairroSchools | null = null;
const listedBySid = new Map<string, Listed>();
let loading: Promise<void> | null = null;
function loadListed(url: string): Promise<void> {
  loading ??= fetch(url)
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}))
    .then((d: BairroSchools) => {
      listed = d;
      for (const b of Object.values(d)) for (const row of b.schools) if (row[6]) listedBySid.set(row[6], row);
    });
  return loading;
}

const NET_LABEL: Record<Net, string> = {
  intl: "International school",
  private: "Private school",
  municipal: "Municipal school",
  state: "State school",
  federal: "Federal school",
};
const isPublic = (net: Net) => net === "municipal" || net === "state" || net === "federal";
const dotColour = (net: Net, t: MapTheme) => (net === "intl" ? t.secondary : net === "private" ? t.primary : t.allThrough);
const href = (url: string) => (/^https?:\/\//.test(url) ? url : `https://${url}`);
const mapSearch = (name: string, address: string, bairro: string) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([name, address, bairro, "Rio de Janeiro"].filter(Boolean).join(", "))}`;
const ideb = (s: Listed) => Math.max(s[3] ?? -1, s[4] ?? -1);
const idebText = (s: Listed) =>
  [s[3] != null ? `${s[3].toFixed(1)} for years 1–5` : null, s[4] != null ? `${s[4].toFixed(1)} for years 6–9` : null].filter(Boolean).join(", ");

/** the bairros next door (areas.geojson `neighbours`) */
const nextDoor = (area: Area) => (Array.isArray(area.neighbours) ? (area.neighbours as number[]) : []);
const pointsIn = (bairro: number) => (byBairro.get(bairro) ?? []).map((sid) => points.get(sid)!);

/** A row of a list: a school with a dot opens its card; one without links to a map search (ringed dot).
 * `where` names the bairro of a school next door. */
function schoolRow(s: Listed, bairro: string, ctx: PoiContext, where: string | null): HTMLElement {
  const meta = [
    where,
    isPublic(s[1]) ? NET_LABEL[s[1]].replace(" school", "") : null,
    s[2],
    s[3] != null || s[4] != null ? `IDEB ${idebText(s)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // a census school that is one of the international schools shows (and opens) as one
  const colour = dotColour(s[6] && points.get(s[6])?.net === "intl" ? "intl" : s[1], ctx.theme);
  const body = el("span", {}, el("span", { class: "school-name", text: s[0] }), el("span", { class: "school-meta", text: meta }));
  const sid = s[6];
  if (sid) {
    const open = el("button", { type: "button", class: "school-link" }, el("i", { class: "dot", style: `background:${colour}` }), body);
    open.addEventListener("click", () => ctx.openPoi(sid));
    return el("li", {}, open);
  }
  return el(
    "li",
    {},
    el(
      "a",
      { class: "school-link", href: mapSearch(s[0], s[5], bairro), target: "_blank", rel: "noopener noreferrer", title: "No known position: find it on Google Maps" },
      el("i", { class: "dot ring", style: `color:${colour}` }),
      body,
    ),
  );
}

function intlRow(p: Point, where: string, ctx: PoiContext): HTMLElement {
  const open = el(
    "button",
    { type: "button", class: "school-link" },
    el("i", { class: "dot", style: `background:${ctx.theme.secondary}` }),
    el("span", {}, el("span", { class: "school-name", text: p.name }), el("span", { class: "school-meta", text: where })),
  );
  open.addEventListener("click", () => ctx.openPoi(p.sid));
  return el("li", {}, open);
}

/** One kind of school: the bairro's own, then (folded) those next door. */
function kindBlock(label: string, here: HTMLElement[], next: HTMLElement[], open: boolean, nextOpen: boolean): HTMLElement {
  const counts = here.length || next.length ? `${here.length || "none"} here, ${next.length} next door` : "none here or next door";
  return el(
    "details",
    { class: "schools-block", open: open && here.length + next.length > 0 },
    el("summary", { text: `${label}: ${counts}` }),
    here.length ? el("ul", { class: "schools" }, ...here) : null,
    next.length
      ? el("details", { class: "next-door", open: nextOpen || !here.length }, el("summary", { text: `In the bairros next door (${next.length})` }), el("ul", { class: "schools" }, ...next))
      : null,
  );
}

function fillLists(host: HTMLElement, area: Area, st: State, ctx: PoiContext) {
  const d = listed ?? {};
  const nameOf = (b: number | null) => (b == null ? "" : (d[String(b)]?.name ?? ""));
  const near = nextDoor(area);
  const here = d[String(area.id)]?.schools ?? [];
  const next = near.flatMap((b) => (d[String(b)]?.schools ?? []).map((s) => ({ s, b })));
  const byName = (a: Listed, b: Listed) => a[0].localeCompare(b[0], "pt");
  const byIdeb = (a: Listed, b: Listed) => ideb(b) - ideb(a) || byName(a, b);
  const nextRow = ({ s, b }: { s: Listed; b: number }) => schoolRow(s, nameOf(b), ctx, nameOf(b));
  const isPriv = (s: Listed) => s[1] === "private";
  const kind = schoolOf(st);
  const unplaced = [...here, ...next.map((x) => x.s)].filter((s) => !s[6]).length;
  host.replaceChildren(
    kindBlock(
      "International schools",
      pointsIn(area.id).filter((p) => p.net === "intl").map((p) => intlRow(p, nameOf(p.bairro), ctx)),
      near.flatMap((b) => pointsIn(b).filter((p) => p.net === "intl").map((p) => intlRow(p, nameOf(b), ctx))),
      kind === "intl",
      true,
    ),
    kindBlock(
      "Private schools",
      here.filter(isPriv).sort(byName).map((s) => schoolRow(s, area.name, ctx, null)),
      // next door: by bairro, then name
      next.filter((x) => isPriv(x.s)).sort((x, y) => nameOf(x.b).localeCompare(nameOf(y.b), "pt") || byName(x.s, y.s)).map(nextRow),
      kind === "private",
      false,
    ),
    kindBlock(
      "Public schools",
      here.filter((s) => !isPriv(s)).sort(byIdeb).map((s) => schoolRow(s, area.name, ctx, null)),
      // next door: the best IDEB first, wherever they are
      next.filter((x) => !isPriv(x.s)).sort((x, y) => byIdeb(x.s, y.s)).map(nextRow),
      kind === "public",
      false,
    ),
    el(
      "p",
      { class: "school-note" },
      "Schools teaching years 1–12, from the 2024 school census.",
      unplaced ? ` ${unplaced} with a ring have no known position and open a map search instead.` : "",
    ),
  );
}

/** A school's own card: Back, name, the given parts, then the bairro it is in. */
function card(root: HTMLElement, ctx: PoiContext, p: Point, parts: (Node | null)[]) {
  const close = el("button", { type: "button", class: "close", "aria-label": "Close" });
  close.addEventListener("click", ctx.close);
  const head: Node[] = [close];
  if (ctx.back) {
    const back = el("button", { type: "button", class: "back", text: ctx.back.label });
    back.addEventListener("click", ctx.back.onBack);
    head.push(back);
  }
  const inArea = ctx.areasAt(p.lon, p.lat);
  const bairro = inArea.length
    ? el(
        "section",
        { class: "school-section" },
        el("h3", { text: "In the bairro" }),
        el(
          "div",
          { class: "school-stations" },
          ...inArea.map((a) => {
            const b = el("button", { type: "button", class: "station-chip" }, el("span", { class: "swatch", style: `background:${a.colour};color:${a.ink}`, text: a.score }), a.name);
            b.addEventListener("click", () => ctx.openArea(a.id));
            return b;
          }),
        ),
      )
    : null;
  root.replaceChildren(...[...head, el("h2", { text: p.name }), ...parts, bairro].filter((n): n is Node => n != null));
  root.hidden = false;
}

export const schools: PoiPlugin = {
  id: "schools",
  file: "schools.geojson",
  idProp: "sid",
  peekSelector: ".facts",
  searchGroups: ["schools"],

  init(fc) {
    for (const f of fc.features) {
      const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates;
      const p = { ...(f.properties as Omit<Point, "lon" | "lat">), lon, lat } as Point;
      points.set(p.sid, p);
      if (p.bairro != null) byBairro.set(p.bairro, [...(byBairro.get(p.bairro) ?? []), p.sid]);
    }
  },

  colour(t): ExpressionSpecification {
    return ["match", ["get", "net"], "intl", t.secondary, "private", t.primary, t.allThrough];
  },

  /** the bairro's schools and those of the bairros next door */
  idsForArea(area) {
    return [area.id, ...nextDoor(area)].flatMap((b) => byBairro.get(b) ?? []);
  },

  tooltip(p) {
    return { name: String(p.name), sub: `${NET_LABEL[p.net as Net] ?? "School"}${p.approx ? ", position approximate" : ""}` };
  },

  areaSection(area, ctx, st) {
    const t = ctx.theme;
    const lists = el("div", { class: "school-lists" });
    if (listed) fillLists(lists, area, st, ctx);
    else {
      lists.append(el("p", { class: "school-meta", text: "Loading the bairro's schools…" }));
      void loadListed(ctx.dataUrl("bairro_schools.json")).then(() => fillLists(lists, area, st, ctx));
    }
    return el(
      "section",
      { class: "rio-schools" },
      el(
        "div",
        { class: "school-legend" },
        el("span", {}, el("i", { class: "dot", style: `background:${t.primary}` }), "Private"),
        el("span", {}, el("i", { class: "dot", style: `background:${t.allThrough}` }), "Public"),
        el("span", {}, el("i", { class: "dot", style: `background:${t.secondary}` }), "International"),
      ),
      lists,
    );
  },

  async renderCard(root, sid, ctx) {
    const p = points.get(sid);
    if (!p) return false;
    if (p.net === "intl") {
      card(root, ctx, p, [
        el("div", { class: "facts" }, el("span", { class: "fact", text: "International school" })),
        el("p", { class: "school-note", text: "Curriculum, ages and fees vary; check with the school." }),
        p.website ? el("div", { class: "school-links" }, el("a", { href: href(p.website), target: "_blank", rel: "noopener noreferrer", class: "ext-link", text: "School website" })) : null,
      ]);
      return true;
    }
    await loadListed(ctx.dataUrl("bairro_schools.json"));
    const s = listedBySid.get(sid);
    if (!s) return false;
    const scores = [
      s[3] != null ? el("p", {}, el("strong", { text: s[3].toFixed(1) }), ` for years 1–5 (city average ${IDEB_CITY.ai.toFixed(1)})`) : null,
      s[4] != null ? el("p", {}, el("strong", { text: s[4].toFixed(1) }), ` for years 6–9 (city average ${IDEB_CITY.af.toFixed(1)})`) : null,
    ].filter((x) => x != null);
    const bairro = ctx.areasAt(p.lon, p.lat)[0]?.name ?? "";
    card(root, ctx, p, [
      el("div", { class: "facts" }, el("span", { class: "fact", text: NET_LABEL[p.net] }), s[2] ? el("span", { class: "fact", text: s[2] }) : null),
      scores.length
        ? el(
            "section",
            { class: "school-section" },
            el("h3", { text: "IDEB 2023" }),
            ...scores,
            el("p", { class: "school-note", text: "Brazil's school quality index, out of 10: test results and how many pupils move up a year." }),
          )
        : el("p", { class: "school-note", text: isPublic(p.net) ? "No IDEB result for this school." : "Private schools have no open quality measure; check with the school." }),
      el(
        "section",
        { class: "school-section" },
        el("h3", { text: "Address" }),
        el("p", { text: s[5] }),
        p.approx ? el("p", { class: "school-note", text: "Placed on its street from this address; the exact spot may differ." }) : null,
      ),
      el("div", { class: "school-links" }, el("a", { href: mapSearch(s[0], s[5], bairro), target: "_blank", rel: "noopener noreferrer", class: "ext-link", text: "Google Maps" })),
    ]);
    return true;
  },

  searchItems(_group, rows): SearchItem[] {
    // [name, kind, lon, lat, sid, website, label]
    return rows.map(([name, , lon, lat, sid, , label]) =>
      searchItem("School", String(name), Number(lon), Number(lat), 0, { poiId: String(sid), detail: String(label ?? "International school") }),
    );
  },
};
