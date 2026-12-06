"""Green space from OpenStreetMap: share of each area that is public green space, and the biggest park in reach."""

from __future__ import annotations

import geopandas as gpd
import pandas as pd
import shapely

from ..util import INTERIM, log
from .common import load_areas, save_metric

L = log("green")


def green_metrics(catch: gpd.GeoDataFrame) -> pd.DataFrame:
    green = gpd.read_parquet(INTERIM / "osm_green.parquet")
    dissolved = shapely.union_all(green.geometry.values)
    rows = []
    sidx = green.sindex
    for sid, poly in zip(catch["id"], catch.geometry):
        share = poly.intersection(dissolved).area / poly.area
        # the biggest named park that can be reached (by its total size, not just the part inside)
        cand = green.iloc[sidx.query(poly, predicate="intersects")]
        cand = cand[cand["name"].notna()]
        biggest = cand.loc[cand.area.idxmax()] if len(cand) else None
        rows.append(
            {
                "id": sid,
                "green_share": share,
                "biggest_park": biggest["name"] if biggest is not None else None,
                "biggest_park_ha": round(biggest.geometry.area / 1e4, 1) if biggest is not None else None,
            }
        )
    return pd.DataFrame(rows)


def main():
    """Standalone step (cities without their own environment step): writes metric_green."""
    df = green_metrics(load_areas())
    save_metric(df, "green", "OpenStreetMap (Geofabrik)", "current")
    L.info("green share: %s", df.green_share.describe().round(3).to_dict())


if __name__ == "__main__":
    main()
