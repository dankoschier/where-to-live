import { describe, expect, it } from "vitest";
import { commuteMinutes } from "./metrics";
import { percentileRanks, rankPosition, scoreStations, weightedScore } from "./scoring";
import type { MetricKey, State, Station } from "./types";

const weights = (w: Partial<Record<MetricKey, number>>): Record<MetricKey, number> => ({
  safety: 0,
  primary: 0,
  secondary: 0,
  affordability: 0,
  green: 0,
  air: 0,
  amenities: 0,
  commute: 0,
  centre: 0,
  character: 0,
  ...w,
});

const baseState = (w: Partial<Record<MetricKey, number>>): State => ({
  weights: weights(w),
  commuteMode: "avg",
  priceType: "flat",
  maxPrice: null,
  maxCommute: null,
  showLines: false,
  selected: null,
  palette: "spectrum",
  modes: ["tube", "overground", "elizabeth-line", "dlr"],
});

const station = (id: number, props: Record<string, unknown>): Station =>
  ({ id, naptan: `s${id}`, name: `S${id}`, modes: [], lines: [], lon: 0, lat: 0, area_km2: 3, ...props }) as Station;

describe("percentileRanks", () => {
  it("spreads distinct values from 0 to 100", () => {
    expect(percentileRanks([10, 30, 20], true)).toEqual([0, 100, 50]);
  });
  it("flips when lower is better and leaves nulls alone", () => {
    expect(percentileRanks([10, null, 30, 20], false)).toEqual([100, null, 0, 50]);
  });
  it("gives ties the same mid rank", () => {
    const r = percentileRanks([1, 2, 2, 3], true);
    expect(r[1]).toBe(r[2]);
    expect(r[1]).toBeCloseTo(50);
  });
});

describe("weightedScore", () => {
  it("is the weighted mean of the available percentiles", () => {
    expect(weightedScore({ safety: 100, commute: 0 }, weights({ safety: 3, commute: 1 }))).toBe(75);
  });
  it("drops metrics without data from the weighting", () => {
    expect(weightedScore({ safety: 80 }, weights({ safety: 1, commute: 5 }))).toBe(80);
  });
  it("is null when every weight is zero", () => {
    expect(weightedScore({ safety: 80 }, weights({}))).toBeNull();
  });
});

describe("commute modes", () => {
  const s = station(1, { commute_a_minutes: 20, commute_b_minutes: 40 });
  it("averages or takes the worse of the two", () => {
    expect(commuteMinutes(s, "avg")).toBe(30);
    expect(commuteMinutes(s, "max")).toBe(40);
  });
  it("falls back to the one that exists", () => {
    expect(commuteMinutes(station(2, { commute_a_minutes: 25 }), "max")).toBe(25);
  });
});

describe("scoreStations", () => {
  const stations = [
    station(0, { crime_weighted_per_km2: 1000, commute_a_minutes: 20, commute_b_minutes: 50, price_flat_median: 400_000 }),
    station(1, { crime_weighted_per_km2: 3000, commute_a_minutes: 25, commute_b_minutes: 25, price_flat_median: 900_000 }),
    station(2, { crime_weighted_per_km2: 2000, commute_a_minutes: 30, commute_b_minutes: 30, price_flat_median: 500_000 }),
  ];

  it("ranks by the weighted score", () => {
    const r = scoreStations(stations, baseState({ safety: 1 }));
    expect(r.map((x) => x.rank)).toEqual([1, 3, 2]);
  });

  it("the commute mode changes the ranking", () => {
    const commutes = [
      station(0, { commute_a_minutes: 10, commute_b_minutes: 40 }), // avg 25, worst 40
      station(1, { commute_a_minutes: 28, commute_b_minutes: 28 }), // avg 28, worst 28
      station(2, { commute_a_minutes: 30, commute_b_minutes: 32 }), // avg 31, worst 32
    ];
    const avg = scoreStations(commutes, baseState({ commute: 1 }));
    const worst = scoreStations(commutes, { ...baseState({ commute: 1 }), commuteMode: "max" });
    expect(avg.map((x) => x.rank)).toEqual([1, 2, 3]);
    expect(worst.map((x) => x.rank)).toEqual([3, 1, 2]);
  });

  it("filters exclude stations from the ranking but keep their score", () => {
    const r = scoreStations(stations, { ...baseState({ safety: 1 }), maxPrice: 600_000 });
    expect(r[1].pass).toBe(false);
    expect(r[1].rank).toBeNull();
    expect(r[1].score).not.toBeNull();
    expect(r.filter((x) => x.pass).map((x) => x.rank)).toEqual([1, 2]);
  });
});

describe("rankPosition", () => {
  const sorted = [10, 20, 20, 40, 90];
  it("spans 0 to 1 by rank, not by value", () => {
    expect(rankPosition(sorted, 10)).toBe(0);
    expect(rankPosition(sorted, 90)).toBe(1);
    expect(rankPosition(sorted, 40)).toBe(0.75);
  });
  it("gives ties the middle of their ranks", () => {
    expect(rankPosition(sorted, 20)).toBe(0.375);
  });
  it("places unseen values between their neighbours and clamps", () => {
    expect(rankPosition(sorted, 30)).toBe(0.75);
    expect(rankPosition(sorted, 5)).toBe(0);
    expect(rankPosition(sorted, 99)).toBe(1);
  });
});

describe("transport modes", () => {
  const stations = [
    station(1, { modes: ["tube"], crime_weighted_per_km2: 1 }),
    station(2, { modes: ["overground"], crime_weighted_per_km2: 2 }),
    station(3, { modes: ["overground", "tube"], crime_weighted_per_km2: 3 }),
  ];
  it("hides stations whose every mode is off, keeps interchanges", () => {
    const state = { ...baseState({ safety: 1 }), modes: ["tube" as const] };
    const r = scoreStations(stations, state);
    expect(r.map((x) => x.shown)).toEqual([true, false, true]);
    expect(r.map((x) => x.rank)).toEqual([1, null, 2]);
  });
  it("keeps scores stable when modes change, only the ranking shrinks", () => {
    const all = scoreStations(stations, baseState({ safety: 1 }));
    const tube = scoreStations(stations, { ...baseState({ safety: 1 }), modes: ["tube"] });
    expect(tube.map((x) => x.score)).toEqual(all.map((x) => x.score));
  });
});
