"""Everyday amenities from OpenStreetMap: shops, cafés, pubs, gyms, pharmacies, GPs."""

from __future__ import annotations

import geopandas as gpd
import numpy as np

from ..util import INTERIM, load_config, log
from .common import load_catchments, points_in_catchments, save_metric

L = log("amenities")


def main():
    weights = load_config()["amenities"]["weights"]
    pois = gpd.read_parquet(INTERIM / "osm_pois.parquet")
    catch = load_catchments()
    hits = points_in_catchments(pois, catch)
    counts = hits.groupby(["id", "category"]).size().unstack("category", fill_value=0)
    counts = counts.reindex(columns=list(weights), fill_value=0)
    df = catch[["id"]].merge(counts.add_prefix("n_"), left_on="id", right_index=True, how="left").fillna(0)
    weighted = sum(df[f"n_{cat}"] * w for cat, w in weights.items())
    df["amenity_index"] = np.log1p(weighted)
    for c in [c for c in df.columns if c.startswith("n_")]:
        df[c] = df[c].astype(int)
    save_metric(df, "amenities", "OpenStreetMap (Geofabrik)", "current")
    L.info("amenity index: %s", df.amenity_index.describe().round(2).to_dict())


if __name__ == "__main__":
    main()
