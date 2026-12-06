"""Search index for the web app: OpenStreetMap place names, plus any city-specific groups.

Areas (stations, bairros) are searched straight from areas.geojson, so they aren't repeated here.
Output: web/public/data/<city>/search.json: {"places": [[name, kind, lon, lat], ...], <extra groups>}.
A city adds groups through `search.extras` in its config ("module:function", returning {group: rows}).
"""

from __future__ import annotations

import importlib

import geopandas as gpd
import osmium
import shapely

from .boundary import boundary
from .export import write
from .osm import PBF, PBF_URL
from .util import CRS, WGS84, download, load_config, log

L = log("search")

# OSM place types worth finding by name, most significant first
PLACE_KINDS = {"town": "Town", "suburb": "Area", "quarter": "Area", "village": "Village", "neighbourhood": "Neighbourhood", "hamlet": "Hamlet"}


def places() -> gpd.GeoDataFrame:
    rows = []
    fp = osmium.FileProcessor(str(PBF), osmium.osm.NODE).with_filter(osmium.filter.KeyFilter("place"))
    for node in fp:
        kind = PLACE_KINDS.get(node.tags.get("place", ""))
        name = node.tags.get("name")
        if kind and name:
            rows.append({"name": name, "kind": kind, "geometry": shapely.Point(node.location.lon, node.location.lat)})
    g = gpd.GeoDataFrame(rows, crs=WGS84)
    # one entry per name and kind; keep the first (OSM sometimes maps a place twice)
    return g.drop_duplicates(["name", "kind"])


def xy(g) -> list[float]:
    return [round(g.x, 5), round(g.y, 5)]


def text(v) -> str:
    return v if isinstance(v, str) else ""  # missing values arrive as NaN, which isn't valid JSON


def main():
    cfg = load_config()
    download(PBF_URL, PBF)
    area = boundary().to_crs(CRS).geometry.iloc[0].buffer(500)

    p = places()
    p = p[p.to_crs(CRS).within(area)]
    index = {"places": [[r.name, r.kind, *xy(r.geometry)] for r in p.itertuples()]}

    extras = cfg.get("search", {}).get("extras")
    if extras:
        module, func = extras.split(":")
        index.update(getattr(importlib.import_module(module), func)(area))
    L.info("search groups: %s", {k: len(v) for k, v in index.items()})
    write("search.json", index)


if __name__ == "__main__":
    main()
