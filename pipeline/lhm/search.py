"""Search index for the web app: neighbourhood names, postcode districts and sectors, and schools.

Stations are searched straight from stations.geojson, so they aren't repeated here.
Output: web/public/data/search.json with compact rows (name, kind, lon, lat[, extra]).
"""

from __future__ import annotations

import geopandas as gpd
import osmium
import pandas as pd
import shapely

from .export import write
from .metrics.housing import load_postcodes
from .osm import PBF, PBF_URL
from .stations import greater_london
from .util import BNG, INTERIM, WGS84, download, log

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


def postcode_areas(london) -> gpd.GeoDataFrame:
    """Centroids of postcode districts (E17) and sectors (E17 4) inside Greater London."""
    pc = load_postcodes()
    outward = pc["key"].str[:-3]
    sector = outward + " " + pc["key"].str[-3]
    frames = []
    for code, kind in ((outward, "Postcode district"), (sector, "Postcode sector")):
        c = pc.groupby(code)[["x", "y"]].mean().reset_index()
        c.columns = ["name", "x", "y"]
        c["kind"] = kind
        frames.append(c)
    df = pd.concat(frames, ignore_index=True)
    g = gpd.GeoDataFrame(df, geometry=gpd.points_from_xy(df.x, df.y), crs=BNG)
    return g[g.within(london)].drop(columns=["x", "y"]).to_crs(WGS84)


def main():
    download(PBF_URL, PBF)
    london = greater_london().to_crs(BNG).geometry.iloc[0].buffer(500)

    p = places()
    p = p[p.to_crs(BNG).within(london)]
    pcs = postcode_areas(london)
    schools = gpd.read_parquet(INTERIM / "schools.parquet").to_crs(WGS84)

    def text(v) -> str:
        return v if isinstance(v, str) else ""  # missing values arrive as NaN, which isn't valid JSON

    def xy(g):
        return [round(g.x, 5), round(g.y, 5)]

    index = {
        "places": [[r.name, r.kind, *xy(r.geometry)] for r in p.itertuples()],
        "postcodes": [[r.name, r.kind, *xy(r.geometry)] for r in pcs.itertuples()],
        "schools": [
            [r.name, "School", *xy(r.geometry), str(r.urn), text(r.phase), text(r.ofsted)]
            for r in schools.itertuples()
        ],
    }
    L.info("places: %d, postcodes: %d, schools: %d", len(index["places"]), len(index["postcodes"]), len(index["schools"]))
    write("search.json", index)


if __name__ == "__main__":
    main()
