/** Which catchments cover a point. A bounding-box check first, then ray casting. */

type Ring = number[][];
type Poly = Ring[];

interface Entry {
  id: number;
  bbox: [number, number, number, number];
  polys: Poly[];
}

function inRing(x: number, y: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Inside the outer ring and outside every hole. */
const inPoly = (x: number, y: number, poly: Poly) => inRing(x, y, poly[0]) && !poly.slice(1).some((hole) => inRing(x, y, hole));

export class CatchmentIndex {
  private entries: Entry[];

  constructor(fc: GeoJSON.FeatureCollection) {
    this.entries = fc.features.map((f) => {
      const g = f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
      const polys = (g.type === "Polygon" ? [g.coordinates] : g.coordinates) as Poly[];
      const bbox: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const poly of polys) {
        for (const [x, y] of poly[0]) {
          bbox[0] = Math.min(bbox[0], x);
          bbox[1] = Math.min(bbox[1], y);
          bbox[2] = Math.max(bbox[2], x);
          bbox[3] = Math.max(bbox[3], y);
        }
      }
      return { id: f.properties!.id as number, bbox, polys };
    });
  }

  /** Ids of the stations whose walking catchment contains the point. */
  covering(lon: number, lat: number): number[] {
    return this.entries
      .filter((e) => lon >= e.bbox[0] && lon <= e.bbox[2] && lat >= e.bbox[1] && lat <= e.bbox[3])
      .filter((e) => e.polys.some((p) => inPoly(lon, lat, p)))
      .map((e) => e.id);
  }
}
