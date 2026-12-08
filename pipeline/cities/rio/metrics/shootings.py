"""Shootings near where people live, from Fogo Cruzado's gunfire reports.

ISP's recorded crime (cities.rio.metrics.crime) counts what people report to the police. Where armed
groups control an area, residents rarely report and robbery is banned locally, so a favela like
Rocinha looks like the safest place in the city. Fogo Cruzado logs every shooting it can verify,
from residents, the press and the police (police operations, disputes between armed groups,
robberies), with a location.

For each census tract with residents, count the shootings within `radius_m` of it over the last
`months` full months, per year. A bairro's value is the resident-weighted mean: how many shootings
its average resident had within that distance of home. A favela inside a formal bairro counts for
the residents around it.

Access needs an approved Fogo Cruzado account: FOGO_CRUZADO_EMAIL and FOGO_CRUZADO_PASSWORD in the
environment. Only facts about each shooting are kept (place, date, police involvement, how many
people were shot), never details about the victims.
"""

from __future__ import annotations

import os
import time
from datetime import date, timedelta

import geopandas as gpd
import numpy as np
import pandas as pd
import requests
import shapely

from homemap.util import CRS, RAW, WGS84, log

from ..base import CFG, load_setores, load_units, save_metric
from ..raster import resident_mean

L = log("shootings")
PAGE = 100  # bigger pages time out on the server


def period(months: int, today: date | None = None) -> tuple[date, date]:
    """The last `months` full months before today's month."""
    today = today or date.today()
    end = date(today.year, today.month, 1) - timedelta(days=1)
    first = today.year * 12 + today.month - 1 - months
    return date(first // 12, first % 12 + 1, 1), end


def shooting(o: dict) -> dict:
    people = [v for v in o.get("victims") or [] if v.get("type") == "People"]
    return {
        "id": o["id"],
        "date": o["date"],
        "lat": float(o["latitude"]) if o.get("latitude") else np.nan,
        "lon": float(o["longitude"]) if o.get("longitude") else np.nan,
        "police": bool(o.get("policeAction")),
        "killed": sum(v.get("situation") == "Dead" for v in people),
        "wounded": sum(v.get("situation") == "Wounded" for v in people),
    }


def download(start: date, end: date) -> pd.DataFrame:
    cfg = CFG["shootings"]
    cache = RAW / "fogo_cruzado" / f"shootings_{start}_{end}.parquet"
    if cache.exists():
        return pd.read_parquet(cache)
    email, password = os.environ.get("FOGO_CRUZADO_EMAIL"), os.environ.get("FOGO_CRUZADO_PASSWORD")
    if not (email and password):
        raise SystemExit(
            "Shootings need a Fogo Cruzado account (https://api.fogocruzado.org.br/sign-up): "
            "set FOGO_CRUZADO_EMAIL and FOGO_CRUZADO_PASSWORD"
        )
    s = requests.Session()
    r = s.post(f"{cfg['api']}/auth/login", json={"email": email, "password": password}, timeout=60)
    r.raise_for_status()
    s.headers["Authorization"] = f"Bearer {r.json()['data']['accessToken']}"

    params = {"idState": cfg["state_id"], "idCities": cfg["city_id"], "initialdate": str(start), "finaldate": str(end), "take": PAGE, "order": "ASC"}
    rows, page = [], 1
    while True:
        for attempt in range(4):
            try:
                r = s.get(f"{cfg['api']}/occurrences", params={**params, "page": page}, timeout=120)
            except requests.ConnectionError:
                time.sleep(5 * (attempt + 1))
                continue
            if r.status_code == 429:  # 60 requests an hour
                wait = max(int(r.headers.get("x-ratelimit-reset", 0)) - time.time(), 60)
                L.warning("rate limited; waiting %.0f min", wait / 60)
                time.sleep(wait)
                continue
            r.raise_for_status()
            break
        else:
            raise RuntimeError(f"Fogo Cruzado: page {page} failed")
        j = r.json()
        rows += [shooting(o) for o in j["data"]]
        meta = j["pageMeta"]
        L.info("page %d of %d", page, meta["pageCount"])
        if not meta["hasNextPage"]:
            break
        page += 1

    df = pd.DataFrame(rows).drop_duplicates("id")
    assert len(df) == meta["itemCount"], f"got {len(df)} of {meta['itemCount']} shootings"
    df["date"] = pd.to_datetime(df["date"], utc=True)
    cache.parent.mkdir(parents=True, exist_ok=True)
    df.to_parquet(cache, index=False)
    return df


def near_counts(homes: gpd.GeoSeries, shots: gpd.GeoDataFrame, radius_m: float, columns: list[str]) -> pd.DataFrame:
    """Per home point: the number of shootings within radius_m, and the sums of `columns` over them."""
    home_i, shot_i = shapely.STRtree(shots.geometry.values).query(homes.values, predicate="dwithin", distance=radius_m)
    out = pd.DataFrame({"shootings": np.bincount(home_i, minlength=len(homes))}, index=homes.index)
    for c in columns:
        out[c] = np.bincount(home_i, weights=shots[c].to_numpy(float)[shot_i], minlength=len(homes))
    return out


def main() -> None:
    cfg = CFG["shootings"]
    start, end = period(cfg["months"])
    df = download(start, end)
    df = df.dropna(subset=["lat", "lon"])
    shots = gpd.GeoDataFrame(df, geometry=gpd.points_from_xy(df["lon"], df["lat"]), crs=WGS84).to_crs(CRS)
    shots["shot"] = shots["killed"] + shots["wounded"]
    L.info("%d shootings %s to %s, %d with police, %d people killed, %d wounded", len(shots), start, end, shots["police"].sum(), shots["killed"].sum(), shots["wounded"].sum())

    units, setores = load_units(), load_setores()
    setores = setores[setores["pop"] > 0]
    per_year = 12 / cfg["months"]
    near = near_counts(setores.geometry.representative_point(), shots, cfg["radius_m"], ["police", "shot"]) * per_year

    out = pd.DataFrame({k: resident_mean(setores, near[k]) for k in near.columns})
    out = out.rename(columns={"shootings": "shootings_per_year", "police": "shootings_police_per_year", "shot": "shootings_people_shot_per_year"}).round(2)
    inside = gpd.sjoin(shots[["geometry"]], units[["id", "geometry"]], predicate="within").groupby("id").size()
    out["shootings_in_bairro"] = inside.reindex(out.index, fill_value=0)
    df_out = units[["id"]].merge(out.reset_index(), on="id", how="left")
    save_metric(df_out, "shootings", "Fogo Cruzado (api.fogocruzado.org.br)", f"{start:%Y-%m} to {end:%Y-%m}")

    named = df_out.merge(units[["id", "name"]], on="id").sort_values("shootings_per_year")
    cols = ["name", "shootings_per_year", "shootings_police_per_year", "shootings_in_bairro"]
    L.info("fewest:\n%s", named.head(6)[cols].to_string(index=False))
    L.info("most:\n%s", named.tail(8)[cols].to_string(index=False))


if __name__ == "__main__":
    main()
