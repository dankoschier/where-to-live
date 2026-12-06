import type { PaletteId } from "./theme";

export interface Station {
  id: number;
  naptan: string;
  name: string;
  modes: string[];
  lines: string[];
  lon: number;
  lat: number;
  area_km2: number;
  [key: string]: unknown;
}

export interface School {
  urn: string;
  name: string;
  phase: string;
  is_primary: boolean;
  is_secondary: boolean;
  selective: boolean;
  faith: string | null;
  ofsted: string | null;
  ofsted_score: number | null;
  a8: number | null;
  lon: number;
  lat: number;
}

export interface Meta {
  generated: string;
  walk_minutes: number;
  sources: Record<string, { source: string; period: string }>;
  destinations: Record<string, string>;
}

export type MetricKey =
  | "safety"
  | "primary"
  | "secondary"
  | "affordability"
  | "green"
  | "air"
  | "amenities"
  | "commute"
  | "centre"
  | "character";

export type CommuteMode = "avg" | "max";
export type TransportMode = "tube" | "overground" | "elizabeth-line" | "dlr";
export const TRANSPORT_MODES: TransportMode[] = ["tube", "overground", "elizabeth-line", "dlr"];
export type PriceType = "flat" | "house" | "all";

export interface State {
  weights: Record<MetricKey, number>;
  commuteMode: CommuteMode;
  priceType: PriceType;
  /** £; null = no limit */
  maxPrice: number | null;
  /** minutes for the longer of the two commutes; null = no limit */
  maxCommute: number | null;
  showLines: boolean;
  selected: number | null;
  palette: PaletteId;
  /** kinds of station to show; a station stays while any of its modes is on */
  modes: TransportMode[];
}

export interface Scored {
  id: number;
  /** 0-100, or null when no weighted metric has data */
  score: number | null;
  /** 1-based rank among stations passing the filters; null if filtered out */
  rank: number | null;
  pass: boolean;
  /** false when every mode serving the station is switched off: hidden, not just greyed */
  shown: boolean;
  /** percentile (0-100, higher = better) per metric */
  pct: Partial<Record<MetricKey, number>>;
}
