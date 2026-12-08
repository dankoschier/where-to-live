"""Summer heat: land surface temperature where people live, from Landsat 8/9 (30 m thermal band).

Clear summer scenes (Dec–Mar, little cloud) come from Microsoft Planetary Computer's copy of USGS
Landsat Collection 2 Level-2. Cloud and cloud-shadow pixels are masked per scene, the per-pixel median
across scenes is taken, then averaged per census tract and per bairro weighted by residents.

Surface temperature is not air temperature (a sunlit roof reads far hotter than the air), but its
pattern across a city tracks how hot streets feel: dense, treeless areas far from the sea run hottest.
"""

from __future__ import annotations

import warnings
from datetime import date

import numpy as np
import pandas as pd
import planetary_computer
import pystac_client
import rasterio
from pyproj import Transformer
from rasterio.warp import transform_bounds
from rasterio.windows import from_bounds

from homemap.util import log

from ..base import CFG, CRS, RAW, load_setores, load_units, save_metric
from ..raster import Grid, resident_mean

L = log("heat")
CACHE = RAW / "landsat_lst_median.npz"
# Collection 2 Level-2 surface temperature scaling (Kelvin)
ST_SCALE, ST_OFFSET = 0.00341802, 149.0
# QA_PIXEL bits: 1 dilated cloud, 3 cloud, 4 cloud shadow
QA_BAD = (1 << 1) | (1 << 3) | (1 << 4)


def scenes(bbox_wgs84: list[float]) -> list:
    h = CFG["heat"]
    today = date.today()
    # the most recent full summer (Dec of last year to Mar of this year, or the one before)
    end_year = today.year if today.month > 3 else today.year - 1
    start, end = h["season"]
    window = f"{end_year - 1}-{start}/{end_year}-{end}"
    cat = pystac_client.Client.open(h["stac"], modifier=planetary_computer.sign_inplace)
    items = cat.search(
        collections=[h["collection"]],
        bbox=bbox_wgs84,
        datetime=window,
        query={"eo:cloud_cover": {"lt": h["max_cloud"]}, "platform": {"in": ["landsat-8", "landsat-9"]}},
    ).item_collection()
    L.info("%d scenes for %s: %s", len(items), window, [i.id for i in items])
    return list(items)


def median_lst(bounds: tuple[float, float, float, float], bbox_wgs84: list[float]) -> Grid:
    if not CACHE.exists():
        stack, transform, src_crs = [], None, None
        for item in scenes(bbox_wgs84):
            with rasterio.open(item.assets["lwir11"].href) as src:
                # USGS grids southern scenes in UTM *north* zones (negative northings), so convert the bounds
                win = from_bounds(*transform_bounds(CRS, src.crs, *bounds), transform=src.transform)
                win = win.round_offsets().round_lengths()
                st = src.read(1, window=win, boundless=True, fill_value=0).astype(np.float32)
                transform, src_crs = src.window_transform(win), src.crs
            with rasterio.open(item.assets["qa_pixel"].href) as src:
                qa = src.read(1, window=win, boundless=True, fill_value=1)
            c = st * ST_SCALE + ST_OFFSET - 273.15
            c[(st == 0) | ((qa & QA_BAD) != 0)] = np.nan
            L.info("%s: %.0f%% usable, median %.1f °C", item.id, 100 * np.isfinite(c).mean(), np.nanmedian(c))
            stack.append(c)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", RuntimeWarning)  # all-NaN pixels (sea, persistent cloud)
            med = np.nanmedian(np.stack(stack), axis=0)
        # same zone and scale, so only the origin needs converting to the city CRS
        x0, y1 = Transformer.from_crs(src_crs, CRS, always_xy=True).transform(transform.c, transform.f)
        np.savez_compressed(CACHE, values=med, x0=x0, y1=y1, cell=transform.a, n=len(stack))
    d = np.load(CACHE)
    return Grid(d["values"], float(d["x0"]), float(d["y1"]), float(d["cell"]))


def main() -> None:
    units, setores = load_units(), load_setores()
    bounds = tuple(setores.total_bounds)
    bbox = list(setores.to_crs("EPSG:4326").total_bounds)
    grid = median_lst(bounds, bbox)  # type: ignore[arg-type]
    per_tract = np.array([grid.mean_within(p) for p in setores.geometry])
    L.info("tracts with a value: %.1f%%", 100 * np.isfinite(per_tract).mean())
    df = pd.DataFrame({"heat_c": resident_mean(setores, per_tract)}).reset_index()
    df = units[["id"]].merge(df, on="id", how="left")
    save_metric(df, "heat", "USGS Landsat 8/9 Collection 2 surface temperature (Microsoft Planetary Computer)", "summer, clear scenes")
    named = df.merge(units[["id", "name"]], on="id").sort_values("heat_c")
    L.info("coolest:\n%s", named.head(6)[["name", "heat_c"]].round(1).to_string(index=False))
    L.info("hottest:\n%s", named.tail(6)[["name", "heat_c"]].round(1).to_string(index=False))


if __name__ == "__main__":
    main()
