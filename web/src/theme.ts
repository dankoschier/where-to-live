/** Colours for map layers (CSS can't reach inside the WebGL canvas, so they live here). */

export type Mode = "light" | "dark";

export type PaletteId = "spectrum" | "sunset" | "redblue" | "violet";

export interface Palette {
  label: string;
  /** low score -> high score, for the light and the dark basemap */
  light: string[];
  dark: string[];
}

// All built in OKLCH. The sequential ones keep lightness falling steadily while the hue turns, so
// the order reads for colour-blind viewers too; on the dark basemap they flip so the best areas glow.
// Red to blue is diverging around the median: warm below it, cool above, neutral in the middle.
const SPECTRUM = ["#fff4a5", "#bbe877", "#63d18f", "#00b0a2", "#2880b0", "#3e4ea5", "#462373"];
const SUNSET = ["#ffefb1", "#ffc573", "#fa934e", "#e86154", "#c43274", "#812688", "#3f2272"];
const VIOLET = ["#f3eaff", "#dfc9fa", "#c6a0f2", "#a975e0", "#8b4ec4", "#6c329f", "#4c1e73"];

export const PALETTES: Record<PaletteId, Palette> = {
  spectrum: { label: "Spectrum", light: SPECTRUM, dark: [...SPECTRUM].reverse() },
  sunset: { label: "Sunset", light: SUNSET, dark: [...SUNSET].reverse() },
  redblue: {
    label: "Red to blue",
    light: ["#ba2c25", "#db703b", "#eabb79", "#f4f0d5", "#99d5ed", "#51a1d5", "#3860ac"],
    dark: ["#f66e60", "#bb533a", "#743f2d", "#2c2d35", "#275572", "#2c83b3", "#59b7e4"],
  },
  violet: { label: "Violet", light: VIOLET.slice(1), dark: VIOLET.slice(1).reverse() },
};

export const isPalette = (v: unknown): v is PaletteId => typeof v === "string" && v in PALETTES;

export interface MapTheme {
  style: string;
  /** low score -> high score */
  ramp: string[];
  /** outside the limits, or no data for the chosen factors */
  muted: string;
  mutedOpacity: number;
  ink: string;
  halo: string;
  /** basemap place and road names, restyled for legibility over the score fill */
  labelInk: string;
  labelHalo: string;
  waterLabel: string;
  stationFill: string;
  badge: string;
  badgeText: string;
  primary: string;
  secondary: string;
  allThrough: string;
}

const BASE: Record<Mode, Omit<MapTheme, "ramp">> = {
  light: {
    style: "https://tiles.openfreemap.org/styles/positron",
    muted: "#c4c1cb",
    mutedOpacity: 0.5,
    ink: "#1b1530",
    halo: "#ffffff",
    labelInk: "#1b1530",
    labelHalo: "rgba(255, 255, 255, 0.92)",
    waterLabel: "#2d4f8f",
    stationFill: "#ffffff",
    badge: "#1b1530",
    badgeText: "#ffffff",
    primary: "#e8590c",
    secondary: "#c2255c",
    allThrough: "#7048e8",
  },
  dark: {
    style: "https://tiles.openfreemap.org/styles/dark",
    muted: "#3b3843",
    mutedOpacity: 0.6,
    ink: "#f4f1fb",
    halo: "#0c0c0c",
    labelInk: "#ece9f3",
    labelHalo: "rgba(10, 9, 14, 0.9)",
    waterLabel: "#9dc8f7",
    stationFill: "#1b1924",
    badge: "#f4f1fb",
    badgeText: "#1b1530",
    primary: "#ee7424",
    secondary: "#d93a6e",
    allThrough: "#8f6ff0",
  },
};

export function currentMode(): Mode {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

let palette: PaletteId = "spectrum";

export function setPalette(p: PaletteId) {
  palette = p;
}

/** Colours for the current colour scheme and the chosen palette. */
export function theme(): MapTheme {
  const mode = currentMode();
  return { ...BASE[mode], ramp: PALETTES[palette][mode] };
}

export function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** MapLibre interpolate expression over t in [0, 1]. */
export function rampExpression(ramp: string[], input: unknown): unknown[] {
  const stops = ramp.flatMap((c, i) => [i / (ramp.length - 1), c]);
  return ["interpolate", ["linear"], input, ...stops];
}

/** CSS gradient for the legend, matching the map ramp. */
export function rampGradient(ramp: string[]): string {
  return `linear-gradient(90deg, ${ramp.join(", ")})`;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** The map colour at t in [0, 1], for swatches outside the map. */
export function rampColour(ramp: string[], t: number): string {
  const x = Math.min(Math.max(t, 0), 1) * (ramp.length - 1);
  const i = Math.min(Math.floor(x), ramp.length - 2);
  const [a, b] = [rgb(ramp[i]), rgb(ramp[i + 1])];
  const f = x - i;
  return `#${a.map((v, k) => Math.round(v + (b[k] - v) * f).toString(16).padStart(2, "0")).join("")}`;
}

/** White or ink text, whichever has more contrast on the given background. */
export function textOn(hex: string): string {
  const lin = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  const INK_LUM = 0.0097; // #1b1530
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / (INK_LUM + 0.05) ? "#ffffff" : "#1b1530";
}
