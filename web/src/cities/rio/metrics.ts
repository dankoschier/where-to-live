import type { MetricDef } from "../../core/city";
import { count, fmtInt, num } from "../../core/format";
import type { Area, State } from "../../core/types";

export type Tenure = "buy" | "rent";
export type Travel = "transit" | "car";
export type School = "intl" | "private" | "public";

/** pupil-weighted mean IDEB 2023 of the city's public schools, years 1–5 and 6–9 (cities.rio.metrics.schools) */
export const IDEB_CITY = { ai: 6.0, af: 5.2 };

export const fmtReais = (v: number | null) => (v == null ? "n/a" : `R$${fmtInt(v)}`);
export const fmtM2 = (v: number | null, tenure: Tenure) =>
  v == null ? "n/a" : tenure === "rent" ? `R$${v.toFixed(0)}/m² a month` : `R$${fmtInt(v)}/m²`;

export const tenureOf = (st: State) => (st.options.tenure as Tenure) ?? "buy";
export const travelOf = (st: State) => (st.options.travel as Travel) ?? "transit";
export const schoolOf = (st: State) => (st.options.school as School) ?? "intl";
export const priceOf = (a: Area, tenure: Tenure) => num(a[tenure === "rent" ? "rent_m2" : "buy_m2"]);
export const minutesTo = (a: Area, dest: "centre" | "beach" | "intl", mode: Travel) => num(a[`${dest}_${mode}_minutes`]);
/** share of residents living in favela tracts (IBGE 2022), in % to one decimal so limits compare exactly */
export const favelaPct = (a: Area) => {
  const s = num(a.favela_share);
  return s == null ? null : Math.round(s * 1000) / 10;
};

const pct = (v: unknown) => `${Math.round((num(v) ?? 0) * 100)}%`;
const by = (mode: Travel) => (mode === "car" ? "by car" : "by public transport");
/** the measures behind a combined factor, as one line each */
const lines = (...parts: string[]) => parts.filter(Boolean).join("\n");

function trip(a: Area, dest: "centre" | "beach" | "intl", st: State, what: (to: string) => string): string {
  const mode = travelOf(st);
  const m = minutesTo(a, dest, mode);
  if (m == null) return "No trip found within 2½ hours";
  const to = a[`${dest}_${mode}_to`];
  return `${Math.round(m)} min ${by(mode)}${typeof to === "string" ? ` ${what(to)}` : ""}`;
}

const TRAVEL_NOTE =
  "Times are measured from where people live in the bairro (census tracts weighted by residents), not from its middle. Public transport uses the city's bus and BRT timetables plus an approximate Metrô, SuperVia and VLT timetable (those operators publish none), leaving 13:00 on a weekday; a short walk counts when it's quicker. Car times assume free-flowing traffic, so rush hour takes longer. Switch under “Get around by”.";
const COMBINED = "Each measure is ranked among all bairros and the two ranks are averaged.";

function crime(a: Area): string {
  if (a.crime_unrated) return "Police records not used: most residents live in favelas, where they miss most crime";
  const n = num(a.crime_precincts) ?? 1;
  return `${fmtInt(num(a.crime_total_per_1k) ?? 0)} crimes recorded per 1,000 residents a year, ${(num(a.crime_robbery_per_1k) ?? 0).toFixed(1)} robberies${n > 1 ? ` (blend of ${n} precincts)` : ""}`;
}

function shootings(a: Area): string {
  const v = num(a.shootings_per_year) ?? 0;
  const police = num(a.shootings_police_per_year) ?? 0;
  const share = v > 0 ? `, ${Math.round((police / v) * 100)}% during police operations` : "";
  return `${v < 1 ? v.toFixed(1) : Math.round(v)} shootings a year within 500 m of the average home${share}; ${count(num(a.shootings_in_bairro) ?? 0, "shooting")} in the bairro in 2 years`;
}

function favelas(a: Area): string {
  const p = favelaPct(a);
  if (p == null) return "";
  return p === 0 ? "No residents in favelas" : `${p < 1 ? "Under 1" : Math.round(p)}% of residents live in favelas (not part of the score)`;
}

function school(a: Area, st: State): string {
  const t = schoolOf(st);
  if (t === "intl") return trip(a, "intl", st, (to) => `to ${to}`);
  if (t === "private")
    return `${count(a.private_schools, "private school")} in the bairro, ${fmtInt(num(a.private_schools_near) ?? 0)} including its neighbours (${(num(a.private_schools_per_km2) ?? 0).toFixed(1)} per km² lived in)`;
  const ai = num(a.ideb_ai);
  const af = num(a.ideb_af);
  if (ai == null && af == null) return "No rated public schools nearby";
  const parts = [ai != null ? `${ai.toFixed(1)} for years 1–5` : null, af != null ? `${af.toFixed(1)} for years 6–9` : null].filter(Boolean);
  const near = a.ideb_ai_fallback || a.ideb_af_fallback ? " (including neighbouring bairros)" : "";
  return `Public schools: IDEB ${parts.join(", ")}; city averages ${IDEB_CITY.ai.toFixed(1)} and ${IDEB_CITY.af.toFixed(1)}${near}`;
}

/** Factors, in a fixed order: the URL stores weights by position, so once published only ever append. */
export const METRICS: MetricDef[] = [
  {
    key: "safety",
    label: "Safety",
    about: `Two measures. Crimes recorded by the state police (ISP) in the last 12 months per 1,000 residents, weighted: violent deaths, rape and robbery from homes count three times, street and vehicle robbery twice, thefts once. ISP only publishes per police precinct (42 in the city), so bairros in a precinct share its rate. And shootings logged by Fogo Cruzado in the last 24 months within 500 m of where people live, from residents, the press and the police: police operations, disputes between armed groups, robberies. Police records miss most crime where armed groups are in control (Rocinha's precinct records 1/75 of the city's robbery rate), so in the 21 bairros where most residents live in favelas only shootings count. Areas run by militias see fewer shootings than their control would suggest. ${COMBINED} Under “Rule out” you can also hide bairros by shootings nearby or by the share of residents living in favelas (census tracts IBGE classes as favelas and urban communities, 2022); favelas inside a bairro are averaged in, so a bairro with few favela residents can still border one.`,
    better: "higher",
    defaultWeight: 6,
    value: (a) => num(a.safety_score),
    describe: (a) => lines(crime(a), shootings(a), favelas(a)),
  },
  {
    key: "affordability",
    label: "Affordability",
    about:
      "Buying: price per m² from the city's ITBI (property transfer tax) records of residential sales over the last 24 months, total value over total floor area. Renting: average asking rent per m² from the QuintoAndar/Imovelweb rent index, which only publishes about 30 bairros. The others are estimated from their sale price, using how rent follows sale price across the published ones; that is typically within 12% but can be 25% or more off: too low where flats are small or let short-term (Centro, Santa Teresa), too high where they are big (Lagoa, Gávea). Bairros with too few sales have no rent. Cheaper scores better. Switch under “Homes to”.",
    better: "lower",
    defaultWeight: 6,
    value: (a, st) => priceOf(a, tenureOf(st)),
    describe: (a, st) => {
      const t = tenureOf(st);
      if (t === "rent") {
        const r = num(a.rent_m2);
        if (r == null) return "No rent figure: too few registered sales to estimate one";
        return a.rent_estimated ? `About ${fmtM2(r, "rent")}, estimated from sale prices` : `${fmtM2(r, "rent")} asking rent`;
      }
      const n = num(a.buy_n) ?? 0;
      if (n < 10) return `Too few registered sales to price (${count(n, "sale")} in 24 months)`;
      return `${fmtM2(num(a.buy_m2), "buy")}, from ${count(n, "sale")} in 24 months${n < 30 ? " (few sales)" : ""}`;
    },
  },
  {
    key: "schools",
    label: "Schools",
    phrase: "schools",
    about: `Pick the kind of school under “Schools”. International: time to the nearest of ten international schools (British, American, French, German, Chinese and international curricula). ${TRAVEL_NOTE} Private: Brazilian private schools teaching primary or secondary years in the bairro and the bairros next to it (2024 school census), per km² of where people live in them; there is no open quality measure for private schools. Public: IDEB 2023, Brazil's school quality index, of the public schools in the bairro, weighted by pupils, early years (1st–5th) and later years (6th–9th) each compared with the city average; with fewer than 2 rated schools, neighbouring bairros are included.`,
    better: "higher",
    defaultWeight: 4,
    value: (a, st) => {
      const t = schoolOf(st);
      return num(a[t === "intl" ? `schools_intl_${travelOf(st)}_score` : `schools_${t}_score`]);
    },
    describe: school,
  },
  {
    key: "outdoors",
    label: "Beach & green",
    phrase: "the beach and green space",
    about: `Two measures. Time to the nearest ocean beach people swim at, from Leme to Grumari (Guanabara Bay beaches such as Flamengo and Botafogo don't count). And the share of land within a 500 m walk of where people live that is public parks, squares, woods or forest (OpenStreetMap). ${COMBINED} ${TRAVEL_NOTE}`,
    better: "higher",
    defaultWeight: 4,
    value: (a, st) => num(a[`outdoors_${travelOf(st)}_score`]),
    describe: (a, st) => {
      const park = a.biggest_park ? `, biggest is ${a.biggest_park} (${fmtInt(num(a.biggest_park_ha) ?? 0)} ha)` : "";
      return lines(trip(a, "beach", st, (to) => `to ${to}`), `${pct(a.green_share)} public green space nearby${park}`);
    },
  },
  {
    key: "convenience",
    label: "Convenience",
    phrase: "convenience",
    about: `Two measures. Supermarkets, cafés, restaurants, bars and botecos, gyms, pharmacies and clinics (OpenStreetMap) per km² of where people live, supermarkets counting double, on a log scale; OpenStreetMap is less complete in the Zona Norte, the Zona Oeste and favelas. And the time to Centro (Carioca). ${COMBINED} ${TRAVEL_NOTE}`,
    better: "higher",
    defaultWeight: 4,
    value: (a, st) => num(a[`convenience_${travelOf(st)}_score`]),
    describe: (a, st) =>
      lines(
        `${fmtInt(num(a.amenities_per_km2) ?? 0)} amenities per km²: ${[count(a.n_restaurant, "restaurant"), count((num(a.n_bar) ?? 0) + (num(a.n_pub) ?? 0), "bar"), count(a.n_supermarket, "supermarket"), count(a.n_pharmacy, "pharmacy", "pharmacies")].join(", ")}`,
        trip(a, "centre", st, () => "to Centro (Carioca)"),
      ),
  },
  {
    key: "climate",
    label: "Heat & hazards",
    phrase: "climate risk",
    about: `Two measures. Summer land surface temperature where people live, from Landsat 8/9 images of clear days (median of the scenes); ground temperature runs far above air temperature, but its pattern shows which areas bake: dense, treeless streets far from the sea. And how much of where people live lies in mapped flood-prone (CPRM, 2017) or landslide-prone (GeoRio) areas, high susceptibility counting fully and medium half. ${COMBINED}`,
    better: "higher",
    defaultWeight: 4,
    value: (a) => num(a.climate_score),
    describe: (a) =>
      lines(
        `${(num(a.heat_c) ?? 0).toFixed(1)} °C ground temperature on a clear summer afternoon`,
        `${pct(a.flood_high)} of residents in high flood-risk areas, ${pct(a.landslide_high)} on high landslide-risk slopes`,
      ),
  },
];
