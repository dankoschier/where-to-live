import { describe, expect, it } from "vitest";
import { scoreAreas } from "../../core/scoring";
import { defaultState, readHash, writeHash } from "../../core/state";
import type { Area, State } from "../../core/types";
import { rio } from "./config";

const bairro = (id: number, props: Record<string, unknown>): Area => ({ id, name: `B${id}`, lon: 0, lat: 0, zona: "Zona Sul", ...props }) as Area;
const only = (key: string, st: State = defaultState(rio)): State => ({
  ...st,
  weights: Object.fromEntries(rio.metrics.map((m) => [m.key, m.key === key ? 3 : 0])),
});
const with_ = (st: State, options: Record<string, string>, limits: Record<string, number | null> = {}): State => ({
  ...st,
  options: { ...st.options, ...options },
  limits: { ...st.limits, ...limits },
});

const areas = [
  // *_score: the pipeline's combined factors (cities.rio.metrics.groups), 100 = best
  bairro(1, { buy_m2: 20000, rent_m2: 100, convenience_transit_score: 90, convenience_car_score: 50, schools_intl_transit_score: 10, schools_intl_car_score: 10, schools_public_score: 80 }),
  bairro(2, { buy_m2: 6000, rent_m2: null, convenience_transit_score: 20, convenience_car_score: 95, schools_intl_transit_score: 90, schools_intl_car_score: 60, schools_public_score: 20 }),
  bairro(3, { buy_m2: 9000, rent_m2: 30, convenience_transit_score: 50, convenience_car_score: 10, schools_intl_transit_score: 50, schools_intl_car_score: 95, schools_public_score: 50, zona: "Zona Norte" }),
];

describe("Rio config", () => {
  it("has unique metric keys and hash keys", () => {
    expect(new Set(rio.metrics.map((m) => m.key)).size).toBe(rio.metrics.length);
    const hashKeys = [...rio.options, ...rio.limits, ...rio.toggles].map((x) => x.hashKey);
    expect(new Set(hashKeys).size).toBe(hashKeys.length);
  });

  it("keeps the factor order that share links rely on", () => {
    expect(rio.metrics.map((m) => m.key)).toEqual(["safety", "affordability", "schools", "outdoors", "convenience", "climate"]);
  });

  it("says why a mostly-favela bairro has no Safety rating", () => {
    const safety = rio.metrics.find((m) => m.key === "safety")!;
    const a = bairro(9, { crime_unrated: true, safety_score: 12, shootings_per_year: 4.75, shootings_police_per_year: 2.24, shootings_in_bairro: 13 });
    expect(safety.value(a, defaultState(rio))).toBe(12);
    const [police, shots, favela] = safety.describe({ ...a, favela_share: 0.79 }, defaultState(rio), {} as never).split("\n");
    expect(police).toMatch(/^Police records not used/);
    expect(favela).toBe("79% of residents live in favelas (not part of the score)");
    expect(shots).toMatch(/^5 shootings a year within 500 m.*47% during police operations; 13 shootings in the bairro/);
  });

  it("ranks affordability by sale or rent price as chosen", () => {
    const buy = scoreAreas(areas, only("affordability"), rio);
    expect(buy.find((s) => s.rank === 1)!.id).toBe(2);
    const rent = scoreAreas(areas, with_(only("affordability"), { tenure: "rent" }), rio);
    // bairro 2 has no rent figure, so it has no score and drops out of the ranking
    expect(rent.find((s) => s.id === 2)!.score).toBeNull();
    expect(rent.find((s) => s.rank === 1)!.id).toBe(3);
  });

  it("labels rents estimated from sale prices", () => {
    const aff = rio.metrics.find((m) => m.key === "affordability")!;
    const rent = with_(defaultState(rio), { tenure: "rent" });
    expect(aff.describe(bairro(9, { rent_m2: 89, rent_estimated: true }), rent, {} as never)).toBe("About R$89/m² a month, estimated from sale prices");
    expect(aff.describe(bairro(9, { rent_m2: 80, rent_estimated: false }), rent, {} as never)).toBe("R$80/m² a month asking rent");
  });

  it("switches travel-based factors between public transport and car", () => {
    const transit = scoreAreas(areas, only("convenience"), rio);
    expect(transit.find((s) => s.rank === 1)!.id).toBe(1);
    const car = scoreAreas(areas, with_(only("convenience"), { travel: "car" }), rio);
    expect(car.find((s) => s.rank === 1)!.id).toBe(2);
  });

  it("ranks schools by the kind chosen, and international ones by the travel mode", () => {
    const rank1 = (options: Record<string, string>) => scoreAreas(areas, with_(only("schools"), options), rio).find((s) => s.rank === 1)!.id;
    expect(rank1({})).toBe(2);
    expect(rank1({ travel: "car" })).toBe(3);
    expect(rank1({ school: "public" })).toBe(1);
    // no private school figures in the fixture: no bairro has a score
    expect(scoreAreas(areas, with_(only("schools"), { school: "private" }), rio).every((s) => s.score == null)).toBe(true);
  });

  it("keeps bairros without a rent figure when limiting rent", () => {
    const st = with_(only("safety"), { tenure: "rent" }, { maxRent: 50 });
    const scored = scoreAreas(areas, st, rio);
    expect(scored.find((s) => s.id === 1)!.pass).toBe(false);
    expect(scored.find((s) => s.id === 2)!.pass).toBe(true);
    expect(scored.find((s) => s.id === 3)!.pass).toBe(true);
  });

  it("applies only the price limit of the chosen tenure, keeping the other for later", () => {
    // bairro 1: R$20,000/m² to buy, R$100/m² to rent
    const st = with_(only("affordability"), {}, { maxBuy: 10000, maxRent: 120 });
    expect(scoreAreas(areas, st, rio).find((s) => s.id === 1)!.pass).toBe(false);
    expect(scoreAreas(areas, with_(st, { tenure: "rent" }), rio).find((s) => s.id === 1)!.pass).toBe(true);
    const shown = (s: State) => rio.limits.filter((l) => !l.when || l.when(s)).map((l) => l.key);
    expect(shown(st)).toEqual(["maxBuy", "maxShootings", "maxFavela", "maxCentre"]);
    expect(shown(with_(st, { tenure: "rent" }))).toEqual(["maxRent", "maxShootings", "maxFavela", "maxCentre"]);
  });

  it("rules out bairros by shootings nearby and by favela residents, down to none", () => {
    const b = [
      bairro(1, { buy_m2: 1, shootings_per_year: 0.3, favela_share: 0 }),
      bairro(2, { buy_m2: 1, shootings_per_year: 4.75, favela_share: 0.05 }),
      bairro(3, { buy_m2: 1, shootings_per_year: 1.2, favela_share: 0.012 }),
    ];
    const pass = (limits: Record<string, number>) => scoreAreas(b, with_(only("affordability"), {}, limits), rio).map((s) => s.pass);
    expect(pass({ maxShootings: 2 })).toEqual([true, false, true]);
    // 0.05 is exactly 5%, not 5.000000000000001%
    expect(pass({ maxFavela: 5 })).toEqual([true, true, true]);
    expect(pass({ maxFavela: 0 })).toEqual([true, false, false]);
  });

  it("restores a favela limit of none from a link", () => {
    let written = "";
    Object.assign(globalThis, {
      location: { hash: "#w=6,6,4,4,4,4&p=rent&t=transit&sc=intl&mr=60&ms=2&mf=0" },
      history: { replaceState: (_s: unknown, _t: string, url: string) => (written = url) },
    });
    const st = readHash(rio);
    expect(st.limits).toEqual({ maxBuy: null, maxRent: 60, maxShootings: 2, maxFavela: 0, maxCentre: null });
    writeHash(rio, st);
    expect(written).toBe("#w=6,6,4,4,4,4&p=rent&t=transit&sc=intl&mr=60&ms=2&mf=0");
  });

  it("hides bairros of a zone that is switched off", () => {
    const st: State = { ...only("affordability"), toggles: { zona: ["Zona Sul"] } };
    const scored = scoreAreas(areas, st, rio);
    expect(scored.find((s) => s.id === 3)!.shown).toBe(false);
  });
});
