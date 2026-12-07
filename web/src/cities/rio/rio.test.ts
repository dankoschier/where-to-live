import { describe, expect, it } from "vitest";
import { scoreAreas } from "../../core/scoring";
import { defaultState } from "../../core/state";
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
  bairro(1, { buy_m2: 20000, rent_m2: 100, centre_transit_minutes: 25, centre_car_minutes: 30 }),
  bairro(2, { buy_m2: 6000, rent_m2: null, centre_transit_minutes: 70, centre_car_minutes: 20 }),
  bairro(3, { buy_m2: 9000, rent_m2: 30, centre_transit_minutes: 45, centre_car_minutes: 40, zona: "Zona Norte" }),
];

describe("Rio config", () => {
  it("has unique metric keys and hash keys", () => {
    expect(new Set(rio.metrics.map((m) => m.key)).size).toBe(rio.metrics.length);
    const hashKeys = [...rio.options, ...rio.limits, ...rio.toggles].map((x) => x.hashKey);
    expect(new Set(hashKeys).size).toBe(hashKeys.length);
  });

  it("ranks affordability by sale or rent price as chosen", () => {
    const buy = scoreAreas(areas, only("affordability"), rio);
    expect(buy.find((s) => s.rank === 1)!.id).toBe(2);
    const rent = scoreAreas(areas, with_(only("affordability"), { tenure: "rent" }), rio);
    // bairro 2 has no rent figure, so it has no score and drops out of the ranking
    expect(rent.find((s) => s.id === 2)!.score).toBeNull();
    expect(rent.find((s) => s.rank === 1)!.id).toBe(3);
  });

  it("switches travel times between public transport and car", () => {
    const transit = scoreAreas(areas, only("centre"), rio);
    expect(transit.find((s) => s.rank === 1)!.id).toBe(1);
    const car = scoreAreas(areas, with_(only("centre"), { travel: "car" }), rio);
    expect(car.find((s) => s.rank === 1)!.id).toBe(2);
  });

  it("keeps bairros without a rent figure when limiting rent", () => {
    const st = with_(only("safety"), {}, { maxRent: 50 });
    const scored = scoreAreas(areas, st, rio);
    expect(scored.find((s) => s.id === 1)!.pass).toBe(false);
    expect(scored.find((s) => s.id === 2)!.pass).toBe(true);
    expect(scored.find((s) => s.id === 3)!.pass).toBe(true);
  });

  it("hides bairros of a zone that is switched off", () => {
    const st: State = { ...only("affordability"), toggles: { zona: ["Zona Sul"] } };
    const scored = scoreAreas(areas, st, rio);
    expect(scored.find((s) => s.id === 3)!.shown).toBe(false);
  });
});
