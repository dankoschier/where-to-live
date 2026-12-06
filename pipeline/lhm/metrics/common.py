"""Helpers shared by the metric steps."""

from __future__ import annotations

import json

import geopandas as gpd
import pandas as pd

from ..util import INTERIM


def load_catchments() -> gpd.GeoDataFrame:
    return gpd.read_parquet(INTERIM / "catchments.parquet")


def points_in_catchments(points: gpd.GeoDataFrame, catchments: gpd.GeoDataFrame) -> pd.DataFrame:
    """One row per (point, catchment containing it); a point can fall in several overlapping catchments."""
    joined = gpd.sjoin(points, catchments[["id", "geometry"]], predicate="within", how="inner")
    return joined.drop(columns=["geometry", "index_right"])


def save_metric(df: pd.DataFrame, name: str, source: str, period: str) -> None:
    """Write a per-station metric table (must have an `id` column) plus its provenance."""
    assert "id" in df.columns
    df.to_parquet(INTERIM / f"metric_{name}.parquet", index=False)
    (INTERIM / f"metric_{name}.json").write_text(json.dumps({"source": source, "period": period}))
