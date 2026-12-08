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
    const link = "#f=6,4,6,4,4,8,10&c=max&p=house&mp=500000&mc=45&l=1&s=12&pal=sunset&m=tube,dlr";
    setHash(link);
    const state = readHash(london);
    expect(state.weights).toEqual({ safety: 6, schools: 4, affordability: 6, outdoors: 4, convenience: 4, commute: 8, character: 10 });
    expect(state.options).toEqual({ commuteMode: "max", priceType: "house" });
    expect(state.limits).toEqual({ maxPrice: 500000, maxCommute: 45 });
    expect(state.toggles).toEqual({ modes: ["tube", "dlr"] });
    expect(state.selected).toBe(12);
    writeHash(london, state);
    expect(written).toBe(link);
  });

  it("converts links from before London's factors were grouped and weighed 0-10", () => {
    // safety, primary, secondary, affordability, green, air, amenities, commute, centre, character
    setHash("#w=1,0,4,2,1,5,3,5,0,2&c=max&p=house&s=12");
    const state = readHash(london);
    expect(state.weights).toEqual({ safety: 2, schools: 8, affordability: 4, outdoors: 10, convenience: 6, commute: 10, character: 4 });
    expect(state.options).toEqual({ commuteMode: "max", priceType: "house" });
    expect(state.selected).toBe(12);
    writeHash(london, state);
    expect(written).toBe("#f=2,8,4,10,6,10,4&c=max&p=house&s=12");
  });

  it("fills factors missing from old links with their old defaults", () => {
    // made when there were eight factors: centre and character take their old defaults (2 and 3), doubled
    setHash("#w=0,0,0,0,0,0,0,5&c=avg&p=flat");
    const state = readHash(london);
    expect(state.weights).toEqual({ safety: 0, schools: 0, affordability: 0, outdoors: 0, convenience: 4, commute: 10, character: 6 });
  });
});
