import type { ExpressionSpecification } from "@maplibre/maplibre-gl-style-spec";
import type { SearchItem } from "./search";
import type { MapTheme } from "./theme";
import type { Area, Meta, State } from "./types";

/**
 * Everything city-specific about the app. Each city exports one of these from
 * src/cities/<city>/config.ts and boots the shared app with it (see core/boot.ts).
 */
export interface CityConfig {
  id: string;
  /** panel heading and page title */
  title: string;
  /** one or two sentences under the heading */
  intro(meta: Meta, areaCount: number): string;
  /** what one area is called: London "station", Rio "bairro" */
  nouns: { one: string; many: string };
  /** initial view [west, south, east, north] */
  bounds: [number, number, number, number];
  /** how far out people can zoom (default 9); lower it for a city too wide to fit a phone at 9 */
  minZoom?: number;
  /** true when areas overlap (London's walking catchments); then the best one is drawn on top */
  areasOverlap: boolean;
  /** factors, in a fixed order: the URL stores weights by position, so only ever append */
  metrics: MetricDef[];
  /** URL hash parameter for the weights, "w" if not set; a new one marks a new list of factors */
  weightsKey?: string;
  /** rewrites links made for an older list of factors before they are read (London: ten factors became seven) */
  upgradeHash?(params: URLSearchParams): void;
  /** segmented controls whose value metrics and limits read from state.options */
  options: OptionDef[];
  /** "Rule out" sliders: areas above the threshold are greyed out and leave the ranking */
  limits: LimitDef[];
  /** on/off chips per category of a tag: areas whose categories are all off are hidden */
  toggles: ToggleDef[];
  /** map credits required by the data licences */
  attribution: string;
  /** "i" text next to "What matters" */
  scoreAbout: string;
  text: {
    /** second line of a search result for a place inside an area: London "Best walk: X" */
    inArea(areaName: string): string;
    /** ...and for a place outside every area */
    outside(meta: Meta): string;
    /** legend note under the colour scale */
    legendNote: string;
    /** legend note when a toggle hides every area */
    noneShown?: string;
  };
  /** search ranking nudges per result kind ("Station", "Area", "Postcode district"...) */
  searchBoost: Record<string, number>;
  /** coloured chips under the area name in its card (London: lines) */
  areaChips?(area: Area): { label: string; colour: string }[];
  /** draw each area's point as an icon instead of a dot (London: a roundel in its main network's colour);
   *  the images are made for the theme at twice their size */
  areaIcon?: { images(theme: MapTheme): Record<string, ImageData>; image(area: Area): string };
  /** small colour ticks after the name in the ranking (London: line colours) */
  areaTicks?(area: Area): string[];
  /** second line of an area's own search result (London: its lines) */
  areaSubtitle?(area: Area): string;
  /** optional overlay of lines (London: rail lines), filtered by a toggle's categories */
  lines?: { file: string; label: string; toggleTag?: string; property?: string };
  /** optional point layers with their own cards (London: new homes and schools), drawn in this order */
  pois?: PoiPlugin[];
  /** search box copy */
  search: { placeholder: string; tryHint: string };
  /** called once the data has loaded, before anything is drawn (e.g. to read colours from lines) */
  init?(data: { lines: GeoJSON.FeatureCollection | null; meta: Meta }): void;
}

/** One city in the build, for the city switcher (see src/cities/index.ts). */
export interface CityLink {
  /** the CityConfig id */
  id: string;
  /** short name on the switcher: "London", "Rio" */
  name: string;
  /** the city's page folder relative to the site root: "" for the root, "rio/" */
  path: string;
}

export interface MetricDef {
  key: string;
  label: string;
  /** how the factor reads mid-sentence, if not just the lowercased label */
  phrase?: string;
  /** plain-language note on how the value is worked out (shown behind the "i") */
  about: string;
  better: "higher" | "lower";
  defaultWeight: number;
  value(area: Area, state: State): number | null;
  /** the area card's text under the bar; "\n" starts a new line (e.g. one per measure of a combined factor) */
  describe(area: Area, state: State, meta: Meta): string;
}

export interface OptionDef {
  key: string;
  label: string;
  /** URL hash parameter (London keeps "c" and "p" so old links work) */
  hashKey: string;
  choices: [value: string, label: string][];
  default: string;
}

export interface LimitDef {
  key: string;
  label: string;
  hashKey: string;
  /** slider positions; one more position past the end means "no limit" */
  steps: number[];
  format(v: number): string;
  value(area: Area, state: State): number | null;
  /** shown and applied only while this holds, e.g. a sale-price limit while buying and a rent limit while renting */
  when?(state: State): boolean;
}

export interface ToggleDef {
  /** area property holding the area's categories (a string or a list of strings) */
  tag: string;
  heading: string;
  hint?: string;
  hashKey: string;
  categories: { id: string; label: string; colour: string }[];
}

/** What the core offers a point-of-interest plugin when it draws a card or list. */
export interface PoiContext {
  theme: MapTheme;
  meta: Meta;
  /** URL of a data file of this city (they live next to areas.geojson) */
  dataUrl(file: string): string;
  /** areas whose polygon contains the point, best first, with their score swatch */
  areasAt(lon: number, lat: number): { id: number; name: string; score: string; colour: string; ink: string }[];
  openArea(id: number): void;
  openPoi(id: string): void;
  close(): void;
  /** where "Back" goes, if the card was opened from an area */
  back: { label: string; onBack: () => void } | null;
}

export interface PoiPlugin {
  /** names the layer's map source and layers ("schools"); unique within the city */
  id: string;
  /** data file next to areas.geojson, point features */
  file: string;
  /** feature property that identifies a point */
  idProp: string;
  /** receives the loaded point features once, before anything is drawn */
  init?(points: GeoJSON.FeatureCollection): void;
  /** map circle colour (unless the points are drawn as icons) */
  colour?(theme: MapTheme): ExpressionSpecification;
  /** draw icons instead of circles: the images (made for the theme, drawn at twice their size) and the expression picking one */
  icons?: { images(theme: MapTheme): Record<string, ImageData>; image: ExpressionSpecification };
  /** points to show while an area is selected */
  idsForArea(area: Area): string[];
  tooltip(props: Record<string, unknown>): { name: string; sub: string };
  /** section at the bottom of an area's card (London: its schools) */
  areaSection?(area: Area, ctx: PoiContext, state: State): HTMLElement | null;
  /** render the point's own card into root; false if it can't (missing data) */
  renderCard(root: HTMLElement, id: string, ctx: PoiContext): Promise<boolean>;
  /** element marking the "peek" height of the card on phones */
  peekSelector?: string;
  /** search results from groups of search.json this plugin owns */
  searchGroups?: string[];
  searchItems?(group: string, rows: unknown[][]): SearchItem[];
}
