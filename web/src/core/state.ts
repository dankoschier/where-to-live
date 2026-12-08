import type { CityConfig } from "./city";
import { isPalette } from "./theme";
import { MAX_WEIGHT, type State } from "./types";

export function defaultState(city: CityConfig): State {
  return {
    weights: Object.fromEntries(city.metrics.map((m) => [m.key, m.defaultWeight])),
    options: Object.fromEntries(city.options.map((o) => [o.key, o.default])),
    limits: Object.fromEntries(city.limits.map((l) => [l.key, null])),
    toggles: Object.fromEntries(city.toggles.map((t) => [t.tag, t.categories.map((c) => c.id)])),
    showLines: false,
    selected: null,
    palette: "spectrum",
  };
}

/**
 * The view lives in the URL hash so it can be bookmarked or shared, e.g. London:
 * #f=3,2,3,2,2,4,3&c=avg&p=flat&mp=500000&l=1&s=42&pal=sunset&m=tube,dlr
 * f (the city's weightsKey, "w" by default): weights by metric position; options, limits and toggles use the
 * hash keys from the city config.
 */
export function readHash(city: CityConfig): State {
  const state = defaultState(city);
  const params = new URLSearchParams(location.hash.slice(1));
  city.upgradeHash?.(params);
  const w = params.get(city.weightsKey ?? "w")?.split(",").map(Number);
  // links made before a factor existed have fewer weights; the new ones keep their defaults
  if (w && w.length <= city.metrics.length && w.every((x) => Number.isInteger(x) && x >= 0 && x <= MAX_WEIGHT)) {
    w.forEach((x, i) => (state.weights[city.metrics[i].key] = x));
  }
  for (const o of city.options) {
    const v = params.get(o.hashKey);
    if (v != null && o.choices.some(([c]) => c === v)) state.options[o.key] = v;
  }
  for (const l of city.limits) {
    const raw = params.get(l.hashKey);
    const v = Number(raw);
    // 0 is a real limit (e.g. no favela residents), so only a missing or malformed value means "no limit"
    if (raw && Number.isFinite(v) && v >= 0) state.limits[l.key] = v;
  }
  state.showLines = params.get("l") === "1";
  const s = params.get("s");
  if (s != null && s !== "" && Number.isInteger(Number(s))) state.selected = Number(s);
  const pal = params.get("pal");
  if (isPalette(pal)) state.palette = pal;
  for (const t of city.toggles) {
    const v = params.get(t.hashKey);
    if (v != null) state.toggles[t.tag] = t.categories.map((c) => c.id).filter((id) => v.split(",").includes(id));
  }
  return state;
}

export function writeHash(city: CityConfig, state: State): void {
  const params = new URLSearchParams();
  params.set(city.weightsKey ?? "w", city.metrics.map((m) => state.weights[m.key]).join(","));
  for (const o of city.options) params.set(o.hashKey, state.options[o.key]);
  for (const l of city.limits) if (state.limits[l.key] != null) params.set(l.hashKey, String(state.limits[l.key]));
  if (state.showLines) params.set("l", "1");
  if (state.selected != null) params.set("s", String(state.selected));
  if (state.palette !== "spectrum") params.set("pal", state.palette);
  for (const t of city.toggles) {
    const on = state.toggles[t.tag] ?? [];
    if (on.length < t.categories.length) params.set(t.hashKey, on.join(","));
  }
  history.replaceState(null, "", `#${params.toString().replace(/%2C/g, ",")}`);
}
