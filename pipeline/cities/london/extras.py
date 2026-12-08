"""London-only outputs: the rail lines overlay, the schools layer, and extra search groups (new homes are cities.london.new_homes)."""

from __future__ import annotations

import json

import geopandas as gpd
import pandas as pd

from homemap.export import to_geojson, write
from homemap.search import text, xy
from homemap.util import CRS, INTERIM, WEB_DATA, WGS84, log

from cities.london.metrics.housing import load_postcodes

L = log("london.extras")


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
    g = gpd.GeoDataFrame(df, geometry=gpd.points_from_xy(df.x, df.y), crs=CRS)
    return g[g.within(london)].drop(columns=["x", "y"]).to_crs(WGS84)


def search_groups(london) -> dict:
    """Postcode districts and sectors, every London state school (with URN, phase and Ofsted label),
    and the new-build blocks on the map (with id, year finished, homes, whether built to rent and who built or lets it)."""
    pcs = postcode_areas(london)
    schools = gpd.read_parquet(INTERIM / "schools.parquet").to_crs(WGS84)
    homes = gpd.read_parquet(INTERIM / "new_homes.parquet").to_crs(WGS84)
    return {
        "homes": [
            [r.name, "New homes", *xy(r.geometry), r.id, None if pd.isna(r.year) else int(r.year), None if pd.isna(r.homes) else int(r.homes),
             bool(r.btr), r.developer if isinstance(r.developer, str) else None, r.dev_kind if isinstance(r.dev_kind, str) else None]
            for r in homes.itertuples()
        ],
        "postcodes": [[r.name, r.kind, *xy(r.geometry)] for r in pcs.itertuples()],
        "schools": [
            [r.name, "School", *xy(r.geometry), str(r.urn), text(r.phase), text(r.ofsted)]
            for r in schools.itertuples()
        ],
    }


def main():
    """Rail lines (simplified) and the schools that fall inside some station's walk."""
    lines = gpd.read_file(INTERIM / "lines.geojson")
    lines["geometry"] = lines.to_crs(CRS).simplify(15).to_crs(WGS84)
    write("lines.geojson", to_geojson(lines.to_crs(WGS84)))

    areas = json.loads((WEB_DATA / "areas.geojson").read_text())
    used = {u for f in areas["features"] for u in (f["properties"].get("school_urns") or [])}
    schools = gpd.read_parquet(INTERIM / "schools.parquet")
    schools = schools[schools["urn"].isin(used)]
    write("schools.geojson", to_geojson(schools.drop(columns=["pupils"])))
    L.info("schools on the map: %d", len(schools))


if __name__ == "__main__":
    main()
