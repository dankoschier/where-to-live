"""Rio extras from OpenStreetMap: beaches, schools and the rail/BRT lines overlay.

Outputs (interim, city CRS unless noted):
- osm_beaches.parquet: natural=beach polygons with name
- osm_schools.parquet: amenity=school points with name, ref:INEP, operator:type, website
- lines.geojson (WGS84): Metrô, SuperVia, VLT and BRT route lines with mode, name and colour
"""

from __future__ import annotations

import geopandas as gpd
import osmium
import shapely

from homemap.osm import PBF
from homemap.util import CRS, INTERIM, WGS84, log

L = log("osm_extra")

# route=* -> mode used by the app's line toggle
ROUTE_MODES = {"subway": "metro", "train": "train", "light_rail": "vlt", "tram": "vlt"}
FALLBACK_COLOUR = {"metro": "#e2231a", "train": "#7a5ba6", "vlt": "#2c8fc9", "brt": "#f08a00"}


def beaches_and_schools() -> None:
    wkb = osmium.geom.WKBFactory()
    beaches, schools = [], []
    keys = osmium.filter.KeyFilter("natural", "amenity")
    for obj in osmium.FileProcessor(str(PBF)).with_areas(keys).with_filter(keys):
        t = obj.tags
        if t.get("natural") == "beach" and obj.is_area():
            try:
                geom = shapely.from_wkb(wkb.create_multipolygon(obj))
            except Exception:  # noqa: BLE001  broken multipolygons
                continue
            beaches.append({"name": t.get("name"), "geometry": geom})
        elif t.get("amenity") == "school" and (obj.is_node() or obj.is_area()):
            if obj.is_node():
                pt = shapely.Point(obj.location.lon, obj.location.lat)
            else:
                try:
                    pt = shapely.from_wkb(wkb.create_multipolygon(obj)).representative_point()
                except Exception:  # noqa: BLE001
                    continue
            schools.append(
                {
                    "name": t.get("name"),
                    "inep": t.get("ref:INEP") or t.get("ref:inep"),
                    "operator_type": t.get("operator:type"),
                    "website": t.get("website") or t.get("contact:website"),
                    "geometry": pt,
                }
            )
    b = gpd.GeoDataFrame(beaches, crs=WGS84).to_crs(CRS)
    b.to_parquet(INTERIM / "osm_beaches.parquet")
    s = gpd.GeoDataFrame(schools, crs=WGS84).to_crs(CRS)
    s.to_parquet(INTERIM / "osm_schools.parquet")
    L.info("beaches: %d (%d named); schools: %d (%d with ref:INEP)", len(b), b["name"].notna().sum(), len(s), s["inep"].notna().sum())


def transit_lines() -> None:
    routes: dict[int, dict] = {}
    for rel in osmium.FileProcessor(str(PBF), osmium.osm.RELATION).with_filter(osmium.filter.KeyFilter("route")):
        t = rel.tags
        route = t.get("route", "")
        mode = ROUTE_MODES.get(route)
        label = " ".join(filter(None, (t.get("network"), t.get("name"), t.get("ref"))))
        if route == "bus" and "BRT" in label.upper():
            mode = "brt"
        if not mode:
            continue
        ways = [m.ref for m in rel.members if m.type == "w" and m.role in ("", "forward", "backward", "route")]
        routes[rel.id] = {
            "mode": mode,
            "name": t.get("ref") or t.get("name") or mode,
            "colour": t.get("colour"),
            "ways": ways,
        }
    wanted = {w for r in routes.values() for w in r["ways"]}
    lines: dict[int, shapely.LineString] = {}
    for way in osmium.FileProcessor(str(PBF), osmium.osm.NODE | osmium.osm.WAY).with_locations():
        if way.is_way() and way.id in wanted:
            pts = [(n.lon, n.lat) for n in way.nodes if n.location.valid()]
            if len(pts) > 1:
                lines[way.id] = shapely.LineString(pts)
    rows = []
    for rid, r in routes.items():
        parts = [lines[w] for w in r["ways"] if w in lines]
        if parts:
            rows.append({"id": rid, "mode": r["mode"], "name": r["name"], "colour": r["colour"] or FALLBACK_COLOUR[r["mode"]], "geometry": shapely.MultiLineString(parts)})
    g = gpd.GeoDataFrame(rows, crs=WGS84)
    # one feature per line (both directions are separate relations in OSM)
    g = g.dissolve(by=["mode", "name"], as_index=False, aggfunc={"colour": "first", "id": "first"})
    g.to_file(INTERIM / "lines.geojson", driver="GeoJSON")
    L.info("lines: %s", g.groupby("mode")["name"].apply(list).to_dict())


def main() -> None:
    beaches_and_schools()
    transit_lines()


if __name__ == "__main__":
    main()
