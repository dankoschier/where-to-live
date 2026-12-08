"""Map positions for the schools of the school census, which lists addresses but no coordinates.

Used by `cities.rio.metrics.schools`, before it counts schools per bairro:
- Municipal schools: the city's schools layer (`schools.municipal_points`) has exact coordinates, keyed by the
  designation that starts each municipal school's census name. Trusted as they are.
- Other schools: the city's address locator (`schools.geocoder`) on the census street address. A match on the
  house number ("PointAddress", or "StreetAddress" when interpolated along the street) counts as exact and is kept
  within `NEAR_M` of the census bairro: the census often names a neighbouring or older, bigger bairro
  ("Jacarepaguá" for a school in Taquara). A match on the street alone ("StreetName") is approximate, since a long
  street crosses several bairros, and is kept only inside the census bairro.
- A school with a position belongs to the bairro its position is in; one without keeps its census bairro and
  appears in the bairro card without a dot.

The locator's answers are cached in RAW/geocode/schools.json, so a re-run only asks for new addresses.
"""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor

import geopandas as gpd
import pandas as pd

from homemap.util import CRS, RAW, WGS84, get_json, log

from .base import CFG, _layer_url, arcgis_layer

L = log("rio.school_points")
CACHE = RAW / "geocode" / "schools.json"
NEAR_M = 1500
EXACT = {"PointAddress", "StreetAddress"}
MIN_SCORE = 90


def geocode(address: str, bairro: str) -> dict | None:
    """Best candidate of the city's locator, in the project CRS, or None."""
    d = get_json(
        f"{_layer_url(CFG['schools']['geocoder'])}/findAddressCandidates",
        {"SingleLine": address, "Neighborhood": bairro, "City": "Rio de Janeiro", "outSR": CRS.split(":")[-1],
         "maxLocations": 1, "outFields": "Addr_type,Score", "f": "json"},
    )
    c = (d.get("candidates") or [None])[0]
    if not c:
        return None
    return {"x": c["location"]["x"], "y": c["location"]["y"], "type": c["attributes"]["Addr_type"], "score": c["attributes"]["Score"]}


def geocode_all(queries: list[tuple[str, str]]) -> dict[str, dict | None]:
    cache: dict[str, dict | None] = json.loads(CACHE.read_text()) if CACHE.exists() else {}
    todo = sorted({f"{a}|{b}" for a, b in queries} - cache.keys())
    if todo:
        L.info("geocoding %d addresses (%d cached)", len(todo), len(cache))
        # a few at a time: it's the city's public server
        with ThreadPoolExecutor(4) as pool:
            for i, (key, hit) in enumerate(zip(todo, pool.map(lambda k: geocode(*k.split("|", 1)), todo))):
                cache[key] = hit
                if i % 200 == 199:
                    L.info("  %d / %d", i + 1, len(todo))
        CACHE.parent.mkdir(parents=True, exist_ok=True)
        CACHE.write_text(json.dumps(cache, ensure_ascii=False))
    return cache


def locate(listed: pd.DataFrame, units: gpd.GeoDataFrame) -> pd.DataFrame:
    """inep, id (the bairro the position is in), lon, lat, located ("exact" or "street") for the schools placed."""
    names = units.set_index("id")["name"]

    sme = arcgis_layer(CFG["schools"]["municipal_points"], RAW / "sme" / "escolas.geojson").to_crs(CRS)
    sme = sme.dropna(subset=["designacao"]).assign(designation=lambda d: d["designacao"].astype(int)).drop_duplicates("designation")
    muni = listed.dropna(subset=["designation"]).merge(sme[["designation", "geometry"]], on="designation")
    muni = muni.assign(located="exact", source="city")
    L.info("municipal schools placed from the city's layer: %d of %d", len(muni), (listed["network"] == "municipal").sum())

    rest = listed[~listed["inep"].isin(muni["inep"])]
    hits = geocode_all(list(zip(rest["address"], rest["id"].map(names))))
    rows = []
    for r, h in zip(rest.itertuples(), (hits.get(f"{a}|{names[i]}") for a, i in zip(rest["address"], rest["id"]))):
        if h and h["score"] >= MIN_SCORE and (h["type"] in EXACT or h["type"] == "StreetName"):
            rows.append({"inep": r.inep, "id": r.id, "geometry": gpd.points_from_xy([h["x"]], [h["y"]])[0],
                         "located": "exact" if h["type"] in EXACT else "street", "source": "address"})
    pts = gpd.GeoDataFrame(pd.concat([muni[["inep", "id", "geometry", "located", "source"]], pd.DataFrame(rows)], ignore_index=True), geometry="geometry", crs=CRS)

    # how far each position is from the census bairro, and which bairro it is in
    census = gpd.GeoSeries(units.set_index("id").geometry.reindex(pts["id"]).values, crs=CRS)
    pts["off_m"] = census.distance(gpd.GeoSeries(pts.geometry.values, crs=CRS), align=False).values
    within = gpd.sjoin(pts[["geometry"]], units[["id", "geometry"]], predicate="within", how="left")
    pts["at"] = within[~within.index.duplicated()]["id"].reindex(pts.index)
    keep = pts["at"].notna() & (
        (pts["source"] == "city") | ((pts["located"] == "exact") & (pts["off_m"] <= NEAR_M)) | (pts["off_m"] == 0)
    )
    L.info("dropped %d positions too far from their census bairro", (~keep).sum())
    pts = pts[keep]
    L.info("%d schools sit in another bairro than the census gives", (pts["at"] != pts["id"]).sum())

    ll = pts.to_crs(WGS84).geometry
    return pd.DataFrame(
        {"inep": pts["inep"].values, "id": pts["at"].astype(int).values, "lon": ll.x.round(5).values, "lat": ll.y.round(5).values, "located": pts["located"].values}
    )
