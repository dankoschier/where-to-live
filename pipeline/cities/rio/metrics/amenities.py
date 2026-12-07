"""Everyday amenities (OpenStreetMap) per km² of where people live.

London counts amenities inside equal-sized walking catchments. Bairros range from 0.1 to 100+ km²,
so a raw count would mostly measure size; this divides the weighted count inside the lived-in
footprint (plus a short walk) by that area, and takes log(1 + density).
"""

from __future__ import annotations

import geopandas as gpd
import numpy as np

from homemap.metrics.common import points_in_areas
from homemap.util import INTERIM, load_config, log

from ..base import save_metric
from .environment import reach

L = log("amenities")


def main() -> None:
    weights = load_config()["amenities"]["weights"]
    pois = gpd.read_parquet(INTERIM / "osm_pois.parquet")
    areas = reach()
    hits = points_in_areas(pois, areas)
    counts = hits.groupby(["id", "category"]).size().unstack("category", fill_value=0).reindex(columns=list(weights), fill_value=0)
    df = areas[["id"]].merge(counts.add_prefix("n_"), left_on="id", right_index=True, how="left").fillna(0)
    km2 = areas.set_index("id").area.reindex(df["id"]).values / 1e6
    weighted = sum(df[f"n_{cat}"] * w for cat, w in weights.items())
    df["amenities_per_km2"] = weighted / km2
    df["amenity_index"] = np.log1p(df["amenities_per_km2"])
    for c in [c for c in df.columns if c.startswith("n_")]:
        df[c] = df[c].astype(int)
    save_metric(df, "amenities", "OpenStreetMap", "current")
    L.info("weighted amenities per km²: %s", df.amenities_per_km2.describe().round(1).to_dict())


if __name__ == "__main__":
    main()
