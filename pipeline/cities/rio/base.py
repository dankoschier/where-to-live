"""Rio helpers on top of homemap: the city GIS (ArcGIS REST) and the per-tract tables.

`arcgis_layer`/`arcgis_table` are generic and could move into homemap if another city needs them.
"""

from __future__ import annotations

import subprocess
from pathlib import Path

import geopandas as gpd
import pandas as pd

from homemap.metrics.common import save_metric  # noqa: F401  (re-exported for the Rio steps)
from homemap.util import CITY_DIR, CRS, INTERIM, RAW, WGS84, download, get_json, load_config, log  # noqa: F401

CFG = load_config()


def _layer_url(path: str) -> str:
    return path if path.startswith("http") else f"{CFG['gis']}/{path}"


def _paged(path: str, params: dict, page_size: int) -> list[dict]:
    """All pages of an ArcGIS REST query, ordered by the layer's object id field."""
    url = _layer_url(path)
    oid = get_json(url, {"f": "json"}).get("objectIdField") or "objectid"
    out, offset = [], 0
    while True:
        page = get_json(f"{url}/query", {**params, "orderByFields": oid, "resultOffset": offset, "resultRecordCount": page_size})
        feats = page.get("features", [])
        out += feats
        log("arcgis").info("%s: %d from offset %d", path.split("/")[-3] if "/" in path else path, len(feats), offset)
        if not feats or (len(feats) < page_size and not page.get("exceededTransferLimit")):
            return out
        offset += len(feats)


def arcgis_layer(path: str, dest: Path, out_fields: str = "*", where: str = "1=1", simplify_m: float | None = None) -> gpd.GeoDataFrame:
    """All features of an ArcGIS REST layer, cached as GeoJSON (WGS84)."""
    if not dest.exists():
        params = {"where": where, "outFields": out_fields, "outSR": 4326, "f": "geojson"}
        if simplify_m:
            params["maxAllowableOffset"] = simplify_m / 111_000  # degrees, since outSR is 4326
        g = gpd.GeoDataFrame.from_features(_paged(path, params, 1000), crs=WGS84)
        dest.parent.mkdir(parents=True, exist_ok=True)
        g.to_file(dest, driver="GeoJSON")
    return gpd.read_file(dest)


def arcgis_table(path: str, dest: Path, where: str = "1=1", out_fields: str = "*") -> pd.DataFrame:
    """All rows of an ArcGIS REST table (attributes only), cached as parquet."""
    if not dest.exists():
        params = {"where": where, "outFields": out_fields, "returnGeometry": "false", "f": "json"}
        rows = [f["attributes"] for f in _paged(path, params, 2000)]
        dest.parent.mkdir(parents=True, exist_ok=True)
        pd.DataFrame(rows).to_parquet(dest, index=False)
    return pd.read_parquet(dest)


def fetch(url: str, dest: Path) -> Path:
    """download(), falling back to curl, which uses the macOS trust store.

    Some Brazilian government hosts (download.inep.gov.br) chain to ICP-Brasil roots that Python's
    certifi bundle lacks.
    """
    try:
        return download(url, dest)
    except Exception as e:  # noqa: BLE001
        if dest.exists():
            return dest
        log("fetch").info("requests failed (%s); retrying with curl", type(e).__name__)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".part")
        subprocess.run(["curl", "-sSfL", "--retry", "3", "-o", str(tmp), url], check=True)
        tmp.rename(dest)
        return dest


def load_units() -> gpd.GeoDataFrame:
    """Bairro polygons with their descriptive columns (name, zona, pop, footprint_km2…)."""
    units = gpd.read_parquet(INTERIM / "bairros.parquet")
    labels = pd.read_parquet(INTERIM / "labels.parquet").drop(columns="geometry")
    return units.merge(labels, on="id")


def load_setores() -> gpd.GeoDataFrame:
    return gpd.read_parquet(INTERIM / "setores.parquet")
