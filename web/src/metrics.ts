import type { CommuteMode, Meta, MetricKey, PriceType, State, Station } from "./types";

export interface MetricDef {
  key: MetricKey;
  label: string;
  /** how the factor reads mid-sentence, if not just the lowercased label */
  phrase?: string;
  /** one-paragraph, plain-language note on how the value is worked out (shown behind the "i") */
  about: string;
  better: "higher" | "lower";
  defaultWeight: number;
  value(s: Station, state: State): number | null;
  describe(s: Station, state: State, meta: Meta): string;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export const fmtPrice = (v: number | null) =>
  v == null ? "n/a" : v >= 1e6 ? `£${(v / 1e6).toFixed(2)}m` : `£${Math.round(v / 1e3)}k`;

export const fmtInt = (v: number) => Math.round(v).toLocaleString("en-GB");

const count = (v: unknown, one: string, many = `${one}s`) => {
  const n = num(v) ?? 0;
  return `${fmtInt(n)} ${n === 1 ? one : many}`;
};

/** "a, b and c" */
export function listJoin(items: string[]): string {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

export function commuteMinutes(s: Station, mode: CommuteMode): number | null {
  const a = num(s.commute_a_minutes);
  const b = num(s.commute_b_minutes);
  if (a == null && b == null) return null;
  if (a == null || b == null) return a ?? b;
  return mode === "avg" ? (a + b) / 2 : Math.max(a, b);
}

export function priceOf(s: Station, type: PriceType): number | null {
  return num(s[`price_${type}_median`]);
}

const PRICE_LABEL: Record<PriceType, string> = { flat: "flat price", house: "house price", all: "price" };

function firstName(label: string | undefined, fallback: string) {
  return label?.split("·")[0].trim() || fallback;
}

export const METRICS: MetricDef[] = [
  {
    key: "safety",
    about:
      "Street crimes recorded by the Met and City of London police in the last 12 months, per km² of the walk. Violence, robbery and burglary count three times; shoplifting doesn't count. Busy centres look worse partly because of crowds, not residents' risk.",
    label: "Safety",
    better: "lower",
    defaultWeight: 3,
    value: (s) => num(s.crime_weighted_per_km2),
    describe: (s) =>
      `${fmtInt(num(s.crime_count_per_km2) ?? 0)} crimes per km² a year, ${fmtInt(num(s.crime_violent_per_km2) ?? 0)} violent, ${count(s.crime_burglary_per_km2, "burglary", "burglaries")}`,
  },
  {
    key: "primary",
    about:
      "Average Ofsted rating of the state primary schools inside the walk, weighted by pupils. New report cards and older grades are put on one 1–5 scale. With fewer than 2 schools inside, the nearest 3 within 2 km are used.",
    label: "Primary schools",
    better: "higher",
    defaultWeight: 2,
    value: (s) => num(s.primary_ofsted),
    describe: (s) => {
      const v = num(s.primary_ofsted);
      if (v == null) return "No rated primary schools nearby";
      const n = num(s.primary_ofsted_n) ?? 0;
      const where = s.primary_ofsted_fallback ? `the nearest ${n}` : `${count(n, "school")} within the walk`;
      return `Ofsted ${v.toFixed(1)} out of 5 on average, across ${where}`;
    },
  },
  {
    key: "secondary",
    about:
      "Average GCSE Attainment 8 of the state secondary schools inside the walk, weighted by pupils. With fewer than 2 schools inside, the nearest 3 within 2 km are used.",
    label: "Secondary schools",
    better: "higher",
    defaultWeight: 2,
    value: (s) => num(s.secondary_a8),
    describe: (s) => {
      const v = num(s.secondary_a8);
      if (v == null) return "No secondary results nearby";
      const n = num(s.secondary_a8_n) ?? 0;
      const where = s.secondary_a8_fallback ? `the nearest ${n}` : `${count(n, "school")} within the walk`;
      return `Attainment 8 of ${v.toFixed(1)}, across ${where}`;
    },
  },
  {
    key: "affordability",
    about:
      "Median sale price over the last 24 months (HM Land Registry), for flats, houses or all homes as chosen under \u201cCompare prices of\u201d. Cheaper scores better.",
    label: "Affordability",
    better: "lower",
    defaultWeight: 3,
    value: (s, st) => priceOf(s, st.priceType),
    describe: (s, st) => {
      const n = num(s[`price_${st.priceType}_n`]) ?? 0;
      const low = n < 10 ? " (few sales)" : "";
      return `${fmtPrice(priceOf(s, st.priceType))} median ${PRICE_LABEL[st.priceType]}, from ${count(n, "sale")}${low}`;
    },
  },
  {
    key: "green",
    about:
      "Share of the walk covered by public parks, commons, woods and heath (OpenStreetMap). The biggest park you can reach is shown for reference.",
    label: "Green space",
    better: "higher",
    defaultWeight: 2,
    value: (s) => num(s.green_share),
    describe: (s) => {
      const share = Math.round((num(s.green_share) ?? 0) * 100);
      const park = s.biggest_park ? `, biggest is ${s.biggest_park} (${Math.round(num(s.biggest_park_ha) ?? 0)} ha)` : "";
      return `${share}% public green space${park}`;
    },
  },
  {
    key: "air",
    about:
      "Average yearly NO₂ concentration across the walk, from the London Atmospheric Emissions Inventory model on a 20 m grid. PM2.5 is shown for reference.",
    label: "Air quality",
    better: "lower",
    defaultWeight: 1,
    value: (s) => num(s.no2),
    describe: (s) => `NO₂ ${(num(s.no2) ?? 0).toFixed(1)} µg/m³, PM2.5 ${(num(s.pm25) ?? 0).toFixed(1)} µg/m³`,
  },
  {
    key: "amenities",
    about:
      "Supermarkets, cafés, restaurants, pubs, bars, gyms, pharmacies and GPs inside the walk (OpenStreetMap). Supermarkets count double, bars half, and the total is taken on a log scale so the first few places matter most.",
    label: "Amenities",
    better: "higher",
    defaultWeight: 2,
    value: (s) => num(s.amenity_index),
    describe: (s) =>
      listJoin([
        count(s.n_cafe, "café"),
        count(s.n_restaurant, "restaurant"),
        count(s.n_pub, "pub"),
        count(s.n_supermarket, "supermarket"),
        count(s.n_fitness_centre, "gym"),
      ]),
  },
  {
    key: "commute",
    about:
      "Fastest TfL Journey Planner route from the station to each office, arriving 09:00 on a weekday, by public transport or on foot. The two are combined as the average or the longer one (setting below). The walk to the station isn't included.",
    label: "Commute",
    better: "lower",
    defaultWeight: 4,
    value: (s, st) => commuteMinutes(s, st.commuteMode),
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
    key: "centre",
    about:
      "Fastest TfL Journey Planner route from the station to Charing Cross on a weekday off-peak (arriving 13:00), by public transport or on foot.",
    label: "City centre",
    phrase: "getting into town",
    better: "lower",
    defaultWeight: 2,
    value: (s) => num(s.centre_minutes),
    describe: (s, _st, meta) => {
      const m = num(s.centre_minutes);
      if (m == null) return "No journey found";
      const changes = num(s.centre_changes);
      const how = changes == null ? "" : changes === 0 ? ", direct" : `, ${count(changes, "change")}`;
      // "Central London (Charing Cross)" -> "Charing Cross"
      const place = meta.destinations.centre?.match(/\(([^)]+)\)/)?.[1] ?? "the centre";
      return `${m} min to ${place}${how}, weekday off-peak`;
    },
  },
  {
    key: "character",
    about:
      "How established the area feels, rather than newly built. Half comes from the age of the homes in the walk (the share built before 1945 counts for, the share built since 2000 against; VOA council tax records), a quarter from how much of the walk is in conservation areas, and a quarter from how many cafés, restaurants, pubs and bars are independent rather than chains (OpenStreetMap).",
    label: "London character",
    phrase: "London character",
    better: "higher",
    defaultWeight: 3,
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

export const METRIC_BY_KEY = Object.fromEntries(METRICS.map((m) => [m.key, m])) as Record<MetricKey, MetricDef>;
