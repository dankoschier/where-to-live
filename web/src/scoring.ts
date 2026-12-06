import { METRICS, type MetricDef, commuteMinutes, priceOf } from "./metrics";
import type { MetricKey, Scored, State, Station } from "./types";

/**
 * Percentile rank (0-100) of each value among the non-null values, mid-rank for ties.
 * Flipped when lower is better, so 100 always means "best".
 */
export function percentileRanks(values: (number | null)[], higherIsBetter: boolean): (number | null)[] {
  const present = values.filter((v): v is number => v != null).sort((a, b) => a - b);
  const n = present.length;
  if (n === 0) return values.map(() => null);
  if (n === 1) return values.map((v) => (v == null ? null : 50));
  return values.map((v) => {
    if (v == null) return null;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (present[mid] < v) lo = mid + 1;
      else hi = mid;
    }
    const below = lo;
    let equal = 0;
    while (below + equal < n && present[below + equal] === v) equal++;
    const pct = ((below + (equal - 1) / 2) / (n - 1)) * 100;
    return higherIsBetter ? pct : 100 - pct;
  });
}

/**
 * Where a value sits among sorted values, 0 (lowest) to 1 (highest), mid-rank for ties.
 * Used to spread map colours evenly across stations rather than linearly across scores.
 */
export function rankPosition(sorted: number[], v: number): number {
  const n = sorted.length;
  if (n < 2) return 1;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  let equal = 0;
  while (lo + equal < n && sorted[lo + equal] === v) equal++;
  return Math.min(Math.max((lo + Math.max(equal - 1, 0) / 2) / (n - 1), 0), 1);
}

/** Weighted mean of the available percentiles; metrics without data drop out of the weighting. */
export function weightedScore(pct: Partial<Record<MetricKey, number>>, weights: Record<MetricKey, number>): number | null {
  let sum = 0;
  let wsum = 0;
  for (const [key, w] of Object.entries(weights) as [MetricKey, number][]) {
    const p = pct[key];
    if (w > 0 && p != null) {
      sum += w * p;
      wsum += w;
    }
  }
  return wsum > 0 ? sum / wsum : null;
}

export function passesFilters(s: Station, state: State): boolean {
  if (state.maxPrice != null) {
    const p = priceOf(s, state.priceType);
    if (p != null && p > state.maxPrice) return false;
  }
  if (state.maxCommute != null) {
    const worst = commuteMinutes(s, "max");
    if (worst != null && worst > state.maxCommute) return false;
  }
  return true;
}

/** Shown while at least one of its modes is switched on (stations without mode data always show). */
export function isShown(s: Station, state: State): boolean {
  return !s.modes.length || s.modes.some((m) => (state.modes as string[]).includes(m));
}

export function scoreStations(stations: Station[], state: State, metrics: MetricDef[] = METRICS): Scored[] {
  const pcts = new Map<MetricKey, (number | null)[]>();
  for (const m of metrics) {
    pcts.set(m.key, percentileRanks(stations.map((s) => m.value(s, state)), m.better === "higher"));
  }
  const scored: Scored[] = stations.map((s, i) => {
    const pct: Partial<Record<MetricKey, number>> = {};
    for (const m of metrics) {
      const p = pcts.get(m.key)![i];
      if (p != null) pct[m.key] = p;
    }
    return { id: s.id, score: weightedScore(pct, state.weights), rank: null, pass: passesFilters(s, state), shown: isShown(s, state), pct };
  });
  const ranked = scored.filter((r) => r.shown && r.pass && r.score != null).sort((a, b) => b.score! - a.score!);
  ranked.forEach((r, i) => (r.rank = i + 1));
  return scored;
}
