"""London character: how much a walk feels like established London rather than new development.

Three ingredients, each measured within the walking catchment:
- Age of the homes: share of dwellings built before 1945, and share built since 2000
  (VOA Council Tax stock of properties by build period, per LSOA, area-weighted into catchments).
- Conservation areas: share of the catchment's area that is designated (planning.data.gov.uk).
- Independent high street: share of cafés, restaurants, pubs and bars that carry no chain brand
  in OpenStreetMap.

The index (0-100) is the mean of the stations' percentile ranks on: pre-1945 share, post-2000 share
(reversed), conservation share and independent share, so the age of the homes counts for half.
"""

from __future__ import annotations

import zipfile
from datetime import date

import geopandas as gpd
import numpy as np
import pandas as pd

from homemap.util import CRS, INTERIM, RAW, WGS84, download, get_json, log
from homemap.metrics.common import load_catchments, points_in_catchments, save_metric

L = log("character")

DIR = RAW / "character"
CTSOP_PAGE = "https://www.gov.uk/api/content/government/statistics/council-tax-stock-of-properties-{year}"
LSOA_QUERY = "https://services1.arcgis.com/ESMARspQHYMw9BZ9/ArcGIS/rest/services/LSOA_2021_EW_BFE_V10_RUC/FeatureServer/3/query"
LONDON_BBOX = "-0.52,51.28,0.34,51.70"
CONSERVATION_URL = "https://files.planning.data.gov.uk/dataset/conservation-area.geojson"

PRE_1945 = ["bp_pre_1900", "bp_1900_1918", "bp_1919_1929", "bp_1930_1939"]
HIGH_STREET = ["cafe", "restaurant", "pub", "bar"]


def build_periods() -> tuple[pd.DataFrame, str]:
    """Dwellings per LSOA: total with a known build period, built before 1945, built since 2000."""
    for year in (date.today().year, date.today().year - 1):
        try:
            page = get_json(CTSOP_PAGE.format(year=year))
        except Exception:
            continue
        hits = [a for a in page["details"]["attachments"] if a["title"].startswith("CTSOP4.1") and a["url"].endswith(".zip")]
        if hits:
            path = download(hits[0]["url"], DIR / f"ctsop4_1_{year}.zip")
            break
    else:
        raise RuntimeError("no CTSOP 4.1 table found on GOV.UK")
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if n.lower().endswith(".csv"))
        df = pd.read_csv(z.open(name), dtype=str, encoding="utf-8-sig")
    df = df[(df["geography"] == "LSOA") & (df["band"] == "All")].copy()
    cols = [c for c in df.columns if c.startswith("bp_")]
    num = df[cols + ["all_properties"]].apply(pd.to_numeric, errors="coerce").fillna(0)
    post_2000 = [c for c in cols if c[3:7].isdigit() and int(c[3:7]) >= 2000]
    out = pd.DataFrame(
        {
            "LSOA21CD": df["ecode"],
            "known": num["all_properties"] - num.get("bp_unkw", 0),
            "pre1945": num[PRE_1945].sum(axis=1),
            "post2000": num[post_2000].sum(axis=1),
        }
    )
    return out, f"VOA Council Tax stock of properties {path.stem[-4:]}"


def lsoas() -> gpd.GeoDataFrame:
    path = DIR / "lsoa_london.geojson"
    if not path.exists():
        frames, offset = [], 0
        while True:
            page = get_json(
                LSOA_QUERY,
                {
                    "where": "1=1",
                    "geometry": LONDON_BBOX,
                    "geometryType": "esriGeometryEnvelope",
                    "inSR": 4326,
                    "spatialRel": "esriSpatialRelIntersects",
                    "outFields": "LSOA21CD",
                    "outSR": 4326,
                    "maxAllowableOffset": 0.00005,  # ~5 m: plenty for area weighting
                    "resultOffset": offset,
                    "resultRecordCount": 2000,
                    "f": "geojson",
                },
            )
            feats = page.get("features", [])
            if feats:
                frames.append(gpd.GeoDataFrame.from_features(feats, crs=WGS84))
            if len(feats) < 2000:
                break
            offset += 2000
        g = pd.concat(frames, ignore_index=True).drop_duplicates("LSOA21CD")
        DIR.mkdir(parents=True, exist_ok=True)
        g.to_file(path, driver="GeoJSON")
    return gpd.read_file(path).to_crs(CRS)


def home_ages(catch: gpd.GeoDataFrame) -> tuple[pd.DataFrame, str]:
    counts, source = build_periods()
    l = lsoas().merge(counts, on="LSOA21CD")
    l["lsoa_area"] = l.area
    parts = gpd.overlay(catch[["id", "geometry"]], l[["LSOA21CD", "lsoa_area", "known", "pre1945", "post2000", "geometry"]], how="intersection")
    w = parts.area / parts["lsoa_area"]  # share of each LSOA's homes assumed inside the walk
    sums = parts[["known", "pre1945", "post2000"]].mul(w, axis=0).groupby(parts["id"]).sum()
    out = pd.DataFrame(
        {
            "id": sums.index,
            "homes_n": sums["known"].round().values,
            "homes_pre1945": (sums["pre1945"] / sums["known"]).values,
            "homes_post2000": (sums["post2000"] / sums["known"]).values,
        }
    )
    L.info("matched %d LSOAs; pre-1945 share: %s", len(l), out.homes_pre1945.describe().round(2).to_dict())
    return out, source


def conservation(catch: gpd.GeoDataFrame) -> pd.DataFrame:
    path = download(CONSERVATION_URL, DIR / "conservation-area.geojson")
    ca = gpd.read_file(path).to_crs(CRS)
    bounds = catch.total_bounds
    ca = ca.cx[bounds[0] : bounds[2], bounds[1] : bounds[3]]
    union = ca.geometry.make_valid().union_all()
    share = catch.geometry.intersection(union).area / catch.geometry.area
    L.info("%d conservation areas near the catchments", len(ca))
    return pd.DataFrame({"id": catch["id"], "conservation_share": share.clip(0, 1).values})


def independents(catch: gpd.GeoDataFrame) -> pd.DataFrame:
    pois = gpd.read_parquet(INTERIM / "osm_pois.parquet")
    if "brand" not in pois.columns:
        raise RuntimeError("osm_pois.parquet has no brand column; rerun `make osm`")
    pois = pois[pois["category"].isin(HIGH_STREET)]
    hits = points_in_catchments(pois, catch)
    g = hits.groupby("id")
    out = pd.DataFrame({"independent_n": g.size(), "independent_share": g["brand"].apply(lambda b: b.isna().mean())}).reset_index()
    return catch[["id"]].merge(out, on="id", how="left")


def main():
    catch = load_catchments()
    ages, source = home_ages(catch)
    df = catch[["id"]].merge(ages, on="id", how="left").merge(conservation(catch), on="id").merge(independents(catch), on="id")

    # percentile ranks across stations, 1 = most "established London"; missing parts drop out of the mean
    parts = pd.DataFrame(
        {
            "old": df["homes_pre1945"].rank(pct=True),
            "not_new": (-df["homes_post2000"]).rank(pct=True),
            "conservation": df["conservation_share"].rank(pct=True),
            "independent": df["independent_share"].where(df["independent_n"] >= 5).rank(pct=True),
        }
    )
    df["character_index"] = (parts.mean(axis=1) * 100).round(1)
    save_metric(
        df,
        "character",
        f"{source}; planning.data.gov.uk conservation areas; OpenStreetMap brands",
        "homes by build period, current designations, current map",
    )
    L.info("character index: %s", df.character_index.describe().round(1).to_dict())


if __name__ == "__main__":
    main()
