"""Flood and landslide susceptibility where people live.

- Flood: CPRM (Brazilian Geological Survey, 2017) susceptibility polygons, classes Alta/Média/Baixa.
- Landslide: GeoRio susceptibility map (raster, same classes), read from the city's map service as
  a 20 m image whose three legend colours are decoded back to classes.

For each census tract: the share of its area in each class. Per bairro: the resident-weighted mean,
read as "share of residents living in high-susceptibility areas" (residents assumed spread evenly
within a tract). The index for scoring counts high as 1 and medium as 0.5.
"""

from __future__ import annotations

import base64
import io
import warnings

import geopandas as gpd
import numpy as np
import pandas as pd
import rasterio
from rasterio.errors import NotGeoreferencedWarning

from homemap.util import get_json, log

from ..base import CFG, CRS, RAW, arcgis_layer, fetch, load_setores, load_units, save_metric
from ..raster import Grid, resident_mean

L = log("risk")
# the map service returns a plain PNG; its georeferencing comes from the bbox we asked for
warnings.filterwarnings("ignore", category=NotGeoreferencedWarning)
CELL = 20.0
LEVEL = {"Baixa": 0.0, "Média": 0.5, "Alta": 1.0}


def flood_shares(setores: gpd.GeoDataFrame) -> pd.DataFrame:
    f = arcgis_layer(CFG["risk"]["flood"], RAW / "flood_cprm.geojson", out_fields="fid,classe").to_crs(CRS)
    f["geometry"] = f.geometry.make_valid()
    f = f[f["classe"].isin(["Alta", "Média"])].dissolve(by="classe", as_index=False)
    parts = gpd.overlay(setores[["cd_setor", "geometry"]].reset_index(), f[["classe", "geometry"]], how="intersection", keep_geom_type=True)
    parts["a"] = parts.area
    share = parts.pivot_table(index="index", columns="classe", values="a", aggfunc="sum").reindex(setores.index).fillna(0)
    share = share.div(setores.area, axis=0).clip(upper=1)
    return pd.DataFrame({"high": share.get("Alta", 0.0), "medium": share.get("Média", 0.0)}, index=setores.index)


def landslide_grid() -> Grid:
    base = f"{CFG['gis']}/{CFG['risk']['landslide']}"
    info = get_json(f"{base}", {"f": "json"})["fullExtent"]
    x0, y0, x1, y1 = (round(info[k]) for k in ("xmin", "ymin", "xmax", "ymax"))
    w, h = int((x1 - x0) / CELL), int((y1 - y0) / CELL)
    x1, y1 = x0 + w * CELL, y0 + h * CELL
    png = fetch(
        f"{base}/export?bbox={x0},{y0},{x1},{y1}&bboxSR=31983&imageSR=31983&size={w},{h}"
        "&format=png32&transparent=true&f=image",
        RAW / "landslide_20m.png",
    )
    legend = get_json(f"{base}/legend", {"f": "json"})["layers"][0]["legend"]
    with rasterio.open(png) as src:
        rgba = src.read()  # bands, rows, cols
    classes = np.zeros(rgba.shape[1:], dtype=np.float32)  # transparent = outside the mapped slopes = 0
    for entry in legend:
        with rasterio.open(io.BytesIO(base64.b64decode(entry["imageData"]))) as sw:
            s = sw.read()
        colour = s[:3, s.shape[1] // 2, s.shape[2] // 2]
        mask = (rgba[0] == colour[0]) & (rgba[1] == colour[1]) & (rgba[2] == colour[2]) & (rgba[3] > 0)
        classes[mask] = LEVEL[entry["label"]]
        L.info("landslide %s: %.1f km²", entry["label"], mask.sum() * CELL * CELL / 1e6)
    return Grid(classes, float(x0), float(y1), CELL)


def main() -> None:
    units, setores = load_units(), load_setores()

    flood = flood_shares(setores)
    grid = landslide_grid()
    high = np.array([np.mean(v == 1.0) if (v := grid.window(p)).size else np.nan for p in setores.geometry])
    medium = np.array([np.mean(v == 0.5) if (v := grid.window(p)).size else np.nan for p in setores.geometry])

    df = pd.DataFrame(
        {
            "flood_high": resident_mean(setores, flood["high"]),
            "flood_medium": resident_mean(setores, flood["medium"]),
            "landslide_high": resident_mean(setores, high),
            "landslide_medium": resident_mean(setores, medium),
        }
    ).reset_index()
    df["hazard_index"] = df["flood_high"] + 0.5 * df["flood_medium"] + df["landslide_high"] + 0.5 * df["landslide_medium"]
    df = units[["id"]].merge(df, on="id", how="left")
    save_metric(
        df,
        "risk",
        "CPRM flood susceptibility (2017); GeoRio landslide susceptibility",
        "current designations",
    )
    named = df.merge(units[["id", "name"]], on="id").sort_values("hazard_index")
    cols = ["name", "flood_high", "landslide_high", "hazard_index"]
    L.info("most exposed:\n%s", named.tail(8)[cols].round(2).to_string(index=False))
    L.info("share of bairros with no high-risk exposure: %.2f", (named["hazard_index"] < 0.01).mean())


if __name__ == "__main__":
    main()
