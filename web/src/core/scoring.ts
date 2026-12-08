import type { CityConfig } from "./city";
import type { Area, Scored, State } from "./types";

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
 * Used to spread map colours evenly across areas rather than linearly across scores.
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
export function weightedScore(pct: Record<string, number>, weights: Record<string, number>): number | null {
  let sum = 0;
  let wsum = 0;
  for (const [key, w] of Object.entries(weights)) {
    const p = pct[key];
    if (w > 0 && p != null) {
      sum += w * p;
      wsum += w;
    }
  }
  return wsum > 0 ? sum / wsum : null;
}

/** Within every limit that is set and applies (an area with no value for a limit isn't ruled out by it). */
export function passesFilters(a: Area, state: State, city: Pick<CityConfig, "limits">): boolean {
  for (const l of city.limits) {
    const max = state.limits[l.key];
    if (max == null || (l.when && !l.when(state))) continue;
    const v = l.value(a, state);
    if (v != null && v > max) return false;
  }
  return true;
}

/** Hidden when, for some toggle, every category the area belongs to is switched off. Areas without the tag always show. */
export function isShown(a: Area, state: State, city: Pick<CityConfig, "toggles">): boolean {
  for (const t of city.toggles) {
    const raw = a[t.tag];
    const cats = Array.isArray(raw) ? (raw as string[]) : raw == null ? [] : [String(raw)];
    const on = state.toggles[t.tag];
    if (cats.length && on && !cats.some((c) => on.includes(c))) return false;
  }
  return true;
}

export function scoreAreas(areas: Area[], state: State, city: Pick<CityConfig, "metrics" | "limits" | "toggles">): Scored[] {
  const pcts = new Map<string, (number | null)[]>();
  for (const m of city.metrics) {
    pcts.set(m.key, percentileRanks(areas.map((a) => m.value(a, state)), m.better === "higher"));
  }
  const scored: Scored[] = areas.map((a, i) => {
    const pct: Record<string, number> = {};
    for (const m of city.metrics) {
      const p = pcts.get(m.key)![i];
      if (p != null) pct[m.key] = p;
    }
    return { id: a.id, score: weightedScore(pct, state.weights), rank: null, pass: passesFilters(a, state, city), shown: isShown(a, state, city), pct };
  });
  const ranked = scored.filter((r) => r.shown && r.pass && r.score != null).sort((a, b) => b.score! - a.score!);
  ranked.forEach((r, i) => (r.rank = i + 1));
  return scored;
}
