import type { CityLink } from "../core/city";

/**
 * The cities in the build, in switcher order. vite.config.ts builds one page per entry from <path>index.html,
 * and every page shows a switcher between them. London stays at the site root so its URL never changes.
 * Add a city here once its data is published (web/public/data/<id>/).
 */
export const CITIES: CityLink[] = [
  { id: "london", name: "London", path: "" },
  { id: "rio", name: "Rio", path: "rio/" },
];
