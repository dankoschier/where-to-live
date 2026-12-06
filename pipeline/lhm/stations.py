"""Fetch Tube, Overground, Elizabeth line and DLR stations from the TfL API.

Outputs:
  data/interim/stations.parquet  one row per (deduplicated) station, with entrance points
  data/interim/lines.geojson     line geometries with official colours
"""

from __future__ import annotations

import json
import re

import geopandas as gpd
import osmnx as ox
import pandas as pd
from shapely.geometry import MultiLineString, MultiPoint, Point

from .util import BNG, INTERIM, RAW, TFL_API, WGS84, get_json, load_config, log, tfl_params

L = log("stations")

STATION_TYPES = {"NaptanMetroStation", "NaptanRailStation"}
ENTRANCE_TYPES = {"NaptanMetroEntrance", "NaptanRailEntrance"}

LINE_COLOURS = {
    "bakerloo": "#B36305",
    "central": "#E32017",
    "circle": "#FFD300",
    "district": "#00782A",
    "hammersmith-city": "#F3A9BB",
    "jubilee": "#A0A5A9",
    "metropolitan": "#9B0056",
    "northern": "#000000",
    "piccadilly": "#003688",
    "victoria": "#0098D4",
    "waterloo-city": "#95CDBA",
    "elizabeth": "#6950A1",
    "dlr": "#00A4A7",
    "liberty": "#61686B",
    "lioness": "#FAA61A",
    "mildmay": "#0077AD",
    "suffragette": "#5BB972",
    "weaver": "#823A62",
    "windrush": "#ED1B00",
}

_SUFFIX = re.compile(r"\s*(Underground Station|Rail Station|DLR Station|-Underground)$")
_QUALIFIER = re.compile(r"\s*\(([^)]*line|Bakerloo|London)\)$", re.I)


def clean_name(name: str) -> str:
    """'Edgware Road (Circle Line) Underground Station' -> 'Edgware Road'."""
    return _QUALIFIER.sub("", _SUFFIX.sub("", name.strip()))


def _walk_children(sp: dict):
    for c in sp.get("children", []) or []:
        yield c
        yield from _walk_children(c)


def fetch_mode(mode: str) -> list[dict]:
    path = RAW / "tfl" / f"stoppoints_{mode}.json"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        L.info("fetching stop points for %s", mode)
        data = get_json(f"{TFL_API}/StopPoint/Mode/{mode}", tfl_params())
        path.write_text(json.dumps(data))
    return json.loads(path.read_text())["stopPoints"]


def greater_london() -> gpd.GeoDataFrame:
    path = RAW / "greater_london.parquet"
    if not path.exists():
        gdf = ox.geocode_to_gdf("Greater London, United Kingdom")[["geometry"]]
        gdf.to_parquet(path)
    return gpd.read_parquet(path)


def build_stations(modes: list[str]) -> gpd.GeoDataFrame:
    records: dict[str, dict] = {}
    for mode in modes:
        for sp in fetch_mode(mode):
            if sp["stopType"] not in STATION_TYPES:
                continue
            rec = records.setdefault(
                sp["naptanId"],
                {
                    "naptan": sp["naptanId"],
                    "raw_name": sp["commonName"],
                    "name": clean_name(sp["commonName"]),
                    "hub": sp.get("hubNaptanCode"),
                    "lat": sp["lat"],
                    "lon": sp["lon"],
                    "modes": set(),
                    "lines": set(),
                    "entrances": set(),
                },
            )
            for g in sp.get("lineModeGroups", []):
                if g["modeName"] in modes:
                    rec["modes"].add(g["modeName"])
                    rec["lines"].update(g["lineIdentifier"])
            for c in _walk_children(sp):
                if c["stopType"] in ENTRANCE_TYPES and c.get("lat"):
                    rec["entrances"].add((round(c["lon"], 6), round(c["lat"], 6)))
    df = pd.DataFrame(records.values())
    df = df[df["modes"].map(len) > 0].reset_index(drop=True)
    gdf = gpd.GeoDataFrame(df, geometry=gpd.points_from_xy(df.lon, df.lat), crs=WGS84).to_crs(BNG)
    L.info("%d station stop points before dedupe", len(gdf))
    return gdf


def dedupe(gdf: gpd.GeoDataFrame, max_dist: float) -> gpd.GeoDataFrame:
    """Merge interchange duplicates: same hub code, or same cleaned name within max_dist."""
    parent = list(range(len(gdf)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i, j):
        parent[find(i)] = find(j)

    by_hub: dict[str, int] = {}
    for i, hub in enumerate(gdf["hub"]):
        if isinstance(hub, str) and hub:
            if hub in by_hub:
                union(i, by_hub[hub])
            else:
                by_hub[hub] = i
    key = gdf["name"].str.lower().str.replace(r"[^a-z0-9]", "", regex=True)
    for _, idx in gdf.groupby(key).groups.items():
        idx = list(idx)
        for a in idx:
            for b in idx:
                if a < b and gdf.geometry[a].distance(gdf.geometry[b]) < max_dist:
                    union(a, b)

    gdf = gdf.assign(group=[find(i) for i in range(len(gdf))])
    mode_order = {"tube": 0, "elizabeth-line": 1, "overground": 2, "dlr": 3}
    rows = []
    for _, g in gdf.groupby("group"):
        g = g.assign(_o=g["modes"].map(lambda m: min(mode_order[x] for x in m))).sort_values("_o")
        names = g["name"].tolist()
        # prefer the shortest name among the members (e.g. "Stratford" over "Stratford International")
        name = min(names, key=len) if len(set(names)) > 1 and g["hub"].notna().all() else names[0]
        rows.append(
            {
                "id": g["naptan"].iloc[0],
                "name": name,
                "naptans": sorted(g["naptan"]),
                "modes": sorted(set().union(*g["modes"])),
                "lines": sorted(set().union(*g["lines"])),
                "entrances": sorted(set().union(*g["entrances"])),
                "geometry": MultiPoint(list(g.geometry)).centroid,
            }
        )
    out = gpd.GeoDataFrame(rows, crs=BNG)
    L.info("%d stations after dedupe", len(out))
    return out


def fetch_lines(modes: list[str]) -> gpd.GeoDataFrame:
    lines = get_json(f"{TFL_API}/Line/Mode/{','.join(modes)}", tfl_params())
    feats = []
    for line in lines:
        path = RAW / "tfl" / f"route_{line['id']}.json"
        if not path.exists():
            path.write_text(json.dumps(get_json(f"{TFL_API}/Line/{line['id']}/Route/Sequence/all", tfl_params())))
        seq = json.loads(path.read_text())
        parts = []
        for ls in seq["lineStrings"]:
            for coords in json.loads(ls):
                if len(coords) >= 2:
                    parts.append(coords)
        feats.append(
            {
                "id": line["id"],
                "name": line["name"],
                "mode": line["modeName"],
                "colour": LINE_COLOURS.get(line["id"], "#888888"),
                "geometry": MultiLineString(parts),
            }
        )
    return gpd.GeoDataFrame(feats, crs=WGS84)


def main():
    cfg = load_config()["stations"]
    gdf = dedupe(build_stations(cfg["modes"]), cfg["dedupe_distance_m"])
    if cfg["clip_to_greater_london"]:
        london = greater_london().to_crs(BNG).geometry.iloc[0]
        inside = gdf.within(london.buffer(200))
        L.info("dropping %d stations outside Greater London: %s", (~inside).sum(), ", ".join(gdf.loc[~inside, "name"]))
        gdf = gdf[inside].reset_index(drop=True)

    # keep entrances within 400 m of the station point; TfL occasionally has stray coordinates
    def near_entrances(row):
        pts = gpd.GeoSeries([Point(xy) for xy in row["entrances"]], crs=WGS84).to_crs(BNG)
        return [list(p.coords[0]) for p in pts if p.distance(row.geometry) < 400]

    gdf["entrances"] = [near_entrances(r) if r["entrances"] else [] for _, r in gdf.iterrows()]
    gdf.to_parquet(INTERIM / "stations.parquet")

    lines = fetch_lines(cfg["modes"])
    (INTERIM / "lines.geojson").write_text(lines.to_json())
    L.info("wrote %d stations, %d lines", len(gdf), len(lines))


if __name__ == "__main__":
    main()
