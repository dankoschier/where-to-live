import type { CityLink } from "../core/city";

/**
 * The cities in the build, in switcher order. vite.config.ts builds one page per entry from <path>index.html,
 * and every page shows a switcher between them. The site root (index.html, src/root.ts) opens the city used last.
 * Add a city here once its data is published (web/public/data/<id>/).
 */
export const CITIES: CityLink[] = [
  { id: "london", name: "London", path: "london/" },
  { id: "rio", name: "Rio", path: "rio/" },
];
