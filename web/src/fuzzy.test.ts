import { describe, expect, it } from "vitest";
import { normalize, prepare, score } from "./fuzzy";

const s = (q: string, t: string) => score(prepare(q), prepare(t));

describe("normalize", () => {
  it("drops punctuation and accents and unifies St/Saint", () => {
    expect(normalize("St. Paul's")).toBe("st pauls");
    expect(normalize("Saint Pauls")).toBe("st pauls");
    expect(normalize("Hammersmith & City")).toBe("hammersmith & city");
    expect(normalize("Hammersmith and City")).toBe("hammersmith & city");
    expect(normalize("Café Rouge")).toBe("cafe rouge");
  });
});

describe("score", () => {
  it("ranks exact over prefix over word prefix over substring", () => {
    const exact = s("highams park", "Highams Park");
    const prefix = s("highams", "Highams Park");
    const words = s("park high", "Highams Park");
    const sub = s("ams par", "Highams Park");
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(words);
    expect(words).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(0);
  });

  it("forgives typos and half-typed words", () => {
    expect(s("higams prk", "Highams Park")).toBeGreaterThan(0);
    expect(s("walthamstwo", "Walthamstow Central")).toBeGreaterThan(0);
    expect(s("stoke newingt", "Stoke Newington")).toBeGreaterThan(0);
    expect(s("saint pauls", "St. Paul's")).toBe(100);
  });

  it("matches postcodes with or without the space", () => {
    expect(s("e17 4", "E17 4")).toBe(100);
    expect(s("e174", "E17 4")).toBe(100);
    expect(s("e17", "E17 4")).toBeGreaterThan(80);
  });

  it("rejects unrelated names", () => {
    expect(s("brixton", "Highams Park")).toBe(0);
    expect(s("zzz", "Bank")).toBe(0);
    expect(s("ab", "Abbey Road")).toBeGreaterThan(0);
  });
});
