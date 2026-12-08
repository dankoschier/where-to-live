import type { CityLink } from "./city";
import { el } from "./dom";

const key = (id: string) => `homemap:link:${id}`;
const LAST = "homemap:last";

/** The city this device used last, which the site root opens. */
export function lastCity(): string | null {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
}

export function rememberCity(id: string) {
  try {
    localStorage.setItem(LAST, id);
  } catch {
    // blocked storage: the site root opens London
  }
}

/** The view (weights, limits, selection) last seen in a city, so switching back restores it. */
function remembered(id: string): string {
  try {
    const hash = localStorage.getItem(key(id)) ?? "";
    return hash.startsWith("#") ? hash : "";
  } catch {
    return "";
  }
}

function remember(id: string) {
  try {
    if (location.hash) localStorage.setItem(key(id), location.hash);
    else localStorage.removeItem(key(id));
  } catch {
    // private mode or blocked storage: switching still works, it just starts from the defaults
  }
}

/**
 * Links between the cities of the build, the current one marked. Null with a single city.
 * root is the site root relative to this page ("" at the root, "../" one folder down); beforeLeave brings
 * location.hash up to date before it is saved.
 */
export function citySwitcher(current: string, cities: CityLink[], root: string, beforeLeave: () => void): HTMLElement | null {
  if (cities.length < 2) return null;
  const nav = el("nav", { class: "city-switch", "aria-label": "City" });
  for (const c of cities) {
    const here = c.id === current;
    const a = el("a", { href: here ? "#" : `${root}${c.path}` || "./", text: c.name, "aria-current": here ? "page" : undefined });
    if (here) {
      a.addEventListener("click", (e) => e.preventDefault());
    } else {
      // read the target's saved view when the link is used, so the latest one is restored
      a.addEventListener("click", () => {
        beforeLeave();
        remember(current);
        a.href = `${root}${c.path}${remembered(c.id)}` || "./";
      });
    }
    nav.append(a);
  }
  return nav;
}
