import type { MetricDef } from "../../core/city";
import { count, fmtInt, num } from "../../core/format";
import type { Area, State } from "../../core/types";

export type Tenure = "buy" | "rent";
export type Travel = "transit" | "car";

export const fmtReais = (v: number | null) => (v == null ? "n/a" : `R$${fmtInt(v)}`);
export const fmtM2 = (v: number | null, tenure: Tenure) =>
  v == null ? "n/a" : tenure === "rent" ? `R$${v.toFixed(0)}/m² a month` : `R$${fmtInt(v)}/m²`;

export const tenureOf = (st: State) => (st.options.tenure as Tenure) ?? "buy";
export const travelOf = (st: State) => (st.options.travel as Travel) ?? "transit";
export const priceOf = (a: Area, tenure: Tenure) => num(a[tenure === "rent" ? "rent_m2" : "buy_m2"]);
export const minutesTo = (a: Area, dest: "centre" | "beach" | "intl", mode: Travel) => num(a[`${dest}_${mode}_minutes`]);

const pct = (v: unknown) => `${Math.round((num(v) ?? 0) * 100)}%`;
const by = (mode: Travel) => (mode === "car" ? "by car" : "by public transport");

function trip(a: Area, dest: "centre" | "beach" | "intl", st: State, what: (to: string) => string): string {
  const mode = travelOf(st);
  const m = minutesTo(a, dest, mode);
  if (m == null) return "No trip found within 2½ hours";
  const to = a[`${dest}_${mode}_to`];
  return `${Math.round(m)} min ${by(mode)}${typeof to === "string" ? ` ${what(to)}` : ""}`;
}

const TRAVEL_NOTE =
  "Measured from where people live in the bairro (census tracts weighted by residents), not from its middle. Public transport uses the city's bus and BRT timetables plus an approximate Metrô, SuperVia and VLT timetable (those operators publish none), leaving 13:00 on a weekday; a short walk counts when it's quicker. Car times assume free-flowing traffic, so rush hour takes longer.";

/** Factors, in a fixed order: the URL stores weights by position, so only ever append. */
export const METRICS: MetricDef[] = [
  {
    key: "safety",
    label: "Safety",
    about:
      "Crimes recorded by the state police (ISP) in the last 12 months per 1,000 residents, weighted: violent deaths, rape and robbery from homes count three times, street and vehicle robbery twice, thefts once. ISP only publishes per police precinct (42 in the city), so bairros in the same precinct share its rate. Under-reporting is high where armed groups control the area, and busy commercial bairros (Centro, Lapa) look worse because few people live there.",
    better: "lower",
    defaultWeight: 3,
    value: (a) => num(a.crime_weighted_per_1k),
    describe: (a) => {
      const n = num(a.crime_precincts) ?? 1;
      return `${fmtInt(num(a.crime_total_per_1k) ?? 0)} recorded crimes per 1,000 residents a year, ${(num(a.crime_robbery_per_1k) ?? 0).toFixed(1)} robberies${n > 1 ? ` (blend of ${n} precincts)` : ""}`;
    },
  },
  {
    key: "affordability",
    label: "Affordability",
    about:
      "Buying: price per m² from the city's ITBI (property transfer tax) records of residential sales over the last 24 months, total value over total floor area. Renting: average asking rent per m² from the QuintoAndar/Imovelweb rent index, which only covers about 30 bairros; the rest show no rent. Cheaper scores better. Switch under “Homes to”.",
    better: "lower",
    defaultWeight: 3,
    value: (a, st) => priceOf(a, tenureOf(st)),
    describe: (a, st) => {
      const t = tenureOf(st);
      if (t === "rent") {
        const r = num(a.rent_m2);
        return r == null ? "No rent figure for this bairro" : `${fmtM2(r, "rent")} asking rent`;
      }
      const n = num(a.buy_n) ?? 0;
      return `${fmtM2(num(a.buy_m2), "buy")}, from ${count(n, "sale")} in 24 months${n < 30 ? " (few sales)" : ""}`;
    },
  },
  {
    key: "public_schools",
    label: "Public schools",
    about:
      "IDEB 2023, Brazil's school quality index (test scores and pass rates), of the public schools in the bairro, weighted by pupils: early years (1st–5th, mostly municipal schools) and later years (6th–9th). The two are on different scales, so each is compared with the city average and the two are averaged. With fewer than 2 rated schools, schools in neighbouring bairros are included.",
    better: "higher",
    defaultWeight: 1,
    value: (a) => num(a.ideb_z),
    describe: (a) => {
      const ai = num(a.ideb_ai);
      const af = num(a.ideb_af);
      if (ai == null && af == null) return "No rated public schools nearby";
      const parts = [ai != null ? `${ai.toFixed(1)} for years 1–5` : null, af != null ? `${af.toFixed(1)} for years 6–9` : null].filter(Boolean);
      const near = a.ideb_ai_fallback || a.ideb_af_fallback ? " (including neighbouring bairros)" : "";
      return `IDEB ${parts.join(", ")}; city averages 6.0 and 5.2${near}`;
    },
  },
  {
    key: "private_schools",
    label: "Private schools",
    about:
      "Private schools teaching primary or secondary years (not nursery-only) in the bairro and the bairros next to it, from the 2024 school census, per km² of where people live in them: roughly how much choice is within reach, without big bairros scoring high just for being big. There is no open quality measure for private schools.",
    better: "higher",
    defaultWeight: 2,
    value: (a) => num(a.private_schools_per_km2),
    describe: (a) =>
      `${count(a.private_schools, "private school")} in the bairro, ${fmtInt(num(a.private_schools_near) ?? 0)} including its neighbours (${(num(a.private_schools_per_km2) ?? 0).toFixed(1)} per km² lived in)`,
  },
  {
    key: "international_schools",
    label: "International schools",
    phrase: "getting to an international school",
    about: `Time to the nearest of ${"ten"} international schools (British, American, French, German, Chinese and international curricula), at their OpenStreetMap locations. ${TRAVEL_NOTE}`,
    better: "lower",
    defaultWeight: 2,
    value: (a, st) => minutesTo(a, "intl", travelOf(st)),
    describe: (a, st) => trip(a, "intl", st, (to) => `to ${to}`),
  },
  {
    key: "green",
    label: "Green space",
    about:
      "Share of the land within a 500 m walk of where people live in the bairro that is public parks, squares, woods or forest (OpenStreetMap). The biggest park within reach is shown for reference.",
    better: "higher",
    defaultWeight: 2,
    value: (a) => num(a.green_share),
    describe: (a) => {
      const park = a.biggest_park ? `, biggest is ${a.biggest_park} (${fmtInt(num(a.biggest_park_ha) ?? 0)} ha)` : "";
      return `${pct(a.green_share)} public green space nearby${park}`;
    },
  },
  {
    key: "amenities",
    label: "Amenities",
    about:
      "Supermarkets, cafés, restaurants, bars and botecos, gyms, pharmacies and clinics (OpenStreetMap) per km² of where people live, so big and small bairros compare fairly. Supermarkets count double; the density is taken on a log scale. OpenStreetMap is less complete in the Zona Norte, the Zona Oeste and favelas.",
    better: "higher",
    defaultWeight: 2,
    value: (a) => num(a.amenity_index),
    describe: (a) =>
      `${fmtInt(num(a.amenities_per_km2) ?? 0)} per km²: ${[count(a.n_restaurant, "restaurant"), count((num(a.n_bar) ?? 0) + (num(a.n_pub) ?? 0), "bar"), count(a.n_supermarket, "supermarket"), count(a.n_pharmacy, "pharmacy", "pharmacies")].join(", ")}`,
  },
  {
    key: "beach",
    label: "Beach",
    phrase: "getting to the beach",
    about: `Time to the nearest ocean beach people swim at, from Leme to Grumari (Guanabara Bay beaches such as Flamengo and Botafogo don't count). ${TRAVEL_NOTE}`,
    better: "lower",
    defaultWeight: 2,
    value: (a, st) => minutesTo(a, "beach", travelOf(st)),
    describe: (a, st) => trip(a, "beach", st, (to) => `to ${to}`),
  },
  {
    key: "centre",
    label: "Centro",
    phrase: "getting to Centro",
    about: `Time to Centro (Carioca). ${TRAVEL_NOTE}`,
    better: "lower",
    defaultWeight: 2,
    value: (a, st) => minutesTo(a, "centre", travelOf(st)),
    describe: (a, st) => trip(a, "centre", st, () => "to Carioca"),
  },
  {
    key: "hazards",
    label: "Flood & landslide",
    phrase: "flood and landslide risk",
    about:
      "How much of where people live lies in mapped flood-prone (CPRM, 2017) or landslide-prone (GeoRio) areas. High susceptibility counts fully, medium half; the flood and landslide shares are added. Residents are assumed spread evenly within each census tract.",
    better: "lower",
    defaultWeight: 2,
    value: (a) => num(a.hazard_index),
    describe: (a) => `${pct(a.flood_high)} of residents in high flood-risk areas, ${pct(a.landslide_high)} on high landslide-risk slopes`,
  },
  {
    key: "heat",
    label: "Cooler streets",
    phrase: "heat",
    about:
      "Summer land surface temperature where people live, from Landsat 8/9 satellite images of clear days (median of the scenes). Ground temperature runs far above air temperature, but its pattern shows which areas bake: dense, treeless streets far from the sea are hottest. Cooler scores better.",
    better: "lower",
    defaultWeight: 1,
    value: (a) => num(a.heat_c),
    describe: (a) => `${(num(a.heat_c) ?? 0).toFixed(1)} °C ground temperature on a clear summer afternoon`,
  },
];
