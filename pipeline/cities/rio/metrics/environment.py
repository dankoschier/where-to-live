"""Green space near where people live (OpenStreetMap).

London measures green share over each walking catchment. A bairro can be mostly forest or massif
(Alto da Boa Vista, Grumari) or mostly streets, so here the base is the bairro's lived-in footprint
plus a short walk around it (BUFFER_M). Parks and forest just across the bairro line count too.
"""

from __future__ import annotations

import geopandas as gpd

from homemap.metrics.green import green_metrics
from homemap.util import INTERIM, log

from ..base import save_metric

L = log("environment")
BUFFER_M = 500  # about a 6-minute walk


def reach() -> gpd.GeoDataFrame:
    foot = gpd.read_parquet(INTERIM / "footprint.parquet")
    foot["geometry"] = foot.buffer(BUFFER_M)
    return foot[["id", "geometry"]]


def main() -> None:
    df = green_metrics(reach())
    save_metric(df, "environment", "OpenStreetMap", "current")
    L.info("green share: %s", df.green_share.describe().round(3).to_dict())


if __name__ == "__main__":
    main()
