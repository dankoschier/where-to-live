import type { Area } from "../../core/types";
import type { MapTheme } from "../../core/theme";

/**
 * Station markers: a roundel (ring and bar, no lettering) in the colour of the station's main network, the way TfL
 * marks its own maps: red for the Tube, then the Elizabeth line, the Overground and the DLR; the bar is always blue.
 */
const RINGS: [mode: string, colour: string][] = [
  ["tube", "#dc241f"],
  ["elizabeth-line", "#6950a1"],
  ["overground", "#ee7c0e"],
  ["dlr", "#00afad"],
];
const BAR = "#0019a8";

/** The icon name for a station: its first network in the order above. */
export function roundelFor(area: Area): string {
  const modes = (area.modes as string[] | undefined) ?? [];
  return `roundel-${(RINGS.find(([m]) => modes.includes(m)) ?? RINGS[0])[0]}`;
}

/** One roundel at twice its size: 16 px across the ring, the bar a quarter wider, with a halo for any background. */
function draw(ring: string, halo: string): ImageData {
  const px = 2;
  const d = 16 * px; // ring diameter
  const t = 3.4 * px; // ring thickness
  const barW = 20 * px;
  const barH = 3.6 * px;
  const h = 1.5 * px; // halo
  const w = barW + 2 * h;
  const ht = d + 2 * h;
  const c = document.createElement("canvas");
  c.width = Math.ceil(w);
  c.height = Math.ceil(ht);
  const g = c.getContext("2d")!;
  const cx = w / 2;
  const cy = ht / 2;
  const r = (d - t) / 2;
  const bar = (grow: number, colour: string) => {
    g.fillStyle = colour;
    g.fillRect(cx - barW / 2 - grow, cy - barH / 2 - grow, barW + 2 * grow, barH + 2 * grow);
  };
  // halo under everything, then the white middle, the ring and the bar
  g.beginPath();
  g.arc(cx, cy, d / 2 + h, 0, 2 * Math.PI);
  g.fillStyle = halo;
  g.fill();
  bar(h, halo);
  g.beginPath();
  g.arc(cx, cy, r, 0, 2 * Math.PI);
  g.fillStyle = "#ffffff";
  g.fill();
  g.lineWidth = t;
  g.strokeStyle = ring;
  g.stroke();
  bar(0, BAR);
  return g.getImageData(0, 0, c.width, c.height);
}

export const roundels = {
  images: (t: MapTheme) => Object.fromEntries(RINGS.map(([mode, colour]) => [`roundel-${mode}`, draw(colour, t.halo)])),
  image: roundelFor,
};
