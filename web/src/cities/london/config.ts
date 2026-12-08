import type { CityConfig } from "../../core/city";
import type { Area } from "../../core/types";
import { METRICS, commuteMinutes, fmtPrice, priceOf, upgradeHash, type PriceType } from "./metrics";
import { newHomesPlugin } from "./homes";
import { roundels } from "./roundel";
import { schoolsPlugin } from "./poi";

const PRICE_STEPS = [250_000, 300_000, 350_000, 400_000, 450_000, 500_000, 600_000, 700_000, 800_000, 1_000_000, 1_250_000, 1_500_000, 2_000_000];
const COMMUTE_STEPS = [20, 25, 30, 35, 40, 45, 50, 60, 75, 90];

const LINE_NAMES: Record<string, string> = {
  "hammersmith-city": "Hammersmith & City",
  "waterloo-city": "Waterloo & City",
  dlr: "DLR",
  elizabeth: "Elizabeth",
};
export const lineName = (id: string) => LINE_NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

// filled from lines.geojson once it has loaded (TfL's colour for each line)
const lineColours = new Map<string, string>();
const linesOf = (area: Area) => (area.lines as string[] | undefined) ?? [];

export const london: CityConfig = {
  id: "london",
  title: "Where should we live?",
  intro: (meta, n) =>
    `Every street within a ${meta.walk_minutes}-minute walk of ${n} Tube, Overground, Elizabeth line and DLR stations, coloured by how well it fits what matters to you.`,
  nouns: { one: "station", many: "stations" },
  bounds: [-0.42, 51.36, 0.2, 51.62],
  areasOverlap: true,
  metrics: METRICS,
  // "f" since factors were grouped (Dec 2026); older "w" links are converted
  weightsKey: "f",
  upgradeHash,
  options: [
    {
      key: "commuteMode",
      label: "Judge the two commutes by",
      hashKey: "c",
      choices: [
        ["avg", "Average of both"],
        ["max", "The longer one"],
      ],
      default: "avg",
    },
    {
      key: "priceType",
      label: "Compare prices of",
      hashKey: "p",
      choices: [
        ["flat", "Flats"],
        ["house", "Houses"],
        ["all", "All homes"],
      ],
      default: "flat",
    },
  ],
  limits: [
    {
      key: "maxPrice",
      label: "Median price up to",
      hashKey: "mp",
      steps: PRICE_STEPS,
      format: fmtPrice,
      value: (a, s) => priceOf(a, s.options.priceType as PriceType),
    },
    {
      key: "maxCommute",
      label: "Each commute up to",
      hashKey: "mc",
      steps: COMMUTE_STEPS,
      format: (v) => `${v} min`,
      // the longer of the two commutes, whatever the commute setting
      value: (a) => commuteMinutes(a, "max"),
    },
  ],
  toggles: [
    {
      tag: "modes",
      heading: "Stations on",
      hint: "Switch a network off to hide stations only it serves. Interchanges stay while any of their lines is on.",
      hashKey: "m",
      // the colours TfL uses for each network
      categories: [
        { id: "tube", label: "Tube", colour: "#dc241f" },
        { id: "overground", label: "Overground", colour: "#ee7623" },
        { id: "elizabeth-line", label: "Elizabeth line", colour: "#6950a1" },
        { id: "dlr", label: "DLR", colour: "#00afad" },
      ],
    },
  ],
  // open data licences ask for these credits (OGL for the government sources, ODbL for OpenStreetMap)
  attribution: [
    "Powered by TfL Open Data",
    "Police.uk, DfE, Ofsted, HM Land Registry, VOA, ONS, GLA, planning.data.gov.uk (OGL)",
    "Contains OS data © Crown copyright and database right; Royal Mail data © Royal Mail copyright and database right",
    "© OpenStreetMap contributors (ODbL)",
  ].join(" · "),
  scoreAbout:
    "Each factor becomes a percentile: where the station ranks among all stations, 100 being the best. A station's score is the average of its percentiles, weighted by your bars. Factors with no data for a station are left out of its average.",
  text: {
    inArea: (name) => `Best walk: ${name}`,
    outside: (meta) => `Not within a ${meta.walk_minutes}-minute walk of a station`,
    legendNote: "Each colour covers about the same number of stations. Where walks overlap, the best station in reach shows.",
    noneShown: "Switch on at least one network to see stations.",
  },
  // how likely each kind of result is to be what someone meant, for near-ties
  searchBoost: {
    Station: 8,
    Town: 6,
    Area: 5,
    "Postcode district": 4,
    Village: 4,
    Neighbourhood: 3,
    Hamlet: 1,
    School: 0,
    "New homes": -1,
    "Postcode sector": -3,
  },
  search: { placeholder: "Station, area, school or postcode", tryHint: "a station, area, school or postcode" },
  areaChips: (a) => linesOf(a).map((l) => ({ label: lineName(l), colour: lineColours.get(l) ?? "#888" })),
  areaIcon: roundels,
  areaTicks: (a) => linesOf(a).slice(0, 5).map((l) => lineColours.get(l) ?? "#888"),
  areaSubtitle: (a) => linesOf(a).map(lineName).join(", "),
  lines: { file: "lines.geojson", label: "Show rail lines", toggleTag: "modes", property: "mode" },
  pois: [schoolsPlugin, newHomesPlugin],
  init({ lines }) {
    for (const f of lines?.features ?? []) lineColours.set(f.properties!.id as string, f.properties!.colour as string);
  },
};
