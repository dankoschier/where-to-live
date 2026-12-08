"""Rio-only outputs: the rail/BRT lines overlay, the international schools layer and their search entries."""

from __future__ import annotations

import re

import geopandas as gpd
import pandas as pd

from homemap.export import to_geojson, write
from homemap.search import text, xy
from homemap.util import CRS, INTERIM, WGS84, log

from .base import CFG

L = log("rio.extras")

MODE_LABEL = {"metro": "Metrô", "train": "SuperVia", "vlt": "VLT", "brt": "BRT"}


def international_schools() -> gpd.GeoDataFrame:
    s = gpd.read_parquet(INTERIM / "osm_schools.parquet")
    s = s[s["name"].isin(CFG["schools"]["international"])].drop_duplicates("name").copy()
    s["sid"] = [re.sub(r"[^a-z0-9]+", "-", n.lower()).strip("-") for n in s["name"]]
    return s[["sid", "name", "website", "geometry"]].to_crs(WGS84)


def search_groups(_area) -> dict:
    return {"schools": [[r.name, "School", *xy(r.geometry), r.sid, text(r.website)] for r in international_schools().itertuples()]}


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


def main() -> None:
    l = lines()
    write("lines.geojson", to_geojson(l))
    L.info("lines: %s", l["label"].tolist())
    s = international_schools()
    write("schools.geojson", to_geojson(s))
    L.info("international schools: %d", len(s))


if __name__ == "__main__":
    main()
