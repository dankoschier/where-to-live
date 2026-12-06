import { METRICS } from "./metrics";
import { isPalette } from "./theme";
import { TRANSPORT_MODES, type CommuteMode, type MetricKey, type PriceType, type State, type TransportMode } from "./types";

export function defaultState(): State {
  return {
    weights: Object.fromEntries(METRICS.map((m) => [m.key, m.defaultWeight])) as Record<MetricKey, number>,
    commuteMode: "avg",
    priceType: "flat",
    maxPrice: null,
    maxCommute: null,
    showLines: false,
    selected: null,
    palette: "spectrum",
    modes: [...TRANSPORT_MODES],
  };
}

/** The view lives in the URL hash so it can be bookmarked or shared: #w=3,2,2,3,2,1,2,4&c=avg&p=flat... */
export function readHash(): State {
  const state = defaultState();
  const params = new URLSearchParams(location.hash.slice(1));
  const w = params.get("w")?.split(",").map(Number);
  // links made before a factor existed have fewer weights; the new ones keep their defaults
  if (w && w.length <= METRICS.length && w.every((x) => Number.isFinite(x) && x >= 0 && x <= 5)) {
    w.forEach((x, i) => (state.weights[METRICS[i].key] = x));
  }
  const c = params.get("c");
  if (c === "avg" || c === "max") state.commuteMode = c as CommuteMode;
  const p = params.get("p");
  if (p === "flat" || p === "house" || p === "all") state.priceType = p as PriceType;
  const mp = Number(params.get("mp"));
  if (mp > 0) state.maxPrice = mp;
  const mc = Number(params.get("mc"));
  if (mc > 0) state.maxCommute = mc;
  state.showLines = params.get("l") === "1";
  const m = params.get("m");
  if (m != null) state.modes = TRANSPORT_MODES.filter((x) => m.split(",").includes(x)) as TransportMode[];
  const pal = params.get("pal");
  if (isPalette(pal)) state.palette = pal;
  const s = params.get("s");
  if (s != null && s !== "" && Number.isInteger(Number(s))) state.selected = Number(s);
  return state;
}

export function writeHash(state: State): void {
  const params = new URLSearchParams();
  params.set("w", METRICS.map((m) => state.weights[m.key]).join(","));
  params.set("c", state.commuteMode);
  params.set("p", state.priceType);
  if (state.maxPrice != null) params.set("mp", String(state.maxPrice));
  if (state.maxCommute != null) params.set("mc", String(state.maxCommute));
  if (state.showLines) params.set("l", "1");
  if (state.selected != null) params.set("s", String(state.selected));
  if (state.palette !== "spectrum") params.set("pal", state.palette);
  if (state.modes.length < TRANSPORT_MODES.length) params.set("m", state.modes.join(","));
  history.replaceState(null, "", `#${params.toString().replace(/%2C/g, ",")}`);
}
