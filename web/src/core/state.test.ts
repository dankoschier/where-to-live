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
  it("reads and writes London links exactly", () => {
    const link = "#f=3,2,3,2,2,4,3&c=max&p=house&mp=500000&mc=45&l=1&s=12&pal=sunset&m=tube,dlr";
    setHash(link);
    const state = readHash(london);
    expect(state.weights).toEqual({ safety: 3, schools: 2, affordability: 3, outdoors: 2, convenience: 2, commute: 4, character: 3 });
    expect(state.options).toEqual({ commuteMode: "max", priceType: "house" });
    expect(state.limits).toEqual({ maxPrice: 500000, maxCommute: 45 });
    expect(state.toggles).toEqual({ modes: ["tube", "dlr"] });
    expect(state.selected).toBe(12);
    writeHash(london, state);
    expect(written).toBe(link);
  });

  it("converts links from before London's factors were grouped", () => {
    // safety, primary, secondary, affordability, green, air, amenities, commute, centre, character
    setHash("#w=1,0,4,2,1,5,3,5,0,2&c=max&p=house&s=12");
    const state = readHash(london);
    expect(state.weights).toEqual({ safety: 1, schools: 4, affordability: 2, outdoors: 5, convenience: 3, commute: 5, character: 2 });
    expect(state.options).toEqual({ commuteMode: "max", priceType: "house" });
    expect(state.selected).toBe(12);
    writeHash(london, state);
    expect(written).toBe("#f=1,4,2,5,3,5,2&c=max&p=house&s=12");
  });

  it("fills factors missing from old links with their old defaults", () => {
    // made when there were eight factors: centre and character take their defaults (2 and 3)
    setHash("#w=0,0,0,0,0,0,0,5&c=avg&p=flat");
    const state = readHash(london);
    expect(state.weights).toEqual({ safety: 0, schools: 0, affordability: 0, outdoors: 0, convenience: 2, commute: 5, character: 3 });
  });
});
