import type { MetricDef } from "../../core/city";
import { count, fmtInt, listJoin, num } from "../../core/format";
import type { Area, Meta } from "../../core/types";

export type CommuteMode = "avg" | "max";
export type PriceType = "flat" | "house" | "all";

export const fmtPrice = (v: number | null) =>
  v == null ? "n/a" : v >= 1e6 ? `£${(v / 1e6).toFixed(2)}m` : `£${Math.round(v / 1e3)}k`;

export function commuteMinutes(s: Area, mode: CommuteMode): number | null {
  const a = num(s.commute_a_minutes);
  const b = num(s.commute_b_minutes);
  if (a == null && b == null) return null;
  if (a == null || b == null) return a ?? b;
  return mode === "avg" ? (a + b) / 2 : Math.max(a, b);
}

export function priceOf(s: Area, type: PriceType): number | null {
  return num(s[`price_${type}_median`]);
}

const PRICE_LABEL: Record<PriceType, string> = { flat: "flat price", house: "house price", all: "price" };

function firstName(label: string | undefined, fallback: string) {
  return label?.split("·")[0].trim() || fallback;
}

/** the measures behind a combined factor, as one line each */
const lines = (...parts: string[]) => parts.join("\n");
const COMBINED = "Each measure is ranked among all stations and the two ranks are averaged.";

function primary(s: Area): string {
  const v = num(s.primary_ofsted);
  if (v == null) return "No rated primary schools nearby";
  const n = num(s.primary_ofsted_n) ?? 0;
  const where = s.primary_ofsted_fallback ? `the nearest ${n}` : `${count(n, "school")} within the walk`;
  return `Primary: Ofsted ${v.toFixed(1)} out of 5 on average, across ${where}`;
}

function secondary(s: Area): string {
  const v = num(s.secondary_a8);
  if (v == null) return "No secondary results nearby";
  const n = num(s.secondary_a8_n) ?? 0;
  const where = s.secondary_a8_fallback ? `the nearest ${n}` : `${count(n, "school")} within the walk`;
  return `Secondary: Attainment 8 of ${v.toFixed(1)}, across ${where}`;
}

function green(s: Area): string {
  const share = Math.round((num(s.green_share) ?? 0) * 100);
  const park = s.biggest_park ? `, biggest is ${s.biggest_park} (${Math.round(num(s.biggest_park_ha) ?? 0)} ha)` : "";
  return `${share}% public green space${park}`;
}

const air = (s: Area) => `NO₂ ${(num(s.no2) ?? 0).toFixed(1)} µg/m³, PM2.5 ${(num(s.pm25) ?? 0).toFixed(1)} µg/m³`;

const amenities = (s: Area) =>
  listJoin([
    count(s.n_cafe, "café"),
    count(s.n_restaurant, "restaurant"),
    count(s.n_pub, "pub"),
    count(s.n_supermarket, "supermarket"),
    count(s.n_fitness_centre, "gym"),
  ]);

function centre(s: Area, meta: Meta): string {
  const m = num(s.centre_minutes);
  if (m == null) return "No journey into town found";
  const changes = num(s.centre_changes);
  const how = changes == null ? "" : changes === 0 ? ", direct" : `, ${count(changes, "change")}`;
  // "Central London (Charing Cross)" -> "Charing Cross"
  const place = meta.destinations.centre?.match(/\(([^)]+)\)/)?.[1] ?? "the centre";
  return `${m} min to ${place}${how}, weekday off-peak`;
}

/**
 * Factors, in a fixed order: the URL stores weights by position, so once published only ever append.
 * Schools, green & clean air and convenience each combine two measures (pipeline: homemap.metrics.groups);
 * the old ten-factor links are converted by upgradeHash in config.ts.
 */
export const METRICS: MetricDef[] = [
  {
    key: "safety",
    about:
      "Street crimes recorded by the Met and City of London police in the last 12 months, per km² of the walk. Violence, robbery and burglary count three times; shoplifting doesn't count. Busy centres look worse partly because of crowds, not residents' risk.",
    label: "Safety",
    better: "lower",
    defaultWeight: 6,
    value: (s) => num(s.crime_weighted_per_km2),
    describe: (s) =>
      `${fmtInt(num(s.crime_count_per_km2) ?? 0)} crimes per km² a year, ${fmtInt(num(s.crime_violent_per_km2) ?? 0)} violent, ${count(s.crime_burglary_per_km2, "burglary", "burglaries")}`,
  },
  {
    key: "schools",
    about: `Two measures, both for state schools inside the walk and weighted by pupils. Primary: average Ofsted rating, with new report cards and older grades put on one 1–5 scale. Secondary: average GCSE Attainment 8. With fewer than 2 schools inside, the nearest 3 within 2 km are used. ${COMBINED}`,
    label: "Schools",
    better: "higher",
    defaultWeight: 4,
    value: (s) => num(s.schools_score),
    describe: (s) => lines(primary(s), secondary(s)),
  },
  {
    key: "affordability",
    about:
      "Median sale price over the last 24 months (HM Land Registry), for flats, houses or all homes as chosen under \u201cCompare prices of\u201d. Cheaper scores better.",
    label: "Affordability",
    better: "lower",
    defaultWeight: 6,
    value: (s, st) => priceOf(s, (st.options.priceType as PriceType)),
    describe: (s, st) => {
      const n = num(s[`price_${(st.options.priceType as PriceType)}_n`]) ?? 0;
      const low = n < 10 ? " (few sales)" : "";
      return `${fmtPrice(priceOf(s, (st.options.priceType as PriceType)))} median ${PRICE_LABEL[(st.options.priceType as PriceType)]}, from ${count(n, "sale")}${low}`;
    },
  },
  {
    key: "outdoors",
    about: `Two measures. The share of the walk covered by public parks, commons, woods and heath (OpenStreetMap; the biggest park you can reach is shown for reference). And the average yearly NO₂ concentration across the walk, from the London Atmospheric Emissions Inventory model on a 20 m grid (PM2.5 is shown for reference). ${COMBINED}`,
    label: "Green & clean air",
    phrase: "green space and clean air",
    better: "higher",
    defaultWeight: 4,
    value: (s) => num(s.outdoors_score),
    describe: (s) => lines(green(s), air(s)),
  },
  {
    key: "convenience",
    about: `Two measures. Supermarkets, cafés, restaurants, pubs, bars, gyms, pharmacies and GPs inside the walk (OpenStreetMap): supermarkets count double, bars half, and the total is taken on a log scale so the first few places matter most. And the fastest TfL Journey Planner route from the station to Charing Cross on a weekday off-peak (arriving 13:00), by public transport or on foot. ${COMBINED}`,
    label: "Convenience",
    phrase: "shops nearby and getting into town",
    better: "higher",
    defaultWeight: 4,
    value: (s) => num(s.convenience_score),
    describe: (s, _st, meta) => lines(amenities(s), centre(s, meta)),
  },
  {
    key: "commute",
    about:
      "Fastest TfL Journey Planner route from the station to each office, arriving 09:00 on a weekday, by public transport or on foot. The two are combined as the average or the longer one (setting below). The walk to the station isn't included.",
    label: "Commute",
    better: "lower",
    defaultWeight: 8,
    value: (s, st) => commuteMinutes(s, (st.options.commuteMode as CommuteMode)),
    describe: (s, _st, meta) => {
      const part = (k: "a" | "b", fallback: string) => {
        const m = num(s[`commute_${k}_minutes`]);
        const changes = num(s[`commute_${k}_changes`]);
        const how = changes == null ? "" : changes === 0 ? " (direct)" : ` (${count(changes, "change")})`;
        return `${firstName(meta.destinations[k], fallback)} ${m == null ? "n/a" : `${m} min${how}`}`;
      };
      return `${part("a", "A")}, ${part("b", "B")}`;
    },
  },
  {
    key: "character",
    about:
      "How established the area feels, rather than newly built. Half comes from the age of the homes in the walk (the share built before 1945 counts for, the share built since 2000 against; VOA council tax records), a quarter from how much of the walk is in conservation areas, and a quarter from how many cafés, restaurants, pubs and bars are independent rather than chains (OpenStreetMap).",
    label: "London character",
    phrase: "London character",
    better: "higher",
    defaultWeight: 6,
    value: (s) => num(s.character_index),
    describe: (s) => {
      const pct = (v: unknown) => `${Math.round((num(v) ?? 0) * 100)}%`;
      const parts = [
        `${pct(s.homes_pre1945)} of homes built before 1945, ${pct(s.homes_post2000)} since 2000`,
        `${pct(s.conservation_share)} of the walk in conservation areas`,
      ];
      const n = num(s.independent_n) ?? 0;
      if (n >= 5) parts.push(`${pct(s.independent_share)} of ${fmtInt(n)} cafés, restaurants and pubs independent`);
      return `${parts.join(". ")}.`;
    },
  },
];


/**
 * Links from before the grouping stored ten weights from 0 to 5 under "w": safety, primary, secondary,
 * affordability, green, air, amenities, commute, centre, character (shorter lists predate the later factors, which
 * had these defaults). A combined factor takes the larger of its two old weights, and every weight is doubled for
 * the 0-10 scale.
 */
const OLD_DEFAULTS = [3, 2, 2, 3, 2, 1, 2, 4, 2, 3];

export function upgradeHash(params: URLSearchParams): void {
  const old = params.get("w");
  if (old == null) return;
  params.delete("w");
  if (params.has("f")) return;
  const w = old.split(",").map(Number);
  if (w.length > OLD_DEFAULTS.length || !w.every((x) => Number.isFinite(x) && x >= 0 && x <= 5)) return;
  const o = OLD_DEFAULTS.map((d, i) => w[i] ?? d);
  const f = [o[0], Math.max(o[1], o[2]), o[3], Math.max(o[4], o[5]), Math.max(o[6], o[8]), o[7], o[9]];
  params.set("f", f.map((x) => x * 2).join(","));
}
