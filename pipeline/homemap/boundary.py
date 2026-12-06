"""The city boundary (from OpenStreetMap via Nominatim), cached in data/<city>/raw/boundary.parquet."""

from __future__ import annotations

import geopandas as gpd

from .util import RAW, load_config


def boundary() -> gpd.GeoDataFrame:
    """One-row GeoDataFrame (WGS84) for the place named by `boundary` in the city config."""
    path = RAW / "boundary.parquet"
    if not path.exists():
        import osmnx as ox  # slow to import; only needed on the first run

        ox.geocode_to_gdf(load_config()["boundary"])[["geometry"]].to_parquet(path)
    return gpd.read_parquet(path)
