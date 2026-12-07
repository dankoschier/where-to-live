"""Travel times from where people live to Centro, the nearest ocean beach and the nearest international school.

Two modes, computed with r5py (the R5 routing engine) on OpenStreetMap plus two GTFS feeds: the
city's buses and BRT (SMTR) and the approximate rail feed from cities.rio.rail_gtfs.
- transit: public transport or walking, whichever is faster, leaving at `transit.departure` on a
  weekday (median over the following half hour, so a lucky connection doesn't count)
- car: free-flow driving on OSM roads (no traffic), as for a taxi or ride-hail outside rush hour

Origins are where people live: census tracts with residents, merged into GRID_M cells per bairro
(resident-weighted centre). A bairro's time is the resident-weighted mean over its origins, so a big
bairro reads as what its average resident sees, not its geometric middle.
"""

from __future__ import annotations

import os
import re
import zipfile
from datetime import date, datetime, timedelta
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from homemap.osm import PBF
from homemap.util import CRS, INTERIM, RAW, WGS84, log

from .. import rail_gtfs
from ..base import CFG, fetch, load_setores, load_units, save_metric

L = log("travel")
GRID_M = 1000  # origins: resident-weighted centres of 1 km cells per bairro (~2 s each by transit)
MAX_MINUTES = 150
DEST_ID0 = 1_000_000
BEACH_SPACING_M = 400  # access points every 400 m along each beach
JAVA_21 = Path("/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home")


def departure(gtfs: Path) -> datetime:
    """A Tuesday the bus feed covers: next week's if it can, else the feed's last one."""
    with zipfile.ZipFile(gtfs) as z:
        cal = pd.read_csv(z.open("calendar.txt"), dtype=str)
    end = datetime.strptime(cal["end_date"].max(), "%Y%m%d").date()
    day = date.today() + timedelta(days=(1 - date.today().weekday()) % 7 or 7)
    if day > end:
        day = end - timedelta(days=(end.weekday() - 1) % 7)
    hh, mm = map(int, CFG["transit"]["departure"].split(":"))
    return datetime(day.year, day.month, day.day, hh, mm)


def origins() -> gpd.GeoDataFrame:
    s = load_setores()
    s = s[s["pop"] > 0]
    pts = s.geometry.representative_point()
    df = pd.DataFrame({"bairro": s["id"].values, "pop": s["pop"].values, "x": pts.x.values, "y": pts.y.values})
    df["cell"] = (df["x"] // GRID_M).astype(int).astype(str) + "_" + (df["y"] // GRID_M).astype(int).astype(str)
    df["wx"], df["wy"] = df["x"] * df["pop"], df["y"] * df["pop"]
    g = df.groupby(["bairro", "cell"]).agg(pop=("pop", "sum"), wx=("wx", "sum"), wy=("wy", "sum")).reset_index()
    g["id"] = np.arange(len(g))
    pts = gpd.points_from_xy(g["wx"] / g["pop"], g["wy"] / g["pop"], crs=CRS)
    return gpd.GeoDataFrame(g[["id", "bairro", "pop"]], geometry=pts, crs=CRS)


def destinations() -> gpd.GeoDataFrame:
    rows = []
    lat, lon = map(float, CFG["centre"]["location"].split(","))
    rows.append({"group": "centre", "name": CFG["centre"]["name"], "geometry": shapely.Point(lon, lat)})

    beaches = gpd.read_parquet(INTERIM / "osm_beaches.parquet")
    wanted = CFG["beaches"]
    b = beaches[beaches["name"].isin(wanted)].to_crs(CRS)
    missing = set(wanted) - set(b["name"])
    if missing:
        L.warning("beaches not found in OSM: %s", sorted(missing))
    for name, geom in zip(b["name"], b.geometry):
        ring = max(getattr(geom, "geoms", [geom]), key=lambda g: g.area).exterior
        for d in np.arange(0, ring.length, BEACH_SPACING_M):
            p = gpd.GeoSeries([ring.interpolate(d)], crs=CRS).to_crs(WGS84).iloc[0]
            rows.append({"group": "beach", "name": name, "geometry": p})

    schools = gpd.read_parquet(INTERIM / "osm_schools.parquet").to_crs(WGS84)
    wanted = CFG["schools"]["international"]
    found = schools[schools["name"].isin(wanted)].drop_duplicates("name")
    missing = set(wanted) - set(found["name"])
    if missing:
        L.warning("international schools not found in OSM: %s", sorted(missing))
    for name, geom in zip(found["name"], found.geometry):
        rows.append({"group": "intl", "name": name, "geometry": geom})

    d = gpd.GeoDataFrame(rows, crs=WGS84)
    # r5py reports 0 minutes when an origin and a destination share an id, so keep the ranges apart
    d["id"] = DEST_ID0 + np.arange(len(d))
    L.info("destinations: %s", d.groupby("group").size().to_dict())
    return d


def matrix(network, orig: gpd.GeoDataFrame, dest: gpd.GeoDataFrame, modes, when: datetime, cache: Path) -> pd.DataFrame:
    if cache.exists():
        return pd.read_parquet(cache)
    import r5py

    L.info("routing %d origins x %d destinations by %s", len(orig), len(dest), [m.name for m in modes])
    ttm = r5py.TravelTimeMatrix(
        network,
        origins=orig[["id", "geometry"]].to_crs(WGS84),
        destinations=dest[["id", "geometry"]],
        departure=when,
        departure_time_window=timedelta(minutes=30),
        transport_modes=modes,
        max_time=timedelta(minutes=MAX_MINUTES),
        snap_to_network=True,
    )
    df = pd.DataFrame(ttm)
    df.to_parquet(cache, index=False)
    return df


def per_bairro(ttm: pd.DataFrame, orig: gpd.GeoDataFrame, dest: gpd.GeoDataFrame, mode: str) -> pd.DataFrame:
    t = ttm.merge(dest[["id", "group", "name"]], left_on="to_id", right_on="id").drop(columns="id")
    # nearest destination of each group from each origin
    t = t.dropna(subset=["travel_time"]).sort_values("travel_time")
    best = t.groupby(["from_id", "group"]).first().reset_index()
    best = best.merge(orig[["id", "bairro", "pop"]], left_on="from_id", right_on="id")
    out = []
    for group, g in best.groupby("group"):
        w = g["pop"]
        minutes = (g["travel_time"] * w).groupby(g["bairro"]).sum() / w.groupby(g["bairro"]).sum()
        # the destination most residents reach first
        nearest = g.groupby(["bairro", "name"])["pop"].sum().reset_index().sort_values("pop").groupby("bairro").last()["name"]
        out.append(pd.DataFrame({f"{group}_{mode}_minutes": minutes.round(1), f"{group}_{mode}_to": nearest}))
    return pd.concat(out, axis=1).rename_axis("id").reset_index()


def main() -> None:
    if "JAVA_HOME" not in os.environ and JAVA_21.exists():
        os.environ["JAVA_HOME"] = str(JAVA_21)  # r5py needs Java 21 (brew install openjdk@21)
    import r5py

    smtr = fetch(CFG["transit"]["gtfs"], RAW / "gtfs" / "smtr.zip")
    if not rail_gtfs.OUT.exists():
        rail_gtfs.build()
    when = departure(smtr)
    L.info("departure %s", when.isoformat())
    orig, dest = origins(), destinations()
    L.info("%d origins (%s residents)", len(orig), f"{orig['pop'].sum():,}")
    network = r5py.TransportNetwork(PBF, [smtr, rail_gtfs.OUT])
    transit = matrix(network, orig, dest, [r5py.TransportMode.TRANSIT, r5py.TransportMode.WALK], when, INTERIM / "ttm_transit.parquet")
    car = matrix(network, orig, dest, [r5py.TransportMode.CAR], when, INTERIM / "ttm_car.parquet")

    units = load_units()
    df = units[["id"]].merge(per_bairro(transit, orig, dest, "transit"), on="id", how="left")
    df = df.merge(per_bairro(car, orig, dest, "car"), on="id", how="left")
    save_metric(
        df,
        "travel",
        "r5py on OpenStreetMap; SMTR bus/BRT GTFS; approximate Metrô, SuperVia and VLT timetable",
        f"weekday from {when:%H:%M}; car free-flow",
    )
    named = df.merge(units[["id", "name"]], on="id")
    for col in ("centre_transit_minutes", "beach_transit_minutes", "intl_transit_minutes", "centre_car_minutes"):
        s = named.sort_values(col)
        L.info("%s: best %s; worst %s", col, s.head(4)[["name", col]].values.tolist(), s.tail(4)[["name", col]].values.tolist())


if __name__ == "__main__":
    main()
