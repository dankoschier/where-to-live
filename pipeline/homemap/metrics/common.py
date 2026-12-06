"""Helpers shared by the metric steps."""

from __future__ import annotations

import json

import geopandas as gpd
import pandas as pd

from ..util import INTERIM, load_config


def load_areas() -> gpd.GeoDataFrame:
    """The city's areas (id + polygon in the city CRS): `export.areas` in the config, e.g. London's catchments."""
    return gpd.read_parquet(INTERIM / load_config()["export"]["areas"])


def points_in_areas(points: gpd.GeoDataFrame, areas: gpd.GeoDataFrame) -> pd.DataFrame:
    """One row per (point, area containing it); a point can fall in several areas when they overlap."""
    joined = gpd.sjoin(points, areas[["id", "geometry"]], predicate="within", how="inner")
    return joined.drop(columns=["geometry", "index_right"])


# London's names for the same helpers
load_catchments = load_areas
points_in_catchments = points_in_areas


def save_metric(df: pd.DataFrame, name: str, source: str, period: str) -> None:
    """Write a per-area metric table (must have an `id` column) plus its provenance."""
    assert "id" in df.columns
    df.to_parquet(INTERIM / f"metric_{name}.parquet", index=False)
    (INTERIM / f"metric_{name}.json").write_text(json.dumps({"source": source, "period": period}))
