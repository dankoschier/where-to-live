import { afterEach, describe, expect, it } from "vitest";
import { london } from "../cities/london/config";
import { readHash, writeHash } from "./state";

// minimal browser globals for the URL hash
let written = "";
const setHash = (hash: string) => {
  Object.assign(globalThis, {
    location: { hash },
    history: { replaceState: (_s: unknown, _t: string, url: string) => (written = url) },
  });
};
afterEach(() => (written = ""));

describe("URL state", () => {
  it("reads and writes London links exactly as before the framework split", () => {
    const link = "#w=3,2,2,3,2,1,2,4,2,3&c=max&p=house&mp=500000&mc=45&l=1&s=12&pal=sunset&m=tube,dlr";
    setHash(link);
    const state = readHash(london);
    expect(state.options).toEqual({ commuteMode: "max", priceType: "house" });
    expect(state.limits).toEqual({ maxPrice: 500000, maxCommute: 45 });
    expect(state.toggles).toEqual({ modes: ["tube", "dlr"] });
    expect(state.selected).toBe(12);
    writeHash(london, state);
    expect(written).toBe(link);
  });

  it("keeps defaults for factors added after a link was made", () => {
    setHash("#w=0,0,0,0,0,0,0,5&c=avg&p=flat");
    const state = readHash(london);
    expect(state.weights.commute).toBe(5);
    expect(state.weights.character).toBe(london.metrics.find((m) => m.key === "character")!.defaultWeight);
  });
});
