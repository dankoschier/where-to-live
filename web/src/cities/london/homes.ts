import type { PoiPlugin } from "../../core/city";
import { el } from "../../core/dom";
import { fmtInt } from "../../core/format";
import { searchItem, type SearchItem } from "../../core/search";
import type { MapTheme } from "../../core/theme";
import { externalIcon } from "./schools";

/**
 * New-build blocks of flats (50+ homes, finished since 2015) from the GLA's Planning London Datahub:
 * squares on the map, a list in a station's card, their own card, and search results. Never scored.
 * Filled squares are built to rent (one landlord lets every flat), where planning records say so; outlined ones are
 * all the others, which older records can't tell apart.
 */

/** new_homes.geojson properties */
interface Home {
  id: string;
  name: string;
  year: number;
  homes: number;
  btr: boolean;
}

/** new_homes_details.json, loaded when a card first opens */
interface HomeDetail {
  name: string;
  address: string | null;
  borough: string | null;
  year: number;
  homes: number;
  /** homes let at market rent (only newer planning records say) */
  rent: number;
  affordable: number;
  btr: boolean;
  /** fewest and most bedrooms; 0 is a studio */
  beds: [number, number] | null;
  description: string | null;
  /** borough planning reference */
  ref: string | null;
  url: string | null;
  lon: number;
  lat: number;
}

const homes = new Map<string, Home>();
let details: Promise<Record<string, HomeDetail>> | null = null;

function loadDetails(url: string) {
  details ??= fetch(url).then((r) => {
    if (!r.ok) throw new Error(`New homes details unavailable (${r.status}). Run "make step S=cities.london.new_homes".`);
    return r.json() as Promise<Record<string, HomeDetail>>;
  });
  details.catch(() => (details = null));
  return details;
}

const kindOf = (btr: boolean) => (btr ? "Built to rent" : "New build");
const homesText = (n: number) => `${fmtInt(n)} homes`;

/** "Studios to 3 bedrooms", "1 to 2 bedrooms", "2 bedrooms" */
function bedsText(beds: [number, number] | null): string | null {
  if (!beds) return null;
  const [lo, hi] = beds;
  const word = (n: number) => (n === 0 ? "Studios" : `${n}`);
  if (lo === hi) return lo === 0 ? "Studios" : `${lo} bedroom${lo === 1 ? "" : "s"}`;
  return `${word(lo)} to ${hi} bedrooms`;
}

/** The map square, drawn at twice its size for sharp edges: filled for built to rent, outlined otherwise. */
function square(fill: string, ring: string, halo: string): ImageData {
  const px = 2;
  const side = 12;
  const pad = 2;
  const size = (side + pad * 2) * px;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const box = (inset: number, r: number, colour: string) => {
    g.beginPath();
    g.roundRect(inset * px, inset * px, size - 2 * inset * px, size - 2 * inset * px, r * px);
    g.fillStyle = colour;
    g.fill();
  };
  box(0, 4, halo);
  box(pad, 2.5, ring);
  box(pad + 2, 1, fill);
  return g.getImageData(0, 0, size, size);
}

/** The same mark for lists and the legend. */
const mark = (btr: boolean) => el("i", { class: `home-mark${btr ? " btr" : ""}`, "aria-hidden": "true" });

export const newHomesPlugin: PoiPlugin = {
  id: "homes",
  file: "new_homes.geojson",
  idProp: "id",
  peekSelector: ".facts",
  searchGroups: ["homes"],

  init(points) {
    for (const f of points.features) homes.set(String(f.properties!.id), f.properties as Home);
  },

  icons: {
    images: (t: MapTheme) => ({ "home-btr": square(t.ink, t.ink, t.halo), "home-new": square(t.stationFill, t.ink, t.halo) }),
    image: ["case", ["get", "btr"], "home-btr", "home-new"],
  },

  idsForArea(area) {
    return (area.home_ids as string[] | undefined) ?? [];
  },

  tooltip(p) {
    return { name: String(p.name), sub: `${kindOf(Boolean(p.btr))}, ${p.year}, ${homesText(Number(p.homes))}` };
  },

  areaSection(area, ctx) {
    const list = this.idsForArea(area)
      .map((id) => homes.get(id))
      .filter((x): x is Home => !!x)
      .sort((a, b) => Number(b.btr) - Number(a.btr) || b.year - a.year || b.homes - a.homes);
    if (!list.length) return null;
    const ul = el("ul", { class: "schools" });
    for (const h of list) {
      const open = el(
        "button",
        { type: "button", class: "school-link" },
        mark(h.btr),
        el("span", {}, el("span", { class: "school-name", text: h.name }), el("span", { class: "school-meta", text: `${kindOf(h.btr)}, finished ${h.year}, ${homesText(h.homes)}` })),
      );
      open.addEventListener("click", () => ctx.openPoi(h.id));
      ul.append(el("li", {}, open));
    }
    const rentals = list.filter((h) => h.btr).length;
    return el(
      "details",
      { class: "schools-block homes-block", open: list.length <= 6 },
      el("summary", { text: `${list.length} new-build block${list.length === 1 ? "" : "s"} within the walk` }),
      el(
        "div",
        { class: "school-legend" },
        el("span", {}, mark(true), `Built to rent${rentals ? ` (${rentals})` : ""}`),
        el("span", {}, mark(false), "Other new build"),
      ),
      ul,
      el("p", { class: "school-note", text: "Blocks of 50 or more flats finished since 2015, from London's planning records. Only newer records say which are built to rent. They don't change the score." }),
    );
  },

  async renderCard(root, id, ctx) {
    const d = (await loadDetails(ctx.dataUrl("new_homes_details.json")))[id];
    if (!d) return false;
    const close = el("button", { type: "button", class: "close", "aria-label": "Close" });
    close.addEventListener("click", ctx.close);
    const nodes: (Node | null)[] = [close];
    if (ctx.back) {
      const back = el("button", { type: "button", class: "back", text: ctx.back.label });
      back.addEventListener("click", ctx.back.onBack);
      nodes.push(back);
    }

    const facts = [kindOf(d.btr), `Finished ${d.year}`, homesText(d.homes), bedsText(d.beds)].filter((x): x is string => !!x);

    const about: string[] = [];
    if (d.btr) {
      about.push(
        d.rent
          ? `${fmtInt(d.rent)} of the ${fmtInt(d.homes)} homes are let at market rent by the building's landlord, usually with a lettings office on site.`
          : "Built to rent: the building's landlord lets the flats directly, usually with a lettings office on site.",
      );
    } else {
      about.push("Planning records don't mark this block as built to rent; older records rarely do. Its flats may be let by one landlord or by their owners, through the usual agents.");
    }
    if (d.affordable) about.push(`${fmtInt(d.affordable)} are affordable homes (social rent, shared ownership and similar), which have their own waiting lists.`);

    const areas = ctx.areasAt(d.lon, d.lat);
    const walk = ctx.meta.walk_minutes ?? 15;
    const stations = areas.length
      ? el(
          "div",
          { class: "school-stations" },
          ...areas.map((s) => {
            const b = el("button", { type: "button", class: "station-chip" }, el("span", { class: "swatch", style: `background:${s.colour};color:${s.ink}`, text: s.score }), s.name);
            b.addEventListener("click", () => ctx.openArea(s.id));
            return b;
          }),
        )
      : el("p", { class: "school-note", text: `Not within a ${walk}-minute walk of any station shown.` });

    const link = (href: string, label: string) => {
      const a = el("a", { href, target: "_blank", rel: "noopener noreferrer", class: "ext-link", text: label });
      a.append(externalIcon());
      return a;
    };
    const where = [d.name, d.address ?? d.borough].filter(Boolean).join(" ");
    const links = el(
      "div",
      { class: "school-links" },
      link(`https://www.google.com/search?q=${encodeURIComponent(`${where} flats to rent`)}`, "Search for flats to rent"),
      link(`https://www.google.com/maps/search/?api=1&query=${d.lat},${d.lon}`, "Google Maps"),
      d.url ? link(d.url, "Planning application") : null,
    );

    const planning = d.description ? `${d.description}${d.description.length >= 600 ? "…" : ""}` : null;
    nodes.push(
      el("h2", { text: d.name }),
      el("div", { class: "facts" }, ...facts.map((f) => el("span", { class: "fact", text: f }))),
      el("section", { class: "school-section" }, el("h3", { text: "Renting here" }), ...about.map((t) => el("p", { text: t }))),
      el(
        "section",
        { class: "school-section" },
        el("h3", { text: "Where" }),
        el("p", { text: [d.address, d.borough].filter(Boolean).join(", ") || "Address not recorded" }),
      ),
      el("section", { class: "school-section" }, el("h3", { text: `Stations within a ${walk}-minute walk` }), stations),
      planning
        ? el(
            "section",
            { class: "school-section" },
            el("h3", { text: "What was approved" }),
            el("p", { class: "school-note", text: planning }),
            d.ref ? el("p", { class: "school-note", text: `Planning reference ${d.ref}${d.borough ? `, ${d.borough}` : ""}.` }) : null,
          )
        : null,
      links,
    );
    root.replaceChildren(...nodes.filter((n): n is Node => n != null));
    root.hidden = false;
    return true;
  },

  searchItems(_group, rows): SearchItem[] {
    // [name, kind, lon, lat, id, year, homes, btr]
    return rows.map(([name, , lon, lat, id, year, n, btr]) =>
      searchItem("New homes", String(name), Number(lon), Number(lat), 0, {
        poiId: String(id),
        detail: `${kindOf(Boolean(btr))}, finished ${year}, ${homesText(Number(n))}`,
      }),
    );
  },
};
