"""Join areas, their anchor points and metrics into the static files the web app loads.

Config (`export` in the city's config.yaml):
  areas:    interim parquet with id + polygon (e.g. London's catchments, Rio's bairros)
  points:   optional interim parquet with id + point geometry + descriptive columns (e.g. stations);
            without it, each area's label point is its pole of inaccessibility (polylabel)
  drop:     columns of `points` not to publish
  renumber: optional column name: keep the original id there and number areas 0..n-1 (short URL ids)
  metrics:  metric step names whose metric_<name>.parquet tables are joined by id

Writes web/public/data/<city>/areas.geojson (polygons; properties: id, name, lon, lat, tags, every metric column)
and meta.json (generated date, walk minutes, sources, destinations).
"""

from __future__ import annotations

import json
from datetime import date

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from .util import INTERIM, WEB_DATA, WGS84, load_config, log

L = log("export")


def clean(v, digits: int = 4):
    """Make a value JSON friendly (NaN -> None, numpy -> python, rounded floats)."""
    if isinstance(v, np.ndarray):
        v = v.tolist()
    if isinstance(v, list):
        return [clean(x, digits) for x in v]
    if isinstance(v, (np.bool_, bool)):
        return bool(v)
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, np.ndarray):  # a list column read back from parquet
        return [clean(x, digits) for x in v.tolist()]
    if isinstance(v, (float, np.floating)):
        return None if not np.isfinite(v) else round(float(v), digits)
    if v is None or (not isinstance(v, (str, list, dict)) and pd.isna(v)):
        return None
    return v


def to_geojson(gdf: gpd.GeoDataFrame, precision: float = 1e-5) -> dict:
    gdf = gdf.to_crs(WGS84)
    feats = []
    for row in gdf.itertuples(index=False):
        geom = shapely.set_precision(row.geometry, precision)
        # coordinates keep ~1 m precision; everything else 4 decimals
        props = {k: clean(getattr(row, k), 5 if k in ("lon", "lat") else 4) for k in gdf.columns if k != "geometry"}
        feats.append({"type": "Feature", "properties": props, "geometry": shapely.geometry.mapping(geom)})
    return {"type": "FeatureCollection", "features": feats}


def write(name: str, obj) -> None:
    path = WEB_DATA / name
    # allow_nan=False: NaN is not valid JSON and would break the browser silently, so fail here instead
    path.write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False))
    L.info("wrote %s (%.1f MB)", path.name, path.stat().st_size / 1e6)


def label_points(areas: gpd.GeoDataFrame) -> gpd.GeoSeries:
    """A point well inside each polygon (better than the centroid for odd shapes)."""
    return areas.geometry.apply(lambda g: shapely.polylabel(max(getattr(g, "geoms", [g]), key=lambda x: x.area), tolerance=10))


def main():
    cfg = load_config()
    ex = cfg["export"]
    areas = gpd.read_parquet(INTERIM / ex["areas"])

    if ex.get("points"):
        props = gpd.read_parquet(INTERIM / ex["points"]).drop(columns=ex.get("drop", []), errors="ignore")
        extra = [c for c in ("area_km2",) if c in areas.columns and c not in props.columns]
        props = props.merge(areas[["id", *extra]], on="id")
        pts = props.geometry
    else:
        props = areas.copy()
        if "area_km2" not in props.columns:
            props["area_km2"] = props.area / 1e6
        pts = label_points(areas)
    ll = gpd.GeoSeries(pts, crs=areas.crs).to_crs(WGS84)
    props = pd.DataFrame(props.drop(columns="geometry"))
    props["lon"], props["lat"] = ll.x.round(5).values, ll.y.round(5).values

    sources = {}
    for m in ex["metrics"]:
        path = INTERIM / f"metric_{m}.parquet"
        if not path.exists():
            L.warning("metric %s missing; run its step first", m)
            continue
        props = props.merge(pd.read_parquet(path), on="id", how="left")
        sources[m] = json.loads((INTERIM / f"metric_{m}.json").read_text())

    # optionally key areas by a short numeric id (it appears in shared URLs)
    props = props.reset_index(drop=True)
    if ex.get("renumber"):
        props[ex["renumber"]] = props["id"]
        props["id"] = props.index
        areas["id"] = areas["id"].map(dict(zip(props[ex["renumber"]], props["id"])))

    # polygons keep their own order (it decides which overlapping area is drawn first on ties)
    out = gpd.GeoDataFrame(areas[["id", "geometry"]].merge(props, on="id", how="inner"), geometry="geometry", crs=areas.crs)
    write("areas.geojson", to_geojson(out))

    dest_path = INTERIM / "destinations.json"
    write(
        "meta.json",
        {
            "generated": date.today().isoformat(),
            "walk_minutes": cfg.get("walk", {}).get("minutes"),
            "sources": sources,
            "destinations": json.loads(dest_path.read_text()) if dest_path.exists() else {},
        },
    )


if __name__ == "__main__":
    main()
