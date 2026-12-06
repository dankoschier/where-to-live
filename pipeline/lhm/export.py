"""Join stations, catchments and metrics into the static files the web app loads."""

from __future__ import annotations

import json
from datetime import date

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from .util import INTERIM, WEB_DATA, WGS84, load_config, log

L = log("export")

METRICS = ["crime", "housing", "schools", "environment", "amenities", "commute", "character"]


def clean(v):
    """Make a value JSON friendly (NaN -> None, numpy -> python, rounded floats)."""
    if isinstance(v, np.ndarray):
        v = v.tolist()
    if isinstance(v, list):
        return [clean(x) for x in v]
    if isinstance(v, (np.bool_, bool)):
        return bool(v)
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (float, np.floating)):
        return None if not np.isfinite(v) else round(float(v), 4)
    if v is None or (not isinstance(v, (str, list, dict)) and pd.isna(v)):
        return None
    return v


def to_geojson(gdf: gpd.GeoDataFrame, precision: float = 1e-5) -> dict:
    gdf = gdf.to_crs(WGS84)
    feats = []
    for row in gdf.itertuples(index=False):
        geom = shapely.set_precision(row.geometry, precision)
        props = {k: clean(getattr(row, k)) for k in gdf.columns if k != "geometry"}
        feats.append({"type": "Feature", "properties": props, "geometry": shapely.geometry.mapping(geom)})
    return {"type": "FeatureCollection", "features": feats}


def write(name: str, obj) -> None:
    path = WEB_DATA / name
    # allow_nan=False: NaN is not valid JSON and would break the browser silently, so fail here instead
    path.write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False))
    L.info("wrote %s (%.1f MB)", path.name, path.stat().st_size / 1e6)


def main():
    cfg = load_config()
    stations = gpd.read_parquet(INTERIM / "stations.parquet").drop(columns=["entrances", "naptans"])
    catch = gpd.read_parquet(INTERIM / "catchments.parquet")
    stations = stations.merge(catch[["id", "area_km2"]], on="id")

    sources = {}
    for m in METRICS:
        path = INTERIM / f"metric_{m}.parquet"
        if not path.exists():
            L.warning("metric %s missing; run its step first", m)
            continue
        stations = stations.merge(pd.read_parquet(path), on="id", how="left")
        sources[m] = json.loads((INTERIM / f"metric_{m}.json").read_text())

    # the app keys catchments and stations by a short numeric id
    stations = stations.reset_index(drop=True)
    stations["naptan"] = stations["id"]
    stations["id"] = stations.index
    catch["id"] = catch["id"].map(dict(zip(stations["naptan"], stations["id"])))

    write("stations.geojson", to_geojson(stations))
    write("catchments.geojson", to_geojson(catch[["id", "geometry"]]))

    lines = gpd.read_file(INTERIM / "lines.geojson")
    lines["geometry"] = lines.to_crs(27700).simplify(15).to_crs(WGS84)
    write("lines.geojson", to_geojson(lines.to_crs(WGS84)))

    schools = gpd.read_parquet(INTERIM / "schools.parquet")
    used = set(u for urns in stations["school_urns"].dropna() for u in urns)
    schools = schools[schools["urn"].isin(used)]
    write("schools.geojson", to_geojson(schools.drop(columns=["pupils"])))

    dest_path = INTERIM / "destinations.json"
    write(
        "meta.json",
        {
            "generated": date.today().isoformat(),
            "walk_minutes": cfg["walk"]["minutes"],
            "sources": sources,
            "destinations": json.loads(dest_path.read_text()) if dest_path.exists() else {},
        },
    )


if __name__ == "__main__":
    main()
