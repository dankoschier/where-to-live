import type { CityConfig } from "../../core/city";

/**
 * Rio de Janeiro: a stub so the page boots. The Rio pipeline (pipeline/cities/rio) writes
 * web/public/data/rio/{areas,meta,search}.json(geojson); fill in metrics, options, limits and toggles here.
 */
export const rio: CityConfig = {
  id: "rio",
  title: "Where should we live in Rio?",
  intro: (_meta, n) => `${n} bairros of Rio de Janeiro, coloured by how well each fits what matters to you.`,
  nouns: { one: "bairro", many: "bairros" },
  bounds: [-43.8, -23.08, -43.1, -22.74],
  areasOverlap: false,
  metrics: [],
  options: [],
  limits: [],
  toggles: [],
  attribution: "© OpenStreetMap contributors (ODbL)",
  scoreAbout:
    "Each factor becomes a percentile: where the bairro ranks among all bairros, 100 being the best. A bairro's score is the average of its percentiles, weighted by your bars.",
  text: {
    inArea: (name) => `In ${name}`,
    outside: () => "Outside the bairros on the map",
    legendNote: "Each colour covers about the same number of bairros.",
  },
  searchBoost: { Bairro: 8, Area: 5, Neighbourhood: 3 },
  search: { placeholder: "Bairro, place or school", tryHint: "a bairro, place or school" },
};
