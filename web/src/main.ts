import "@fontsource-variable/atkinson-hyperlegible-next";
import "./style.css";
import { Detail, lineName } from "./detail";
import { el } from "./dom";
import { CatchmentIndex } from "./geo";
import { initInfoTips } from "./info";
import { PHONE, Sheet } from "./sheet";
import { MapView } from "./map";
import { METRICS, ordinal } from "./metrics";
import { MODE_INFO, Panel } from "./panel";
import { scoreStations } from "./scoring";
import { Search, searchItem, type SearchItem } from "./search";
import { loadSchoolDetails, londonAverages, renderSchool } from "./school";
import { readHash, writeHash } from "./state";
import { rampColour, setPalette, textOn, theme } from "./theme";
import type { Meta, MetricKey, School, Scored, State, Station } from "./types";

type FC = GeoJSON.FeatureCollection;

async function load<T>(name: string): Promise<T> {
  const r = await fetch(`${import.meta.env.BASE_URL}data/${name}`);
  if (!r.ok) throw new Error(`Could not load ${name} (${r.status}). Run "make data" first.`);
  return r.json() as Promise<T>;
}

function pointProps<T>(fc: FC): T[] {
  return fc.features.map((f) => {
    const [lon, lat] = (f.geometry as GeoJSON.Point).coordinates;
    return { ...(f.properties as object), lon, lat } as T;
  });
}

interface SearchIndex {
  places: [string, string, number, number][];
  postcodes: [string, string, number, number][];
  schools: [string, string, number, number, string, string, string][];
}

// how likely each kind of result is to be what someone meant, for near-ties
const BOOST: Record<string, number> = {
  Station: 8,
  Town: 6,
  Area: 5,
  "Postcode district": 4,
  Village: 4,
  Neighbourhood: 3,
  Hamlet: 1,
  School: 0,
  "Postcode sector": -3,
};

async function main() {
  initInfoTips();
  const [stationsFc, catchments, lines, schoolsFc, meta] = await Promise.all([
    load<FC>("stations.geojson"),
    load<FC>("catchments.geojson"),
    load<FC>("lines.geojson"),
    load<FC>("schools.geojson"),
    load<Meta>("meta.json"),
  ]);
  // optional: older data builds have no search index, and then only stations are searchable
  const searchIndex = await load<SearchIndex>("search.json").catch((err) => {
    console.warn("Search covers stations only:", err);
    return null;
  });
  const stations = pointProps<Station>(stationsFc);
  const byId = new Map(stations.map((s) => [s.id, s]));
  const schools = new Map(pointProps<School>(schoolsFc).map((s) => [s.urn, s]));
  const lineColours = new Map(lines.features.map((f) => [f.properties!.id as string, f.properties!.colour as string]));

  const state: State = readHash();
  setPalette(state.palette);
  if (state.selected != null && !byId.has(state.selected)) state.selected = null;
  let scored: Scored[] = [];
  let scoredById = new Map<number, Scored>();
  const covering = new CatchmentIndex(catchments);
  // the school card, when open, replaces the station card; Back returns to the station it came from
  let openSchool: string | null = null;
  let schoolFromStation: number | null = null;

  const tooltip = document.getElementById("tooltip")!;
  // touch screens fire a fake hover on every tap; there the tap selects instead of showing a tooltip
  const canHover = window.matchMedia("(hover: hover)");
  const detailRoot = document.getElementById("detail")!;
  const detail = new Detail(detailRoot, meta, lineColours, schools, () => select(null), (urn) => openSchoolCard(urn));

  const mapView = new MapView(
    document.getElementById("map")!,
    { stations: stationsFc, catchments, lines, schools: schoolsFc },
    {
      onHover(ids, point) {
        if (!ids.length || !point || !canHover.matches) {
          tooltip.hidden = true;
          return;
        }
        const [best, ...others] = ids.map((id) => ({ st: byId.get(id)!, sc: scoredById.get(id)! }));
        const scoreText = (sc: Scored) => (sc.score == null ? "–" : Math.round(sc.score).toString());
        const inPlay = best.sc.pass && best.sc.score != null;
        const colour = inPlay ? rampColour(theme().ramp, mapView.rampPosition(best.sc.score)) : theme().muted;
        const standing = best.sc.score == null ? "No score yet" : best.sc.rank != null ? `${ordinal(best.sc.rank)} of ${ranked()}` : "Outside your limits";
        const children: Node[] = [
          el(
            "div",
            { class: "tt-head" },
            el("span", { class: "swatch", style: `background:${colour};color:${textOn(colour)}`, text: scoreText(best.sc) }),
            el("div", {}, el("div", { class: "tt-name", text: best.st.name }), el("div", { class: "tt-sub", text: standing })),
          ),
        ];
        if (others.length) {
          const also = others.slice(0, 3).map((o) => `${o.st.name} (${scoreText(o.sc)})`);
          const more = others.length > 3 ? `, +${others.length - 3} more` : "";
          children.push(el("p", { class: "tt-also", text: `Also in reach: ${also.join(", ")}${more}` }));
        }
        showTooltip(children, point);
      },
      onHoverSchool(props, point) {
        if (!props || !point || !canHover.matches) {
          tooltip.hidden = true;
          return;
        }
        const s = props as unknown as School;
        const bits = [s.phase, s.ofsted, s.a8 != null ? `Attainment 8 of ${Number(s.a8).toFixed(1)}` : null].filter(Boolean).join(", ");
        showTooltip([el("div", { class: "tt-name", text: String(s.name) }), el("div", { class: "tt-sub", text: bits })], point);
      },
      onSelect: (id) => {
        // zoom to a newly picked area; clicking inside the one already open leaves the view alone
        const changed = id !== state.selected;
        select(id);
        if (id != null && changed) mapView.flyToStation(byId.get(id)!);
      },
      onSelectSchool: (urn) => openSchoolCard(urn),
    },
  );

  // factors with no data at all (for example before the commute step has run) can't be weighted
  const available = new Set<MetricKey>(METRICS.filter((m) => stations.some((s) => m.value(s, state) != null)).map((m) => m.key));
  const panel = new Panel(document.getElementById("panel")!, document.getElementById("legend")!, byId, lineColours, meta, state, theme().ramp, available, {
    onChange(patch) {
      Object.assign(state, patch);
      if ("showLines" in patch) mapView.setLinesVisible(state.showLines);
      if ("modes" in patch) mapView.setModes(state.modes);
      if ("palette" in patch) {
        setPalette(state.palette);
        mapView.refreshColours();
        panel.setRamp(theme().ramp);
      }
      recompute();
      // a selected station whose network was just switched off goes away with it
      if (state.selected != null && !scoredById.get(state.selected)!.shown) select(null);
    },
    onPick(id) {
      panelSheet.set("peek");
      select(id);
      mapView.flyToStation(byId.get(id)!);
    },
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    panel.setRamp(theme().ramp);
    recompute();
  });

  function ranked() {
    return scored.filter((s) => s.rank != null).length;
  }

  function showTooltip(children: Node[], point: { x: number; y: number }) {
    tooltip.replaceChildren(...children);
    tooltip.hidden = false;
    const { width, height } = tooltip.getBoundingClientRect();
    const x = Math.min(point.x + 14, window.innerWidth - width - 8);
    const y = point.y + 14 + height > window.innerHeight ? point.y - height - 14 : point.y + 14;
    tooltip.style.transform = `translate(${x}px, ${y}px)`;
  }

  function openSchoolCard(urn: string) {
    if (openSchool == null) schoolFromStation = state.selected;
    openSchool = urn;
    tooltip.hidden = true;
    mapView.setSchoolFocus(urn);
    renderDetail(true);
  }

  function closeSchoolCard() {
    openSchool = null;
    mapView.setSchoolFocus(null);
  }

  let schoolRender = 0;
  function renderSchoolCard(urn: string, scrollTop: boolean) {
    const token = ++schoolRender;
    loadSchoolDetails()
      .then((d) => {
        if (token !== schoolRender || openSchool !== urn) return;
        const s = d.schools[urn];
        if (!s) {
          closeSchoolCard();
          return renderDetail();
        }
        const near = covering
          .covering(s.lon, s.lat)
          .map((id) => scoredById.get(id)!)
          .filter((sc) => sc.shown)
          .sort((a, b) => Number(b.pass) - Number(a.pass) || (b.score ?? -1) - (a.score ?? -1))
          .map((sc) => {
            const sw = swatchFor(sc, "Score");
            return { id: sc.id, name: byId.get(sc.id)!.name, score: sw.text, colour: sw.colour, ink: sw.ink };
          });
        const from = schoolFromStation != null ? byId.get(schoolFromStation) : undefined;
        const wasHidden = detailRoot.hidden !== false;
        renderSchool(detailRoot, urn, s, {
          theme: theme(),
          back: from
            ? {
                label: `Back to ${from.name}`,
                onBack: () => {
                  closeSchoolCard();
                  renderDetail(true);
                },
              }
            : null,
          onClose: () => {
            closeSchoolCard();
            select(null);
          },
          stations: near,
          onStation: (id) => {
            closeSchoolCard();
            select(id);
            mapView.flyToStation(byId.get(id)!);
          },
          london: (londonCache ??= londonAverages(d)),
          ks4Year: d.ks4_year,
          walkMinutes: meta.walk_minutes,
        });
        afterDetailRender(wasHidden);
        if (scrollTop) detailRoot.scrollTop = 0;
      })
      .catch((err) => {
        console.warn(err);
        closeSchoolCard();
        renderDetail();
      });
  }
  let londonCache: { a8: number | null; em95: number | null } | undefined;

  function renderDetail(scrollTop = false) {
    if (openSchool != null) return renderSchoolCard(openSchool, scrollTop);
    if (scrollTop) detailRoot.scrollTop = 0;
    if (state.selected == null) {
      detail.hide();
      // the panel sheet is what covers the map again
      mapView.setBottomInset(PHONE.matches ? panelRoot.getBoundingClientRect().height : 0);
      return;
    }
    const sc = scoredById.get(state.selected)!;
    const wasHidden = detailRoot.hidden !== false;
    detail.show(byId.get(state.selected)!, sc, ranked(), state, theme(), mapView.rampPosition(sc.score));
    afterDetailRender(wasHidden);
  }

  /** Phones: the card is a bottom sheet; a freshly opened one rises to half height over the panel. */
  function afterDetailRender(wasHidden: boolean) {
    detailSheet.attach();
    if (wasHidden && PHONE.matches) {
      panelSheet.set("peek");
      detailSheet.set("half");
    }
  }

  let hashTimer: number | undefined;
  function recompute() {
    scored = scoreStations(stations, state);
    scoredById = new Map(scored.map((s) => [s.id, s]));
    mapView.update(scored);
    panel.update(scored, mapView.scoreStops, (v) => mapView.rampPosition(v), state.selected);
    renderDetail();
    clearTimeout(hashTimer);
    hashTimer = window.setTimeout(() => writeHash(state), 300);
  }

  function select(id: number | null) {
    // picking a station (or closing) leaves any open school card
    closeSchoolCard();
    state.selected = id;
    const urns = id == null ? [] : ((byId.get(id)!.school_urns as string[] | undefined) ?? []);
    mapView.setSelected(id, urns);
    panel.update(scored, mapView.scoreStops, (v) => mapView.rampPosition(v), id);
    renderDetail();
    writeHash(state);
  }

  // search: stations from the station data, everything else from the search index
  const bestCovering = (lon: number, lat: number) =>
    covering
      .covering(lon, lat)
      .map((id) => scoredById.get(id)!)
      .filter((sc) => sc.shown)
      .sort((a, b) => Number(b.pass) - Number(a.pass) || (b.score ?? -1) - (a.score ?? -1))[0] ?? null;
  const items: SearchItem[] = stations.map((s) => searchItem("Station", s.name, s.lon, s.lat, BOOST.Station, { stationId: s.id }));
  for (const [name, kind, lon, lat] of [...(searchIndex?.places ?? []), ...(searchIndex?.postcodes ?? [])]) {
    items.push(searchItem(kind, name, lon, lat, BOOST[kind] ?? 0));
  }
  for (const [name, , lon, lat, urn, phase, ofsted] of searchIndex?.schools ?? []) {
    items.push(searchItem("School", name, lon, lat, BOOST.School, { urn, detail: [phase && `${phase} school`, ofsted].filter(Boolean).join(", ") }));
  }
  const swatchFor = (sc: Scored, title: string) => {
    const colour = sc.pass && sc.score != null ? rampColour(theme().ramp, mapView.rampPosition(sc.score)) : theme().muted;
    return { colour, ink: textOn(colour), text: sc.score == null ? "–" : Math.round(sc.score).toString(), title };
  };
  const search = new Search(items, {
    describe(item) {
      if (item.stationId != null) {
        const st = byId.get(item.stationId)!;
        const sc = scoredById.get(st.id)!;
        if (!sc.shown) return { sub: `Hidden: ${st.modes.map((m) => MODE_INFO[m as keyof typeof MODE_INFO]?.label ?? m).join(" and ")} switched off` };
        return { sub: st.lines.map(lineName).join(", "), swatch: swatchFor(sc, "Score") };
      }
      const best = bestCovering(item.lon, item.lat);
      const where = best ? `Best walk: ${byId.get(best.id)!.name}` : `Not within a ${meta.walk_minutes}-minute walk of a station`;
      return {
        sub: item.detail ? `${item.detail}. ${where}` : where,
        swatch: best ? swatchFor(best, `Score of ${byId.get(best.id)!.name}`) : undefined,
      };
    },
    onPick(item) {
      panelSheet.set("peek");
      if (item.stationId != null && !scoredById.get(item.stationId)!.shown) {
        // its network is off: show where it is, without selecting it
        mapView.showPin(item.lon, item.lat, item.name);
        select(null);
        mapView.flyToPlace(item.lon, item.lat, null);
        return;
      }
      if (item.stationId != null) {
        mapView.clearPin();
        select(item.stationId);
        mapView.flyToStation(byId.get(item.stationId)!);
        return;
      }
      const best = bestCovering(item.lon, item.lat);
      mapView.showPin(item.lon, item.lat, item.name);
      select(best?.id ?? null);
      mapView.flyToPlace(item.lon, item.lat, best ? byId.get(best.id)! : null);
      // a school opens its own card, with Back leading to the best station that reaches it
      if (item.urn) openSchoolCard(item.urn);
    },
    onClear() {
      mapView.clearPin();
    },
  });
  document.querySelector("#panel .panel-head")!.after(search.root);

  // phones: the panel and the station/school card become bottom sheets over the map
  const panelRoot = document.getElementById("panel")!;
  const panelSheet = new Sheet(panelRoot, {
    label: "panel",
    peekTo: () => panelRoot.querySelector(".search"),
    onChange: (h) => detailRoot.hidden && mapView.setBottomInset(h),
  });
  const detailSheet = new Sheet(detailRoot, {
    label: "details",
    peekTo: () => detailRoot.querySelector(".verdict, .facts"),
    onChange: (h) => !detailRoot.hidden && mapView.setBottomInset(h),
  });
  panelSheet.attach();
  // typing a search needs room for the results
  panelRoot.addEventListener("focusin", (e) => {
    if (PHONE.matches && e.target instanceof HTMLElement && e.target.matches(".search-input")) panelSheet.set("full");
  });

  mapView.setModes(state.modes);
  recompute();
  if (state.selected != null && !scoredById.get(state.selected)!.shown) state.selected = null;
  mapView.setLinesVisible(state.showLines);
  mapView.map.once("load", () => {
    if (state.selected != null) {
      select(state.selected);
      mapView.flyToStation(byId.get(state.selected)!);
    }
  });
}

main().catch((err) => {
  document.body.append(el("div", { class: "fatal", text: String(err.message ?? err) }));
  console.error(err);
});
