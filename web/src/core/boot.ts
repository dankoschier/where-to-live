import "@fontsource-variable/atkinson-hyperlegible-next";
import "./style.css";
import type { CityConfig, CityLink, PoiContext, PoiPlugin } from "./city";
import { Detail } from "./detail";
import { el } from "./dom";
import { capitalise, ordinal } from "./format";
import { CatchmentIndex } from "./geo";
import { initInfoTips } from "./info";
import { MapView } from "./map";
import { Panel } from "./panel";
import { scoreAreas } from "./scoring";
import { Search, searchItem, type SearchItem } from "./search";
import { PHONE, Sheet } from "./sheet";
import { readHash, writeHash } from "./state";
import { citySwitcher, rememberCity } from "./switcher";
import { rampColour, setPalette, textOn, theme } from "./theme";
import type { Area, Meta, Scored, State } from "./types";

type FC = GeoJSON.FeatureCollection;

export interface BootOptions {
  /** the site root relative to this page: "" for a page at the root, "../" one folder down */
  root: string;
  /** the cities in the build (src/cities/index.ts), for the switcher */
  cities: CityLink[];
}

/** Start the app for one city: load its data, then wire the map, panel, card, search and sheets together. */
export function boot(city: CityConfig, opts: BootOptions) {
  run(city, opts).catch((err) => {
    document.body.append(el("div", { class: "fatal", text: String(err.message ?? err) }));
    console.error(err);
  });
}

async function run(city: CityConfig, opts: BootOptions) {
  // tabs cut titles short, so the city's name goes first
  const name = opts.cities.find((c) => c.id === city.id)?.name;
  document.title = name ? `${name} – ${city.title}` : city.title;
  rememberCity(city.id);
  // each city's data sits in data/<id>/ under the site root
  const dataUrl = (file: string) => `${opts.root}data/${city.id}/${file}`;
  const load = async <T,>(file: string): Promise<T> => {
    const missing = `Could not load ${file} for ${city.id}. Run "make data CITY=${city.id}" first.`;
    const r = await fetch(dataUrl(file));
    if (!r.ok) throw new Error(missing);
    // dev servers answer a missing file with the HTML page, so check it really is JSON
    try {
      return JSON.parse(await r.text()) as T;
    } catch {
      throw new Error(missing);
    }
  };

  initInfoTips();
  const plugins = city.pois ?? [];
  const pluginOf = (layer: string) => plugins.find((p) => p.id === layer);
  const [areasFc, meta, lines, ...poiFcs] = await Promise.all([
    load<FC>("areas.geojson"),
    load<Meta>("meta.json"),
    city.lines ? load<FC>(city.lines.file) : Promise.resolve(null),
    ...plugins.map((p) => load<FC>(p.file)),
  ]);
  // optional: without a search index only the areas themselves are searchable
  const searchIndex = await load<Record<string, unknown[][]>>("search.json").catch((err) => {
    console.warn(`Search covers ${city.nouns.many} only:`, err);
    return null;
  });
  city.init?.({ lines, meta });
  const poiData: Record<string, FC> = {};
  plugins.forEach((p, i) => {
    poiData[p.id] = poiFcs[i]!;
    p.init?.(poiFcs[i]!);
  });

  const areas = areasFc.features.map((f) => f.properties as Area);
  const byId = new Map(areas.map((a) => [a.id, a]));
  // one point per area at its label point: dots, rank badges and names
  const pointsFc: FC = {
    type: "FeatureCollection",
    features: areas.map((a) => ({
      type: "Feature",
      properties: { id: a.id, name: a.name, ...(city.areaIcon ? { icon: city.areaIcon.image(a) } : {}) },
      geometry: { type: "Point", coordinates: [a.lon, a.lat] },
    })),
  };

  const state: State = readHash(city);
  setPalette(state.palette);
  if (state.selected != null && !byId.has(state.selected)) state.selected = null;
  let scored: Scored[] = [];
  let scoredById = new Map<number, Scored>();
  const covering = new CatchmentIndex(areasFc);
  // a plugin card (London: a school), when open, replaces the area card; Back returns to the area it came from
  let openPoi: { layer: string; id: string } | null = null;
  let poiFromArea: number | null = null;

  const tooltip = document.getElementById("tooltip")!;
  // touch screens fire a fake hover on every tap; there the tap selects instead of showing a tooltip
  const canHover = window.matchMedia("(hover: hover)");
  const detailRoot = document.getElementById("detail")!;
  const detail = new Detail(detailRoot, city, meta, () => select(null));

  const scoreText = (sc: Scored) => (sc.score == null ? "–" : Math.round(sc.score).toString());
  const swatchFor = (sc: Scored, title: string) => {
    const colour = sc.pass && sc.score != null ? rampColour(theme().ramp, mapView.rampPosition(sc.score)) : theme().muted;
    return { colour, ink: textOn(colour), text: scoreText(sc), title };
  };
  /** Areas containing a point, shown ones only, best first. */
  const areasAt = (lon: number, lat: number) =>
    covering
      .covering(lon, lat)
      .map((id) => scoredById.get(id)!)
      .filter((sc) => sc.shown)
      .sort((a, b) => Number(b.pass) - Number(a.pass) || (b.score ?? -1) - (a.score ?? -1));

  const mapView = new MapView(
    document.getElementById("map")!,
    { areas: areasFc, points: pointsFc, lines, pois: poiData },
    {
      onHover(ids, point) {
        if (!ids.length || !point || !canHover.matches) {
          tooltip.hidden = true;
          return;
        }
        const [best, ...others] = ids.map((id) => ({ a: byId.get(id)!, sc: scoredById.get(id)! }));
        const inPlay = best.sc.pass && best.sc.score != null;
        const colour = inPlay ? rampColour(theme().ramp, mapView.rampPosition(best.sc.score)) : theme().muted;
        const standing = best.sc.score == null ? "No score yet" : best.sc.rank != null ? `${ordinal(best.sc.rank)} of ${ranked()}` : "Outside your limits";
        const children: Node[] = [
          el(
            "div",
            { class: "tt-head" },
            el("span", { class: "swatch", style: `background:${colour};color:${textOn(colour)}`, text: scoreText(best.sc) }),
            el("div", {}, el("div", { class: "tt-name", text: best.a.name }), el("div", { class: "tt-sub", text: standing })),
          ),
        ];
        if (city.areasOverlap && others.length) {
          const also = others.slice(0, 3).map((o) => `${o.a.name} (${scoreText(o.sc)})`);
          const more = others.length > 3 ? `, +${others.length - 3} more` : "";
          children.push(el("p", { class: "tt-also", text: `Also in reach: ${also.join(", ")}${more}` }));
        }
        showTooltip(children, point);
      },
      onHoverPoi(hit, point) {
        const plugin = hit && pluginOf(hit.layer);
        if (!hit || !plugin || !point || !canHover.matches) {
          tooltip.hidden = true;
          return;
        }
        const t = plugin.tooltip(hit.props);
        showTooltip([el("div", { class: "tt-name", text: t.name }), el("div", { class: "tt-sub", text: t.sub })], point);
      },
      onSelect: (id) => {
        // zoom to a newly picked area; clicking inside the one already open leaves the view alone
        const changed = id !== state.selected;
        select(id);
        if (id != null && changed) mapView.flyToArea(byId.get(id)!);
      },
      onSelectPoi: (layer, id) => openPoiCard(layer, id),
    },
    city,
  );

  // factors with no data at all (for example before a step has run) can't be weighted
  const available = new Set(city.metrics.filter((m) => areas.some((a) => m.value(a, state) != null)).map((m) => m.key));
  const switcher = citySwitcher(city.id, opts.cities, opts.root, () => {
    clearTimeout(hashTimer);
    writeHash(city, state);
  });
  const panel = new Panel(document.getElementById("panel")!, document.getElementById("legend")!, city, byId, meta, state, theme().ramp, available, switcher, {
    onChange(patch) {
      Object.assign(state, patch);
      if ("showLines" in patch) mapView.setLinesVisible(state.showLines);
      if ("toggles" in patch) applyLineToggle();
      if ("palette" in patch) {
        setPalette(state.palette);
        mapView.refreshColours();
        panel.setRamp(theme().ramp);
      }
      recompute();
      // a selected area whose category was just switched off goes away with it
      if (state.selected != null && !scoredById.get(state.selected)!.shown) select(null);
    },
    onPick(id) {
      panelSheet.set("peek");
      select(id);
      mapView.flyToArea(byId.get(id)!);
    },
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    panel.setRamp(theme().ramp);
    recompute();
  });

  /** The lines overlay follows the toggle it's tied to (London: rail lines follow the networks). */
  function applyLineToggle() {
    const tag = city.lines?.toggleTag;
    if (tag && state.toggles[tag]) mapView.setLineCategories(state.toggles[tag]);
  }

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

  function openPoiCard(layer: string, id: string) {
    if (!pluginOf(layer)) return;
    if (openPoi == null) poiFromArea = state.selected;
    openPoi = { layer, id };
    tooltip.hidden = true;
    mapView.setPoiFocus(openPoi);
    renderDetail(true);
  }

  function closePoiCard() {
    openPoi = null;
    mapView.setPoiFocus(null);
  }

  /** What a plugin may use when it draws (an area section, or its own card); its openPoi opens one of its own points. */
  function poiContext(plugin: PoiPlugin): PoiContext {
    const from = poiFromArea != null ? byId.get(poiFromArea) : undefined;
    return {
      theme: theme(),
      meta,
      dataUrl,
      areasAt: (lon, lat) =>
        areasAt(lon, lat).map((sc) => {
          const sw = swatchFor(sc, "Score");
          return { id: sc.id, name: byId.get(sc.id)!.name, score: sw.text, colour: sw.colour, ink: sw.ink };
        }),
      openArea: (id) => {
        closePoiCard();
        select(id);
        mapView.flyToArea(byId.get(id)!);
      },
      openPoi: (id) => openPoiCard(plugin.id, id),
      close: () => {
        closePoiCard();
        select(null);
      },
      back: from
        ? {
            label: `Back to ${from.name}`,
            onBack: () => {
              closePoiCard();
              renderDetail(true);
            },
          }
        : null,
    };
  }

  let poiRender = 0;
  function renderPoiCard(open: { layer: string; id: string }, scrollTop: boolean) {
    const token = ++poiRender;
    const wasHidden = detailRoot.hidden !== false;
    const plugin = pluginOf(open.layer)!;
    plugin
      .renderCard(detailRoot, open.id, poiContext(plugin))
      .then((ok) => {
        if (token !== poiRender || openPoi !== open) return;
        if (!ok) {
          closePoiCard();
          return renderDetail();
        }
        detailRoot.hidden = false;
        afterDetailRender(wasHidden);
        if (scrollTop) detailRoot.scrollTop = 0;
      })
      .catch((err) => {
        console.warn(err);
        closePoiCard();
        renderDetail();
      });
  }

  function renderDetail(scrollTop = false) {
    if (openPoi != null) return renderPoiCard(openPoi, scrollTop);
    if (scrollTop) detailRoot.scrollTop = 0;
    if (state.selected == null) {
      detail.hide();
      // the panel sheet is what covers the map again
      mapView.setBottomInset(PHONE.matches ? panelRoot.getBoundingClientRect().height : 0);
      return;
    }
    const sc = scoredById.get(state.selected)!;
    const wasHidden = detailRoot.hidden !== false;
    detail.show(byId.get(state.selected)!, sc, ranked(), state, theme(), mapView.rampPosition(sc.score), poiContext);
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
    scored = scoreAreas(areas, state, city);
    scoredById = new Map(scored.map((s) => [s.id, s]));
    mapView.update(scored);
    panel.update(scored, mapView.scoreStops, (v) => mapView.rampPosition(v), state.selected);
    renderDetail();
    clearTimeout(hashTimer);
    hashTimer = window.setTimeout(() => writeHash(city, state), 300);
  }

  function select(id: number | null) {
    // picking an area (or closing) leaves any open plugin card
    closePoiCard();
    state.selected = id;
    mapView.setSelected(id, Object.fromEntries(plugins.map((p) => [p.id, id != null ? p.idsForArea(byId.get(id)!) : []])));
    panel.update(scored, mapView.scoreStops, (v) => mapView.rampPosition(v), id);
    renderDetail();
    writeHash(city, state);
  }

  // search: areas from areas.geojson, places and other groups from search.json, plugin groups via the plugin
  const kind = capitalise(city.nouns.one);
  const boost = (k: string) => city.searchBoost[k] ?? 0;
  const items: SearchItem[] = areas.map((a) => searchItem(kind, a.name, a.lon, a.lat, boost(kind), { areaId: a.id }));
  for (const [group, rows] of Object.entries(searchIndex ?? {})) {
    const owner = plugins.find((p) => p.searchGroups?.includes(group));
    if (owner) {
      for (const it of owner.searchItems?.(group, rows) ?? []) items.push({ ...it, poiLayer: owner.id, boost: boost(it.kind) });
    } else {
      for (const [name, k, lon, lat] of rows) items.push(searchItem(String(k), String(name), Number(lon), Number(lat), boost(String(k))));
    }
  }
  const categoryLabel = (tag: string, id: string) => city.toggles.find((t) => t.tag === tag)?.categories.find((c) => c.id === id)?.label ?? id;
  const search = new Search(
    items,
    {
      describe(item) {
        if (item.areaId != null) {
          const a = byId.get(item.areaId)!;
          const sc = scoredById.get(a.id)!;
          if (!sc.shown) {
            const off = city.toggles.flatMap((t) => ([] as string[]).concat((a[t.tag] as string[] | string | undefined) ?? []).map((c) => categoryLabel(t.tag, c)));
            return { sub: `Hidden: ${off.join(" and ")} switched off` };
          }
          return { sub: city.areaSubtitle?.(a) ?? "", swatch: swatchFor(sc, "Score") };
        }
        const best = areasAt(item.lon, item.lat)[0] ?? null;
        const where = best ? city.text.inArea(byId.get(best.id)!.name) : city.text.outside(meta);
        return {
          sub: item.detail ? `${item.detail}. ${where}` : where,
          swatch: best ? swatchFor(best, `Score of ${byId.get(best.id)!.name}`) : undefined,
        };
      },
      onPick(item) {
        panelSheet.set("peek");
        if (item.areaId != null && !scoredById.get(item.areaId)!.shown) {
          // switched off: show where it is, without selecting it
          mapView.showPin(item.lon, item.lat, item.name);
          select(null);
          mapView.flyToPlace(item.lon, item.lat, null);
          return;
        }
        if (item.areaId != null) {
          mapView.clearPin();
          select(item.areaId);
          mapView.flyToArea(byId.get(item.areaId)!);
          return;
        }
        const best = areasAt(item.lon, item.lat)[0] ?? null;
        mapView.showPin(item.lon, item.lat, item.name);
        select(best?.id ?? null);
        mapView.flyToPlace(item.lon, item.lat, best ? byId.get(best.id)! : null);
        // a plugin point opens its own card, with Back leading to the best area that reaches it
        if (item.poiId && item.poiLayer) openPoiCard(item.poiLayer, item.poiId);
      },
      onClear() {
        mapView.clearPin();
      },
    },
    city.search,
  );
  document.querySelector("#panel .panel-head")!.after(search.root);

  // phones: the panel and the area/plugin card become bottom sheets over the map
  const panelRoot = document.getElementById("panel")!;
  const panelSheet = new Sheet(panelRoot, {
    label: "panel",
    peekTo: () => panelRoot.querySelector(".search"),
    onChange: (h) => detailRoot.hidden && mapView.setBottomInset(h),
  });
  const detailSheet = new Sheet(detailRoot, {
    label: "details",
    peekTo: () => detailRoot.querySelector([".verdict", ...plugins.map((p) => p.peekSelector)].filter(Boolean).join(", ")),
    onChange: (h) => !detailRoot.hidden && mapView.setBottomInset(h),
  });
  panelSheet.attach();
  // typing a search needs room for the results
  panelRoot.addEventListener("focusin", (e) => {
    if (PHONE.matches && e.target instanceof HTMLElement && e.target.matches(".search-input")) panelSheet.set("full");
  });

  applyLineToggle();
  recompute();
  if (state.selected != null && !scoredById.get(state.selected)!.shown) state.selected = null;
  mapView.setLinesVisible(state.showLines);
  mapView.map.once("load", () => {
    if (state.selected != null) {
      select(state.selected);
      mapView.flyToArea(byId.get(state.selected)!);
    }
  });
}
