import type { PaletteId } from "./theme";

/** weights run from 0 (switched off) to this; old 0-5 links are converted by the city (London: upgradeHash) */
export const MAX_WEIGHT = 10;

/**
 * One scored area (a London station's walking catchment, a Rio bairro...). Comes from the properties
 * of areas.geojson: id, name, a label point (lon/lat), tags, and every metric column.
 */
export interface Area {
  id: number;
  name: string;
  lon: number;
  lat: number;
  [key: string]: unknown;
}

export interface Meta {
  generated: string;
  walk_minutes: number | null;
  sources: Record<string, { source: string; period: string }>;
  destinations: Record<string, string>;
}

export interface State {
  /** metric key -> importance 0 to MAX_WEIGHT */
  weights: Record<string, number>;
  /** option key -> chosen value (e.g. London's commute mode and price type) */
  options: Record<string, string>;
  /** limit key -> threshold; null = no limit */
  limits: Record<string, number | null>;
  /** toggle tag -> categories switched on (e.g. London's networks) */
  toggles: Record<string, string[]>;
  showLines: boolean;
  selected: number | null;
  palette: PaletteId;
}

export interface Scored {
  id: number;
  /** 0-100, or null when no weighted metric has data */
  score: number | null;
  /** 1-based rank among areas shown and within the limits; null otherwise */
  rank: number | null;
  /** within the limits (otherwise greyed out) */
  pass: boolean;
  /** false when every category of a toggle it belongs to is switched off: hidden, not just greyed */
  shown: boolean;
  /** percentile (0-100, higher = better) per metric */
  pct: Record<string, number>;
}
