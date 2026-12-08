"""Rio-only outputs: the rail/BRT lines overlay, the schools layer and their search entries, and each bairro's
schools for its card.

- schools.geojson: the ten international schools (always on the map) and every census school with a position
  (shown with its bairro): sid, name, net (intl, private, municipal, state, federal), bairro, approx.
- bairro_schools.json: per bairro, its census schools for the card list and their own cards.
"""

from __future__ import annotations

import re
import unicodedata
from functools import cache

import geopandas as gpd
import pandas as pd

from homemap.export import to_geojson, write
from homemap.search import text, xy
from homemap.util import CRS, INTERIM, WGS84, log

from .base import CFG

L = log("rio.extras")

MODE_LABEL = {"metro": "Metrô", "train": "SuperVia", "vlt": "VLT", "brt": "BRT"}


NET_LABEL = {"intl": "International school", "private": "Private school", "municipal": "Municipal school", "state": "State school", "federal": "Federal school"}
SAME_SCHOOL_M = 150


def international_schools() -> gpd.GeoDataFrame:
    s = gpd.read_parquet(INTERIM / "osm_schools.parquet")
    s = s[s["name"].isin(CFG["schools"]["international"])].drop_duplicates("name").copy()
    s["sid"] = [re.sub(r"[^a-z0-9]+", "-", n.lower()).strip("-") for n in s["name"]]
    return s[["sid", "name", "website", "geometry"]].to_crs(WGS84)


def _plain_words(text: str) -> set[str]:
    return set(re.findall(r"[a-z]+", unicodedata.normalize("NFD", text).encode("ascii", "ignore").decode().lower()))


@cache
def _generic() -> frozenset[str]:
    """Words that don't tell schools apart: kinds of school, the city, and bairro names ("British School Botafogo")."""
    bairros = pd.read_parquet(INTERIM / "labels.parquet")["name"]
    kinds = {"escola", "colegio", "school", "internacional", "international", "janeiro", "unidade", "curso", "centro", "educacional", "ensino", "instituto"}
    return frozenset(kinds | set().union(*map(_plain_words, bairros)))


def _words(name: str) -> set[str]:
    return {w for w in _plain_words(name) if len(w) >= 5 and w not in _generic()}


@cache
def census_schools() -> pd.DataFrame:
    """The listed census schools, with sid ("e" + INEP code). One that is also an international school (a shared
    distinctive word, and close by or in the same bairro) points to it instead of getting a second dot."""
    s = pd.read_parquet(INTERIM / "school_list.parquet")
    s["sid"] = "e" + s["inep"].astype(str)
    intl = international_schools().to_crs(CRS)
    units = gpd.read_parquet(INTERIM / "bairros.parquet")[["id", "geometry"]].to_crs(CRS)
    intl = gpd.sjoin(intl, units, predicate="within", how="left").drop(columns="index_right")
    for i, row in s.iterrows():
        words = _words(row["name"])
        here = gpd.points_from_xy([row["lon"]], [row["lat"]], crs=WGS84).to_crs(CRS)[0] if pd.notna(row["lon"]) else None
        for r in intl.itertuples():
            close = here is not None and r.geometry.distance(here) < SAME_SCHOOL_M
            if (close or r.id == row["id"]) and _words(r.name) & words:
                s.at[i, "sid"] = r.sid
                break
    s["intl"] = ~s["sid"].str.fullmatch(r"e\d+")
    L.info("census schools that are international schools: %s", s.loc[s["intl"], "name"].tolist())
    return s


def schools_layer() -> gpd.GeoDataFrame:
    units = gpd.read_parquet(INTERIM / "bairros.parquet")[["id", "geometry"]].to_crs(WGS84)
    intl = gpd.sjoin(international_schools(), units, predicate="within", how="left").rename(columns={"id": "bairro"})
    intl = intl.assign(net="intl", approx=False)
    s = census_schools()
    s = s[s["lon"].notna() & ~s["intl"]]
    pts = gpd.GeoDataFrame(
        {"sid": s["sid"], "name": s["name"], "net": s["network"], "bairro": s["id"], "approx": s["located"] == "street"},
        geometry=gpd.points_from_xy(s["lon"], s["lat"]), crs=WGS84,
    )
    return pd.concat([intl[["sid", "name", "net", "bairro", "approx", "website", "geometry"]], pts], ignore_index=True)


def search_groups(_area) -> dict:
    names = pd.read_parquet(INTERIM / "labels.parquet").set_index("id")["name"]
    rows = []
    for r in schools_layer().itertuples():
        where = f" · {names[int(r.bairro)]}" if pd.notna(r.bairro) else ""
        rows.append([r.name, "School", *xy(r.geometry), r.sid, text(r.website) if r.net == "intl" else None, f"{NET_LABEL[r.net]}{where}"])
    return {"schools": rows}


def lines() -> gpd.GeoDataFrame:
    g = gpd.read_file(INTERIM / "lines.geojson")
    # VLT relations also include the Santa Teresa tram (named routes); keep the numbered VLT lines
    g = g[(g["mode"] != "vlt") | g["name"].str.fullmatch(r"\d+")]
    # BRT: one feature per corridor network is enough for the overlay (many services share the lanes)
    brt = g[g["mode"] == "brt"]
    brt = brt[~brt["name"].str.contains("STPC|TIG", regex=True)]
    if len(brt):
        brt = brt.dissolve(by="mode", as_index=False, aggfunc={"colour": "first"})
        brt["name"] = "BRT"
    g = pd.concat([g[g["mode"] != "brt"], brt], ignore_index=True)
    g["label"] = [f"{MODE_LABEL[m]} {n}" if m in ("metro", "vlt") else (n if m == "brt" else f"SuperVia {n}") for m, n in zip(g["mode"], g["name"])]
    g = gpd.GeoDataFrame(g, geometry="geometry", crs=WGS84)
    g["geometry"] = g.to_crs(CRS).simplify(15).to_crs(WGS84).geometry
    g["id"] = range(len(g))
    return g[["id", "mode", "name", "label", "colour", "geometry"]]


def bairro_schools() -> dict[str, dict]:
    """{bairro id: {name, schools: [[name, network, stages, ideb years 1-5, ideb years 6-9, address, sid or None, approx], ...]}}.
    sid is set when the school has a dot (its own, or the international school it is)."""
    s = census_schools().copy()
    s["sid"] = s["sid"].where(s["lon"].notna() | s["intl"], None)
    s["approx"] = s["located"] == "street"
    cols = ["name", "network", "stages", "ideb_ai", "ideb_af", "address", "sid", "approx"]
    s = s[["id", *cols]].astype(object).where(s[["id", *cols]].notna(), None)
    names = pd.read_parquet(INTERIM / "labels.parquet").set_index("id")["name"]
    return {str(i): {"name": names[i], "schools": g[cols].values.tolist()} for i, g in s.groupby("id")}


def main() -> None:
    l = lines()
    write("lines.geojson", to_geojson(l))
    L.info("lines: %s", l["label"].tolist())
    s = schools_layer()
    write("schools.geojson", to_geojson(s))
    L.info("schools on the map: %s", s["net"].value_counts().to_dict())
    b = bairro_schools()
    write("bairro_schools.json", b)
    L.info("schools listed for %d bairros", len(b))


if __name__ == "__main__":
    main()
