import type { ExpressionSpecification, FilterSpecification } from "@maplibre/maplibre-gl-style-spec";
import { AttributionControl, type GeoJSONSource, LngLatBounds, Map as MlMap, Marker, NavigationControl, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// let Vite bundle MapLibre's worker; its default URL breaks under Vite's dependency pre-bundling
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { rampExpression, reducedMotion, theme, type MapTheme } from "./theme";
import { el } from "./dom";
import { PHONE, SIDE } from "./sheet";
import { rankPosition } from "./scoring";
import type { CityConfig, PoiPlugin } from "./city";
import type { Area, Scored } from "./types";

setWorkerUrl(workerUrl);

type FC = GeoJSON.FeatureCollection;

export interface MapData {
  /** area polygons (areas.geojson) */
  areas: FC;
  /** one point per area at its label point, built from the areas' lon/lat */
  points: FC;
  lines: FC | null;
  /** each point layer's features, by plugin id */
  pois: Record<string, FC>;
}

export interface MapHandlers {
  onHover(areaIds: number[], point: { x: number; y: number } | null): void;
  onHoverPoi(hit: { layer: string; props: Record<string, unknown> } | null, point: { x: number; y: number } | null): void;
  onSelect(areaId: number | null): void;
  onSelectPoi(layer: string, id: string): void;
}

// map ids of a point layer (London: schools, new homes): its source and its layers
const poiSource = (layer: string) => `poi-${layer}`;
const poiLayer = (layer: string, focus = false) => `poi-${layer}${focus ? "-focus" : ""}`;
// basemap layers drawn above the score surface so rivers, parks and their names stay visible
const ABOVE_SCORES = ["water", "waterway", "water_name", "park", "landuse_park"];
// basemap labels are tuned for a plain background; over the score fill they need more size and weight
const LABEL_SCALE = 1.12;
const LABEL_MIN_PX = 12;
// how far other areas fade back while one is selected
const SPOTLIGHT_DIM = 0.72;

/** Scale a text-size value (a number or a zoom interpolation over numbers), never below the minimum. */
function scaleSize<T>(size: T): T {
  const f = (v: number) => Math.max(v * LABEL_SCALE, LABEL_MIN_PX);
  if (typeof size === "number") return f(size) as T;
  if (Array.isArray(size) && size[0] === "interpolate") {
    return size.map((v, i) => (i >= 4 && i % 2 === 0 && typeof v === "number" ? f(v) : v)) as T;
  }
  return size;
}

const PASS: ExpressionSpecification = ["boolean", ["feature-state", "pass"], true];
const HAS_SCORE: ExpressionSpecification = ["boolean", ["feature-state", "has"], true];
const SHOWN: ExpressionSpecification = ["boolean", ["feature-state", "shown"], true];
const RANK: ExpressionSpecification = ["coalesce", ["get", "rank"], 999];
const TOP10: FilterSpecification = ["<=", RANK, 10];

/** Scores, rank and filter flags change on every slider move; geometry never does. */
export class MapView {
  readonly map: MlMap;
  private theme: MapTheme;
  private scored = new Map<number, Scored>();
  // scores of the areas in play, ascending; colours follow rank within these
  private inPlay: number[] = [];
  private hovered: number | null = null;
  private selected: number | null = null;
  // per point layer: the points shown for the selected area
  private poiIds: Record<string, string[]> = {};
  private showLines = false;
  private lineCategories: string[] | null = null;
  private orderTimer: number | undefined;
  // animated opacity factors: the load-in fade and the selection spotlight
  private reveal = reducedMotion() ? 1 : 0;
  private spot: { id: number | null; amount: number } = { id: null, amount: 0 };
  private tweens = new Map<string, number>();
  private pin: Marker | null = null;
  // phones: how much of the screen the bottom sheet covers, so the camera frames things above it
  private bottomInset = 0;
  private focusedPoi: { layer: string; id: string } | null = null;

  constructor(
    container: HTMLElement,
    private data: MapData,
    private handlers: MapHandlers,
    private city: CityConfig,
  ) {
    this.theme = theme();
    // keep the city clear of the panel: beside it on desktop, between the legend and the bottom sheet on phones
    const narrow = PHONE.matches;
    this.map = new MlMap({
      container,
      style: this.theme.style,
      bounds: city.bounds,
      fitBoundsOptions: {
        padding: SIDE.matches
          ? { left: Math.min(380, window.innerWidth * 0.46) + 8, right: 8, top: 8, bottom: 8 }
          : narrow
          ? { left: 8, right: 8, top: 64, bottom: 150 }
          : { left: 410, right: 40, top: 40, bottom: 40 },
      },
      attributionControl: false,
      maxZoom: 17,
      minZoom: city.minZoom ?? 9,
    });
    this.map.addControl(new NavigationControl({ showCompass: false }), "bottom-right");
    this.map.addControl(new AttributionControl({ compact: true, customAttribution: city.attribution }), "bottom-right");
    this.map.on("style.load", () => this.addLayers());
    this.map.once("load", () => {
      // start with the attribution collapsed to its (i) button
      container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
      // the one orchestrated moment: the catchments fade in over the city
      if (this.reveal < 1) this.animate("reveal", 900, (k) => (this.reveal = k));
    });
    this.bindPointer();
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      this.theme = theme();
      this.map.setStyle(this.theme.style);
    });
  }

  /** Darker (or brighter) names with a solid halo, so they read over any score colour. */
  private restyleLabels() {
    const m = this.map;
    const t = this.theme;
    for (const l of m.getStyle().layers) {
      if (l.type !== "symbol" || !l.layout?.["text-field"] || /shield|oneway/.test(l.id)) continue;
      const water = /water/.test(l.id);
      m.setPaintProperty(l.id, "text-color", water ? t.waterLabel : t.labelInk);
      m.setPaintProperty(l.id, "text-halo-color", t.labelHalo);
      m.setPaintProperty(l.id, "text-halo-width", 1.6);
      m.setPaintProperty(l.id, "text-halo-blur", 0.4);
      // small italic caps (neighbourhood names) are the hardest to read; keep italics for water only
      if (!water && JSON.stringify(l.layout["text-font"] ?? "").includes("Italic")) {
        m.setLayoutProperty(l.id, "text-font", ["Noto Sans Regular"]);
      }
      const size = l.layout["text-size"];
      if (size != null) m.setLayoutProperty(l.id, "text-size", scaleSize(size));
    }
  }

  /** Fill opacity: thinner when zoomed in so streets show through; others fade back around a selection. */
  private opacityExpression(): ExpressionSpecification {
    const t = this.theme;
    const { id, amount } = this.spot;
    const at = (base: number): ExpressionSpecification => {
      const others = 1 - SPOTLIGHT_DIM * amount;
      const scoredOpacity: ExpressionSpecification | number =
        id == null || amount === 0 ? base * this.reveal : ["case", ["==", ["get", "id"], id], base * this.reveal, base * this.reveal * others];
      return ["case", ["!", SHOWN], 0, ["all", PASS, HAS_SCORE], scoredOpacity, t.mutedOpacity * this.reveal * others];
    };
    return ["interpolate", ["linear"], ["zoom"], 10, at(0.88), 15, at(0.7)];
  }

  private fillColour(): ExpressionSpecification {
    const t01: ExpressionSpecification = ["coalesce", ["feature-state", "t"], 0];
    return ["case", ["all", PASS, HAS_SCORE], rampExpression(this.theme.ramp, t01) as ExpressionSpecification, this.theme.muted];
  }

  /** Re-read the palette (the basemap style stays). */
  refreshColours() {
    this.theme = theme();
    if (this.map.getLayer("catchment-fill")) this.map.setPaintProperty("catchment-fill", "fill-color", this.fillColour());
  }

  private refreshOpacity() {
    if (this.map.getLayer("catchment-fill")) this.map.setPaintProperty("catchment-fill", "fill-opacity", this.opacityExpression());
  }

  /** Step a value from 0 to 1 over `ms`, easing out, repainting the fill each frame. */
  private animate(key: string, ms: number, set: (k: number) => void, done?: () => void) {
    cancelAnimationFrame(this.tweens.get(key) ?? 0);
    if (reducedMotion()) {
      set(1);
      this.refreshOpacity();
      done?.();
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const x = Math.min((now - start) / ms, 1);
      set(1 - (1 - x) ** 3);
      this.refreshOpacity();
      if (x < 1) this.tweens.set(key, requestAnimationFrame(step));
      else done?.();
    };
    this.tweens.set(key, requestAnimationFrame(step));
  }

  private addLayers() {
    const m = this.map;
    const t = this.theme;
    this.restyleLabels();
    const layers = m.getStyle().layers;
    // the score surface covers side streets and paths but sits under main roads, rail and labels
    const below =
      layers.find((l) => l.id === "highway_major_casing")?.id ??
      layers.find((l) => /^(aeroway|road|highway|railway|bridge)/.test(l.id))?.id;

    // internal names: "catchments" holds the area polygons, "stations" their label points
    m.addSource("catchments", { type: "geojson", data: this.data.areas, promoteId: "id" });
    m.addSource("stations", { type: "geojson", data: this.data.points, promoteId: "id" });
    if (this.data.lines) m.addSource("lines", { type: "geojson", data: this.data.lines });
    for (const p of this.pois()) m.addSource(poiSource(p.id), { type: "geojson", data: this.data.pois[p.id] });

    m.addLayer(
      {
        id: "catchment-fill",
        type: "fill",
        source: "catchments",
        layout: { "fill-sort-key": ["coalesce", ["get", "sort"], -1] },
        paint: {
          "fill-color": this.fillColour(),
          "fill-opacity": this.opacityExpression(),
        },
      },
      below,
    );
    for (const id of ABOVE_SCORES) if (below && m.getLayer(id)) m.moveLayer(id, below);

    if (this.data.lines) m.addLayer({
      id: "lines",
      type: "line",
      source: "lines",
      layout: { visibility: this.showLines ? "visible" : "none", "line-join": "round", "line-cap": "round" },
      filter: this.linesFilter(),
      paint: { "line-color": ["get", "colour"], "line-width": ["interpolate", ["linear"], ["zoom"], 10, 1.5, 14, 3], "line-opacity": 0.9 },
    });

    for (const [id, filterOf, glowWidth, lineWidth] of [
      ["hover", () => this.hovered, 8, 1.5],
      ["selected", () => this.selected, 12, 2.5],
    ] as const) {
      const filter: FilterSpecification = ["==", ["get", "id"], filterOf() ?? -1];
      m.addLayer({
        id: `${id}-glow`,
        type: "line",
        source: "catchments",
        filter,
        paint: { "line-color": t.halo, "line-width": glowWidth, "line-blur": glowWidth * 0.7, "line-opacity": 0.9 },
      });
      m.addLayer({
        id: `${id}-line`,
        type: "line",
        source: "catchments",
        filter,
        paint: { "line-color": t.ink, "line-width": lineWidth },
      });
    }

    for (const p of this.pois()) this.addPoiLayers(p, t);

    if (this.city.areaIcon) {
      // the city's own markers (London: roundels), small from afar; faded outside the limits, gone when hidden
      for (const [name, img] of Object.entries(this.city.areaIcon.images(t))) {
        if (m.hasImage(name)) m.removeImage(name);
        m.addImage(name, img, { pixelRatio: 2 });
      }
      m.addLayer({
        id: "stations",
        type: "symbol",
        source: "stations",
        layout: {
          "icon-image": ["get", "icon"],
          "icon-size": ["interpolate", ["linear"], ["zoom"], 9, 0.4, 11, 0.55, 13, 0.8, 15, 1.05],
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
        },
        paint: { "icon-opacity": ["case", ["!", SHOWN], 0, PASS, 1, 0.4] },
      });
    }
    // otherwise small ink dots from afar, station markers (hollow, outlined) once zoomed in
    else m.addLayer({
      id: "stations",
      type: "circle",
      source: "stations",
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 1.3, 11, 2, 12.5, 3.5, 15, 6.5],
        "circle-color": ["interpolate", ["linear"], ["zoom"], 11, t.ink, 12.5, t.stationFill],
        "circle-stroke-color": t.ink,
        "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 11, 0, 12.5, 1.5, 15, 2],
        "circle-opacity": ["case", ["!", SHOWN], 0, PASS, 0.85, 0.35],
        "circle-stroke-opacity": ["case", ["!", SHOWN], 0, PASS, 1, 0.4],
      },
    });
    // invisible, larger hit area so stations are easy to hover and click
    m.addLayer({
      id: "stations-hit",
      type: "circle",
      source: "stations",
      paint: { "circle-radius": 12, "circle-opacity": 0 },
    });

    // the top ten: numbered badges that always show, names that make way for each other
    m.addLayer({
      id: "rank-badge",
      type: "circle",
      source: "stations",
      filter: TOP10,
      layout: { "circle-sort-key": ["-", 100, RANK] },
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 8.5, 14, 11],
        "circle-color": t.badge,
        "circle-stroke-color": t.halo,
        "circle-stroke-width": 2,
      },
    });
    m.addLayer({
      id: "rank-num",
      type: "symbol",
      source: "stations",
      filter: TOP10,
      layout: {
        "text-field": ["to-string", ["get", "rank"]],
        "text-font": ["Noto Sans Bold"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 9, 10.5, 14, 13],
        "text-allow-overlap": true,
        "text-ignore-placement": true,
        "symbol-sort-key": ["-", 100, RANK],
      },
      paint: { "text-color": t.badgeText },
    });
    m.addLayer({
      id: "station-labels",
      type: "symbol",
      source: "stations",
      filter: TOP10,
      layout: {
        "text-field": ["get", "name"],
        "text-font": ["Noto Sans Bold"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 9, 12.5, 14, 15],
        "text-variable-anchor": ["left", "right", "top", "bottom"],
        "text-radial-offset": 1.05,
        "text-justify": "auto",
        "text-optional": true,
        "symbol-sort-key": RANK,
      },
      paint: { "text-color": t.ink, "text-halo-color": t.halo, "text-halo-width": 2.2 },
    });

    this.pushState();
    this.pushOrder();
  }

  /** Fast path for slider drags: colours and filter flags via feature-state (no re-tiling). */
  update(scored: Scored[]) {
    this.scored = new Map(scored.map((s) => [s.id, s]));
    // stretch the colours over the stations still in play, so the candidates are easy to tell apart
    this.inPlay = scored.filter((s) => s.shown && s.pass && s.score != null).map((s) => s.score!).sort((a, b) => a - b);
    this.pushState();
    // draw order and labels need a data update, which is slower; do it once the user pauses
    clearTimeout(this.orderTimer);
    this.orderTimer = window.setTimeout(() => this.pushOrder(), 120);
  }

  /** Lowest, median and highest score in play, for the legend. */
  get scoreStops(): [number, number, number] | null {
    const v = this.inPlay;
    return v.length ? [v[0], v[Math.floor((v.length - 1) / 2)], v[v.length - 1]] : null;
  }

  /** Position of a score on the colour ramp (0 = worst in play, 1 = best). */
  rampPosition(score: number | null): number {
    // by rank, so every colour band covers about the same number of stations
    return score == null ? 0 : rankPosition(this.inPlay, score);
  }


  private pushState() {
    if (!this.map.getSource("catchments")) return;
    for (const s of this.scored.values()) {
      const state = { t: this.rampPosition(s.score), pass: s.pass, has: s.score != null, shown: s.shown };
      this.map.setFeatureState({ source: "catchments", id: s.id }, state);
      this.map.setFeatureState({ source: "stations", id: s.id }, { pass: s.pass && s.score != null, shown: s.shown });
    }
  }

  private pushOrder() {
    const catchments = this.map.getSource<GeoJSONSource>("catchments");
    const stations = this.map.getSource<GeoJSONSource>("stations");
    if (!catchments || !stations || !this.scored.size) return;
    const sortOf = (id: number) => {
      const s = this.scored.get(id);
      return s && s.shown && s.pass && s.score != null ? s.score : -1;
    };
    for (const f of this.data.areas.features) f.properties!.sort = sortOf(f.properties!.id);
    for (const f of this.data.points.features) f.properties!.rank = this.scored.get(f.properties!.id)?.rank ?? null;
    catchments.setData(this.data.areas);
    stations.setData(this.data.points);
  }

  setHovered(id: number | null) {
    if (id === this.hovered) return;
    this.hovered = id;
    for (const l of ["hover-glow", "hover-line"]) {
      if (this.map.getLayer(l)) this.map.setFilter(l, ["==", ["get", "id"], id ?? -1]);
    }
  }

  /** The point layers that have data, in drawing order. */
  private pois(): PoiPlugin[] {
    return (this.city.pois ?? []).filter((p) => this.data.pois[p.id]);
  }

  private poiFilter(p: PoiPlugin, focus: boolean): FilterSpecification {
    return focus
      ? ["==", ["get", p.idProp], this.focusedPoi?.layer === p.id ? this.focusedPoi.id : ""]
      : ["in", ["get", p.idProp], ["literal", this.poiIds[p.id] ?? []]];
  }

  /** A point layer: its points for the selected area, and the point whose card is open drawn larger (even outside it). */
  private addPoiLayers(p: PoiPlugin, t: MapTheme) {
    const m = this.map;
    const src = poiSource(p.id);
    if (p.icons) {
      for (const [name, img] of Object.entries(p.icons.images(t))) {
        if (m.hasImage(name)) m.removeImage(name);
        m.addImage(name, img, { pixelRatio: 2 });
      }
      for (const focus of [false, true]) {
        const k = focus ? 1.45 : 1;
        m.addLayer({
          id: poiLayer(p.id, focus),
          type: "symbol",
          source: src,
          filter: this.poiFilter(p, focus),
          layout: {
            "icon-image": p.icons.image,
            "icon-size": ["interpolate", ["linear"], ["zoom"], 11, 0.75 * k, 15, 1.1 * k],
            "icon-allow-overlap": true,
            "icon-ignore-placement": true,
          },
        });
      }
      return;
    }
    m.addLayer({
      id: poiLayer(p.id),
      type: "circle",
      source: src,
      filter: this.poiFilter(p, false),
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 4.5, 15, 7.5],
        "circle-color": p.colour!(t),
        "circle-stroke-color": t.halo,
        "circle-stroke-width": 2,
      },
    });
    m.addLayer({
      id: poiLayer(p.id, true),
      type: "circle",
      source: src,
      filter: this.poiFilter(p, true),
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, 7, 15, 11],
        "circle-color": p.colour!(t),
        "circle-stroke-color": t.ink,
        "circle-stroke-width": 3,
      },
    });
  }

  setSelected(id: number | null, poiIds: Record<string, string[]>) {
    const was = this.selected;
    this.selected = id;
    this.poiIds = poiIds;
    for (const l of ["selected-glow", "selected-line"]) {
      if (this.map.getLayer(l)) this.map.setFilter(l, ["==", ["get", "id"], id ?? -1]);
    }
    for (const p of this.pois()) if (this.map.getLayer(poiLayer(p.id))) this.map.setFilter(poiLayer(p.id), this.poiFilter(p, false));
    // spotlight: fade the other areas back while one is selected
    if (id != null && was == null) {
      this.spot = { id, amount: 0 };
      this.animate("spot", 350, (k) => (this.spot.amount = k));
    } else if (id != null) {
      this.spot = { id, amount: 1 };
      cancelAnimationFrame(this.tweens.get("spot") ?? 0);
      this.refreshOpacity();
    } else if (was != null) {
      this.animate("spot", 300, (k) => (this.spot.amount = 1 - k), () => (this.spot = { id: null, amount: 0 }));
    }
  }

  private linesFilter(): FilterSpecification {
    const prop = this.city.lines?.property;
    return this.lineCategories && prop ? ["in", ["get", prop], ["literal", this.lineCategories]] : ["boolean", true];
  }

  /** The lines overlay only shows the categories that are switched on (London: networks). */
  setLineCategories(categories: string[]) {
    this.lineCategories = categories;
    if (this.map.getLayer("lines")) this.map.setFilter("lines", this.linesFilter());
  }

  setPoiFocus(focus: { layer: string; id: string } | null) {
    this.focusedPoi = focus;
    for (const p of this.pois()) if (this.map.getLayer(poiLayer(p.id, true))) this.map.setFilter(poiLayer(p.id, true), this.poiFilter(p, true));
  }

  setLinesVisible(on: boolean) {
    this.showLines = on;
    if (this.map.getLayer("lines")) this.map.setLayoutProperty("lines", "visibility", on ? "visible" : "none");
  }

  setBottomInset(px: number) {
    this.bottomInset = px;
  }

  /** A labelled pin for a searched place, school or postcode. */
  showPin(lon: number, lat: number, label: string) {
    this.clearPin();
    const pin = el("div", { class: "pin", "aria-hidden": "true" }, el("span", { class: "pin-label", text: label }), el("i"));
    this.pin = new Marker({ element: pin, anchor: "bottom" }).setLngLat([lon, lat]).addTo(this.map);
  }

  clearPin() {
    this.pin?.remove();
    this.pin = null;
  }

  /** Frame a searched point, together with the area it falls in (if any). */
  flyToPlace(lon: number, lat: number, area: Area | null) {
    if (area) return this.flyToArea(area, [lon, lat]);
    // on phones, shift the point up into the part of the map the sheet doesn't cover
    const side = document.getElementById("panel")?.offsetWidth ?? 0;
    const offset: [number, number] = SIDE.matches ? [side / 2, 20] : PHONE.matches ? [0, -this.bottomInset / 2 + 40] : [0, 0];
    this.map.easeTo({ center: [lon, lat], zoom: 14, offset, duration: reducedMotion() ? 0 : 900 });
  }

  flyToArea(area: Area, include?: [number, number]) {
    const f = this.data.areas.features.find((x) => x.properties!.id === area.id);
    const bounds = new LngLatBounds();
    if (include) bounds.extend(include);
    const walk = (c: unknown): void => {
      if (Array.isArray(c) && typeof c[0] === "number") bounds.extend(c as [number, number]);
      else if (Array.isArray(c)) c.forEach(walk);
    };
    if (f) walk((f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon).coordinates);
    else bounds.extend([area.lon, area.lat]);
    const viewH = this.map.getContainer().clientHeight;
    this.map.fitBounds(bounds, {
      // desktop: clear of the panel, the card and the legend; phones: between the legend and the sheet
      padding: SIDE.matches
        ? { left: (document.getElementById("panel")?.offsetWidth ?? 0) + 24, right: 24, top: 72, bottom: 24 }
        : PHONE.matches
        ? { left: 24, right: 24, top: 112, bottom: Math.min(this.bottomInset + 24, viewH - 240) }
        : { left: 430, right: 450, top: 60, bottom: 220 },
      maxZoom: 15,
      duration: reducedMotion() ? 0 : 900,
    });
  }

  /** Areas covering the point, best first (one, unless areas overlap). */
  private stationsAt(point: { x: number; y: number }): number[] {
    // hidden areas are still rendered (transparent), so drop them here
    const shown = (id: number) => this.scored.get(id)?.shown !== false;
    const hit = this.map.queryRenderedFeatures([point.x, point.y], { layers: ["stations-hit"] }).filter((f) => shown(f.properties.id as number));
    if (hit.length) return [hit[0].properties.id as number];
    const ids = [...new Set(this.map.queryRenderedFeatures([point.x, point.y], { layers: ["catchment-fill"] }).map((f) => f.properties.id as number))].filter(shown);
    const score = (id: number) => {
      const s = this.scored.get(id);
      return s?.pass && s.score != null ? s.score : -1;
    };
    return ids.sort((a, b) => score(b) - score(a));
  }

  /** The plugin point under the cursor (the topmost), if there is one. */
  private poiAt(point: { x: number; y: number }): { layer: string; props: Record<string, unknown> } | null {
    const layers = this.pois().flatMap((p) => [poiLayer(p.id), poiLayer(p.id, true)]).filter((l) => this.map.getLayer(l));
    if (!layers.length) return null;
    const f = this.map.queryRenderedFeatures([point.x, point.y], { layers })[0];
    return f ? { layer: f.layer.id.replace(/^poi-/, "").replace(/-focus$/, ""), props: f.properties } : null;
  }

  private bindPointer() {
    const m = this.map;
    m.on("mousemove", (e) => {
      if (!m.getLayer("catchment-fill")) return;
      const poi = this.poiAt(e.point);
      if (poi) {
        this.handlers.onHoverPoi(poi, e.point);
        this.handlers.onHover([], null);
        this.setHovered(null);
        m.getCanvas().style.cursor = "pointer";
        return;
      }
      this.handlers.onHoverPoi(null, null);
      const ids = this.stationsAt(e.point);
      this.setHovered(ids[0] ?? null);
      m.getCanvas().style.cursor = ids.length ? "pointer" : "";
      this.handlers.onHover(ids, ids.length ? e.point : null);
    });
    m.on("mouseout", () => {
      this.setHovered(null);
      this.handlers.onHover([], null);
      this.handlers.onHoverPoi(null, null);
    });
    m.on("click", (e) => {
      if (!m.getLayer("catchment-fill")) return;
      const poi = this.poiAt(e.point);
      const plugin = poi && this.pois().find((p) => p.id === poi.layer);
      if (poi && plugin) return this.handlers.onSelectPoi(poi.layer, String(poi.props[plugin.idProp]));
      const ids = this.stationsAt(e.point);
      this.handlers.onSelect(ids[0] ?? null);
    });
  }
}
