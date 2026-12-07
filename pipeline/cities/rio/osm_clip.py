"""Cut the city out of Geofabrik's south-east Brazil extract (runs before homemap.osm).

There is no ready-made extract that covers the whole municipality: BBBike's "RiodeJaneiro" stops at
43.58° W and misses Santa Cruz, Sepetiba and Guaratiba. So this downloads Geofabrik's sudeste file
once (~0.9 GB) and clips it with osmium-tool (`brew install osmium-tool`) to the bairros' bounding box
plus a margin. homemap.osm then finds the clipped file at the path `osm.pbf_url` names and skips its
own download.
"""

from __future__ import annotations

import shutil
import subprocess

import geopandas as gpd

from homemap.osm import PBF
from homemap.util import INTERIM, RAW, WGS84, log

from .base import CFG, fetch

L = log("osm_clip")
MARGIN_DEG = 0.03  # ~3 km, so routes and green space just over the city line are kept


def main() -> None:
    if PBF.exists():
        return
    if not shutil.which("osmium"):
        raise SystemExit("osmium-tool is needed to clip the OSM extract: brew install osmium-tool")
    src = fetch(CFG["osm"]["source_url"], RAW / "osm" / CFG["osm"]["source_url"].rsplit("/", 1)[-1])
    w, s, e, n = gpd.read_parquet(INTERIM / "bairros.parquet").to_crs(WGS84).total_bounds
    bbox = f"{w - MARGIN_DEG:.3f},{s - MARGIN_DEG:.3f},{e + MARGIN_DEG:.3f},{n + MARGIN_DEG:.3f}"
    L.info("clipping %s to %s", src.name, bbox)
    subprocess.run(
        ["osmium", "extract", "-b", bbox, "--strategy=complete_ways", "--overwrite", "-o", str(PBF), str(src)],
        check=True,
    )
    L.info("wrote %s (%.0f MB)", PBF.name, PBF.stat().st_size / 1e6)


if __name__ == "__main__":
    main()
