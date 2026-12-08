"""North-up grids sampled per polygon, and resident-weighted averages from tracts to bairros.

Generic enough for the core package (London's environment.Grid does the same for ASCII grids).
"""

from __future__ import annotations

from dataclasses import dataclass

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely


@dataclass
class Grid:
    values: np.ndarray  # rows from north to south
    x0: float  # west edge
    y1: float  # north edge
    cell: float

    def window(self, poly) -> np.ndarray:
        """Values of the cells whose centres fall inside poly (NaN cells included)."""
        minx, miny, maxx, maxy = poly.bounds
        nrows, ncols = self.values.shape
        c0, c1 = max(int((minx - self.x0) // self.cell), 0), min(int((maxx - self.x0) // self.cell) + 1, ncols)
        r0, r1 = max(int((self.y1 - maxy) // self.cell), 0), min(int((self.y1 - miny) // self.cell) + 1, nrows)
        if c0 >= c1 or r0 >= r1:
            return np.empty(0, dtype=self.values.dtype)
        cols, rows = np.meshgrid(np.arange(c0, c1), np.arange(r0, r1))
        xs = self.x0 + (cols + 0.5) * self.cell
        ys = self.y1 - (rows + 0.5) * self.cell
        inside = shapely.contains_xy(poly, xs, ys)
        if not inside.any():  # polygon smaller than a cell: take the cell under its centre
            p = poly.representative_point()
            r, c = int((self.y1 - p.y) // self.cell), int((p.x - self.x0) // self.cell)
            return self.values[r : r + 1, c : c + 1].ravel() if 0 <= r < nrows and 0 <= c < ncols else np.empty(0)
        return self.values[r0:r1, c0:c1][inside]

    def mean_within(self, poly) -> float:
        v = self.window(poly)
        return float(np.nanmean(v)) if np.isfinite(v).any() else np.nan


def resident_mean(setores: gpd.GeoDataFrame, values: pd.Series | np.ndarray) -> pd.Series:
    """Per-bairro mean of a per-tract value, weighted by residents; tracts without a value drop out."""
    v = pd.Series(np.asarray(values, dtype=float), index=setores.index)
    w = setores["pop"].where(v.notna(), 0)
    num = (v.fillna(0) * w).groupby(setores["id"]).sum()
    den = w.groupby(setores["id"]).sum()
    return (num / den.where(den > 0)).rename_axis("id")
