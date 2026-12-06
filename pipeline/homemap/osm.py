"""Extract what we need from the Geofabrik Greater London OSM extract.

Outputs (all in the city CRS):
  data/interim/walk_graph.npz   walk network: node xy, undirected edges, edge lengths
  data/interim/osm_green.parquet  public green space polygons
  data/interim/osm_pois.parquet   amenity points with a category
"""

from __future__ import annotations

import re

import geopandas as gpd
import pyarrow.parquet as pq
import numpy as np
import osmium
import shapely
from pyproj import Transformer

from .util import CRS, INTERIM, RAW, WGS84, download, load_config, log

L = log("osm")

# Geofabrik extract for the city (config `osm.pbf_url`)
PBF_URL = load_config()["osm"]["pbf_url"]
PBF = RAW / "osm" / PBF_URL.rsplit("/", 1)[-1]
GRAPH = INTERIM / "walk_graph.npz"

# Same rules as OSMnx's network_type="walk"
_EXCLUDED_HIGHWAY = re.compile(r"abandoned|bus_guideway|construction|cycleway|motor|no|planned|platform|proposed|raceway|razed")

GREEN = {
    ("leisure", "park"),
    ("leisure", "common"),
    ("leisure", "nature_reserve"),
    ("leisure", "recreation_ground"),
    ("landuse", "recreation_ground"),
    ("landuse", "village_green"),
    # woods and heaths such as Epping Forest are tagged by land cover rather than as parks
    ("natural", "wood"),
    ("natural", "heath"),
    ("natural", "scrub"),
    ("natural", "grassland"),
    ("landuse", "forest"),
    ("landuse", "meadow"),
}
POI = {
    ("shop", "supermarket"): "supermarket",
    ("amenity", "cafe"): "cafe",
    ("amenity", "restaurant"): "restaurant",
    ("amenity", "pub"): "pub",
    ("amenity", "bar"): "bar",
    ("amenity", "pharmacy"): "pharmacy",
    ("amenity", "doctors"): "doctors",
    ("leisure", "fitness_centre"): "fitness_centre",
}


def is_walkable(tags) -> bool:
    hw = tags.get("highway")
    if hw is None or tags.get("area") == "yes":
        return False
    if _EXCLUDED_HIGHWAY.search(hw):
        return False
    if "no" in tags.get("foot", "") or "private" in tags.get("access", "") or "private" in tags.get("service", ""):
        return False
    return True


def extract_walk_graph():
    ids: dict[int, int] = {}
    lonlat: list[tuple[float, float]] = []
    a_list, b_list = [], []

    def idx(node) -> int:
        i = ids.get(node.ref)
        if i is None:
            i = ids[node.ref] = len(lonlat)
            lonlat.append((node.lon, node.lat))
        return i

    fp = osmium.FileProcessor(str(PBF)).with_locations().with_filter(osmium.filter.KeyFilter("highway"))
    for way in fp:
        if not way.is_way() or not is_walkable(way.tags):
            continue
        prev = None
        for n in way.nodes:
            if not n.location.valid():
                prev = None
                continue
            cur = idx(n)
            if prev is not None and prev != cur:
                a_list.append(prev)
                b_list.append(cur)
            prev = cur

    lon, lat = np.array(lonlat).T
    x, y = Transformer.from_crs(WGS84, CRS, always_xy=True).transform(lon, lat)
    xy = np.column_stack([x, y])
    edges = np.sort(np.column_stack([a_list, b_list]), axis=1)
    edges = np.unique(edges, axis=0)
    lengths = np.linalg.norm(xy[edges[:, 0]] - xy[edges[:, 1]], axis=1)
    np.savez_compressed(GRAPH, xy=xy, edges=edges, lengths=lengths)
    L.info("walk graph: %d nodes, %d edges, %.0f km of paths", len(xy), len(edges), lengths.sum() / 1000)


def extract_green_and_pois():
    wkb = osmium.geom.WKBFactory()
    green, pois = [], []
    keys = osmium.filter.KeyFilter("leisure", "landuse", "natural", "amenity", "shop")
    fp = osmium.FileProcessor(str(PBF)).with_areas(keys).with_filter(keys)
    for obj in fp:
        tags = obj.tags
        if obj.is_node():
            cat = _poi_category(tags)
            if cat:
                pois.append({"category": cat, "name": tags.get("name"), "brand": _brand(tags), "geometry": shapely.Point(obj.location.lon, obj.location.lat)})
        elif obj.is_area():
            is_green = any(tags.get(k) == v for k, v in GREEN) and "private" not in tags.get("access", "")
            cat = _poi_category(tags)
            if not (is_green or cat):
                continue
            try:
                geom = shapely.from_wkb(wkb.create_multipolygon(obj))
            except Exception:
                continue
            if is_green:
                green.append({"name": tags.get("name"), "geometry": geom})
            if cat:
                pois.append({"category": cat, "name": tags.get("name"), "brand": _brand(tags), "geometry": geom.centroid})

    g = gpd.GeoDataFrame(green, crs=WGS84).to_crs(CRS)
    g["geometry"] = g.geometry.make_valid()
    g.to_parquet(INTERIM / "osm_green.parquet")
    p = gpd.GeoDataFrame(pois, crs=WGS84).to_crs(CRS)
    p.to_parquet(INTERIM / "osm_pois.parquet")
    L.info("green areas: %d (%.1f km²); POIs: %s", len(g), g.union_all().area / 1e6, p.category.value_counts().to_dict())


def _brand(tags) -> str | None:
    """Chain name if OSM tags the place as part of one (brand or its Wikidata id)."""
    return tags.get("brand") or tags.get("brand:wikidata") or None


def _poi_category(tags) -> str | None:
    for (k, v), cat in POI.items():
        if tags.get(k) == v:
            return cat
    return None


def main():
    download(PBF_URL, PBF)
    if not GRAPH.exists():
        extract_walk_graph()
    pois = INTERIM / "osm_pois.parquet"
    # rebuild when missing, or when it predates the brand column (used by the character metric)
    if not pois.exists() or "brand" not in pq.read_schema(pois).names:
        extract_green_and_pois()


if __name__ == "__main__":
    main()
