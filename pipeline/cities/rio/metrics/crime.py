"""Recorded crime per 1,000 residents, from ISP-RJ's monthly counts per police precinct (CISP).

The city has 42 precincts and 167 bairros, so counts are only known per precinct. Each census tract
takes the rate of the precinct it lies in; a bairro's rate is the resident-weighted mean of its
tracts. A bairro split between precincts gets a blend of their rates.

Police records don't reflect crime where armed groups are in control: residents rarely report, and
robbery is banned locally (Rocinha's own precinct records 1/75 of the city's robbery rate). So
bairros where more than `crime.max_favela_share` of residents live in favela tracts (IBGE 2022) are
left unrated (`crime_unrated`) rather than ranked safest; Shootings covers them.
"""

from __future__ import annotations

import subprocess

import geopandas as gpd
import pandas as pd

from homemap.util import log

from ..base import CFG, CRS, RAW, fetch, load_setores, load_units, save_metric

L = log("crime")
RIO_IBGE = 3304557
VIOLENT = ["letalidade_violenta", "estupro"]
ROBBERY = ["roubo_transeunte", "roubo_celular", "roubo_em_coletivo", "roubo_residencia", "roubo_veiculo"]


def precincts() -> gpd.GeoDataFrame:
    shp = RAW / "cisp" / "CISP.shp"
    if not shp.exists():
        rar = fetch(CFG["crime"]["boundaries"], RAW / "cisp" / "CISPshp.rar")
        subprocess.run(["bsdtar", "-xf", str(rar), "-C", str(rar.parent)], check=True)  # macOS bsdtar reads RAR
    return gpd.read_file(shp).to_crs(CRS).rename(columns={"CISP": "cisp"})[["cisp", "geometry"]]


def counts() -> tuple[pd.DataFrame, str]:
    path = fetch(CFG["crime"]["monthly"], RAW / "isp_cisp_mensal.csv")
    d = pd.read_csv(path, sep=";", encoding="latin1")
    d = d[d["mcirc"] == RIO_IBGE]
    d["ym"] = d["ano"] * 12 + d["mes"] - 1
    last, months = int(d["ym"].max()), CFG["crime"]["months"]
    d = d[d["ym"] > last - months]
    weights = CFG["crime"]["weights"]
    per_year = 12 / months
    out = pd.DataFrame(
        {
            "weighted": d[list(weights)].fillna(0).mul(pd.Series(weights)).sum(axis=1),
            "total": d["registro_ocorrencias"].fillna(0),
            "violent": d[VIOLENT].fillna(0).sum(axis=1),
            "robbery": d[ROBBERY].fillna(0).sum(axis=1),
            "cisp": d["cisp"],
        }
    )
    out = out.groupby("cisp").sum() * per_year
    ym = lambda v: f"{v // 12}-{v % 12 + 1:02d}"  # noqa: E731
    return out.reset_index(), f"{ym(last - months + 1)} to {ym(last)}"


def main() -> None:
    units, setores = load_units(), load_setores()
    cisp = precincts()
    pts = setores[["cd_setor", "id", "pop"]].copy()
    pts = gpd.GeoDataFrame(pts, geometry=setores.representative_point(), crs=CRS)
    joined = gpd.sjoin(pts, cisp, predicate="within", how="left")
    # tracts whose point falls just outside every precinct (coastline differences): nearest precinct
    lost = joined["cisp"].isna()
    if lost.any():
        near = gpd.sjoin_nearest(pts[lost.values], cisp, how="left")
        joined.loc[lost, "cisp"] = near["cisp"].values
        L.info("%d tracts matched to the nearest precinct", lost.sum())
    joined = joined.drop_duplicates("cd_setor")

    c, period = counts()
    pop = joined.groupby("cisp")["pop"].sum().rename("cisp_pop")
    rates = c.merge(pop, left_on="cisp", right_index=True)
    missing = set(c["cisp"]) - set(rates["cisp"])
    assert not missing, f"precincts with counts but no residents: {missing}"
    for col in ("weighted", "total", "violent", "robbery"):
        rates[col] = rates[col] / rates["cisp_pop"] * 1000

    t = joined.merge(rates, on="cisp", how="left")
    w = t["pop"]
    agg = t[["weighted", "total", "violent", "robbery"]].mul(w, axis=0).groupby(t["id"]).sum().div(w.groupby(t["id"]).sum(), axis=0)
    df = agg.rename(columns=lambda k: f"crime_{k}_per_1k").reset_index()
    df["crime_precincts"] = t[t["pop"] > 0].groupby("id")["cisp"].nunique().reindex(df["id"]).values
    favela = (setores["pop"] * setores["favela"]).groupby(setores["id"]).sum() / setores.groupby("id")["pop"].sum()
    unrated = favela.reindex(df["id"]).fillna(0).to_numpy() > CFG["crime"]["max_favela_share"]
    df.loc[unrated, [c for c in df.columns if c.endswith("_per_1k")]] = float("nan")
    df["crime_unrated"] = unrated
    L.info("unrated (mostly favela): %d bairros", unrated.sum())
    df = units[["id"]].merge(df, on="id", how="left")
    save_metric(df, "crime", "ISP-RJ monthly records by police precinct (CISP)", period)

    named = df.merge(units[["id", "name"]], on="id").dropna(subset=["crime_weighted_per_1k"]).sort_values("crime_weighted_per_1k")
    cols = ["name", "crime_weighted_per_1k", "crime_violent_per_1k", "crime_robbery_per_1k"]
    L.info("safest:\n%s", named.head(6)[cols].round(1).to_string(index=False))
    L.info("least safe:\n%s", named.tail(6)[cols].round(1).to_string(index=False))


if __name__ == "__main__":
    main()
