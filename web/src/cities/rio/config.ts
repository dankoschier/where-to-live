import type { CityConfig } from "../../core/city";
import { num } from "../../core/format";
import type { Area } from "../../core/types";
import { METRICS, fmtM2, minutesTo, priceOf, travelOf } from "./metrics";
import { intlSchools } from "./poi";

const BUY_STEPS = [3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 12000, 14000, 17000, 20000];
const RENT_STEPS = [20, 25, 30, 35, 40, 50, 60, 70, 80, 100];
const CENTRE_STEPS = [20, 25, 30, 40, 50, 60, 75, 90];

// planning zones of the city (from AP / RP), in the app's own neutral colours
const ZONES = [
  { id: "Centro", label: "Centro", colour: "#8e6bbf" },
  { id: "Zona Sul", label: "Zona Sul", colour: "#1f9e89" },
  { id: "Grande Tijuca", label: "Grande Tijuca", colour: "#3b7dd8" },
  { id: "Zona Norte", label: "Zona Norte", colour: "#d8813b" },
  { id: "Barra & Jacarepaguá", label: "Barra & Jacarepaguá", colour: "#d4b02c" },
  { id: "Zona Oeste", label: "Zona Oeste", colour: "#c4556c" },
];
const zoneColour = (z: unknown) => ZONES.find((x) => x.id === z)?.colour ?? "#888";

export const rio: CityConfig = {
  id: "rio",
  title: "Where should we live?",
  intro: (_meta, n) => `All ${n} bairros of Rio de Janeiro, coloured by how well each fits what matters to you. Figures describe where people live in each bairro.`,
  nouns: { one: "bairro", many: "bairros" },
  bounds: [-43.8, -23.08, -43.1, -22.74],
  // 0.7° wide: a 390 px phone needs zoom ~8.5 to show the whole city, Zona Sul included
  minZoom: 8,
  areasOverlap: false,
  metrics: METRICS,
  options: [
    {
      key: "tenure",
      label: "Homes to",
      hashKey: "p",
      choices: [
        ["buy", "Buy"],
        ["rent", "Rent"],
      ],
      default: "buy",
    },
    {
      key: "travel",
      label: "Get around by",
      hashKey: "t",
      choices: [
        ["transit", "Public transport"],
        ["car", "Car"],
      ],
      default: "transit",
    },
    {
      key: "school",
      label: "Schools",
      hashKey: "sc",
      choices: [
        ["intl", "International"],
        ["private", "Private"],
        ["public", "Public"],
      ],
      default: "intl",
    },
  ],
  limits: [
    {
      key: "maxBuy",
      label: "Sale price up to",
      hashKey: "mb",
      steps: BUY_STEPS,
      format: (v) => fmtM2(v, "buy"),
      value: (a) => priceOf(a, "buy"),
    },
    {
      key: "maxRent",
      label: "Rent up to",
      hashKey: "mr",
      steps: RENT_STEPS,
      format: (v) => fmtM2(v, "rent"),
      // bairros without a rent figure stay in
      value: (a) => priceOf(a, "rent"),
    },
    {
      key: "maxCentre",
      label: "Centro within",
      hashKey: "mc",
      steps: CENTRE_STEPS,
      format: (v) => `${v} min`,
      value: (a, s) => minutesTo(a, "centre", travelOf(s)),
    },
  ],
  toggles: [
    {
      tag: "zona",
      heading: "Zones",
      hint: "Switch a zone off to hide its bairros.",
      hashKey: "z",
      categories: ZONES,
    },
  ],
  // credits the data licences ask for
  attribution: [
    "Prefeitura do Rio / IPP (data.rio)",
    "IBGE Censo 2022",
    "ISP-RJ",
    "Fogo Cruzado",
    "INEP",
    "CPRM / SGB",
    "GeoRio",
    "QuintoAndar/Imovelweb",
    "USGS Landsat",
    "© OpenStreetMap contributors (ODbL)",
  ].join(" · "),
  scoreAbout:
    "Each factor becomes a percentile: where the bairro ranks among all bairros, 100 being the best. A bairro's score is the average of its percentiles, weighted by your bars. Factors with no data for a bairro are left out of its average.",
  text: {
    inArea: (name) => `In ${name}`,
    outside: () => "Outside the city's bairros",
    legendNote: "Each colour covers about the same number of bairros. Big bairros are averaged over where their residents live.",
    noneShown: "Switch on at least one zone to see bairros.",
  },
  searchBoost: { Bairro: 8, Town: 5, Area: 5, Neighbourhood: 4, Village: 3, School: 2, Hamlet: 1 },
  search: { placeholder: "Bairro, place or school", tryHint: "a bairro, place or international school" },
  areaChips: (a: Area) => [{ label: String(a.zona), colour: zoneColour(a.zona) }],
  areaTicks: (a: Area) => [zoneColour(a.zona)],
  areaSubtitle: (a: Area) => {
    const pop = num(a.pop);
    return [a.zona, pop != null ? `${Math.round(pop / 1000)}k residents` : null].filter(Boolean).join(" · ");
  },
  lines: { file: "lines.geojson", label: "Show Metrô, train, VLT and BRT", property: "mode" },
  poi: intlSchools,
};
