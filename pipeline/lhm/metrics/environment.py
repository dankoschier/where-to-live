"""Green space (OSM) and air quality (LAEI 2022 modelled annual means, 20 m grid)."""

from __future__ import annotations

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from remotezip import RemoteZip

from ..util import INTERIM, RAW, log
from .common import load_catchments, save_metric

L = log("environment")

LAEI_URL = "https://data.london.gov.uk/download/2lg5g/d44/LAEI2022-Concentrations-Data-ASCII.zip"
POLLUTANTS = {"no2": "ASCII/LAEI2022_V1_NO2.asc", "pm25": "ASCII/LAEI2022_V1_PM25.asc"}


class Grid:
    """ESRI ASCII grid, cached as .npz after the first parse."""

    def __init__(self, name: str, member: str):
        cache = RAW / "laei" / f"{name}.npz"
        if not cache.exists():
            asc = RAW / "laei" / member
            if not asc.exists():
                L.info("extracting %s from LAEI zip", member)
                with RemoteZip(LAEI_URL) as z:
                    z.extract(member, RAW / "laei")
            with open(asc) as f:
                header = {}
                for _ in range(6):
                    k, v = f.readline().split()
                    header[k.lower()] = float(v)
                values = np.array(f.read().split(), dtype=np.float32)
            values = values.reshape(int(header["nrows"]), int(header["ncols"]))
            values[values == header.get("nodata_value", -9999)] = np.nan
            np.savez_compressed(cache, values=values, **{k: np.float64(v) for k, v in header.items()})
        d = np.load(cache)
        self.values = d["values"]
        self.x0, self.y0, self.cell = float(d["xllcorner"]), float(d["yllcorner"]), float(d["cellsize"])
        self.nrows = self.values.shape[0]

    def mean_within(self, poly) -> float:
        minx, miny, maxx, maxy = poly.bounds
        c0 = max(int((minx - self.x0) // self.cell), 0)
        c1 = min(int((maxx - self.x0) // self.cell) + 1, self.values.shape[1])
        # row 0 is the northern edge
        r0 = max(int(self.nrows - (maxy - self.y0) // self.cell) - 1, 0)
        r1 = min(int(self.nrows - (miny - self.y0) // self.cell) + 1, self.nrows)
        if c0 >= c1 or r0 >= r1:
            return np.nan
        cols, rows = np.meshgrid(np.arange(c0, c1), np.arange(r0, r1))
        xs = self.x0 + (cols + 0.5) * self.cell
        ys = self.y0 + (self.nrows - rows - 0.5) * self.cell
        inside = shapely.contains_xy(poly, xs, ys)
        vals = self.values[r0:r1, c0:c1][inside]
        return float(np.nanmean(vals)) if np.isfinite(vals).any() else np.nan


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
    catch = load_catchments()
    df = green_metrics(catch)
    L.info("green share: %s", df.green_share.describe().round(3).to_dict())
    for name, member in POLLUTANTS.items():
        grid = Grid(name, member)
        df[name] = [grid.mean_within(p) for p in catch.geometry]
        L.info("%s µg/m³: %s", name, df[name].describe().round(1).to_dict())
    save_metric(df, "environment", "OpenStreetMap (Geofabrik); GLA LAEI 2022 concentrations", "OSM current; LAEI 2022")


if __name__ == "__main__":
    main()
