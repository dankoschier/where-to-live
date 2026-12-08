"""Schools per bairro from INEP: public school results (IDEB) and how many private schools are near.

- The school census (Censo Escolar microdata) lists every active school with its network (public or
  private), stages and enrolment, and the bairro of its address, but no coordinates. Bairros are
  matched by name (accents, abbreviations and "(Jacarepaguá)"-style suffixes normalised).
- IDEB 2023 is published per school for the early years (1st–5th, mostly municipal schools) and
  the later years (6th–9th). The two stages sit on different scales, so each bairro's stage mean is
  expressed as standard deviations from the city's mean and the two are averaged into `ideb_z`.
  With fewer than MIN_RATED rated schools, schools in neighbouring bairros are pooled in.
- Private schools: those teaching fundamental or secondary years (not nursery-only), in the bairro
  or a neighbouring one, per km² of that group's lived-in area: roughly how many are within reach,
  without big bairros scoring high just for being big.
"""

from __future__ import annotations

import re
import unicodedata
import zipfile

import geopandas as gpd
import numpy as np
import pandas as pd

from homemap.util import RAW, log

from ..base import CFG, fetch, load_units, save_metric

L = log("schools")
RIO_IBGE = 3304557
MIN_RATED = 2
STAGES = {"ai": "anos_iniciais", "af": "anos_finais"}
PUBLIC = {1, 2, 3}  # federal, state, municipal
PRIVATE = 4

# school census bairro spellings that the normaliser can't map on its own
ALIASES = {
    "sao cristovao": "Imperial de São Cristóvão",
    "braz de pina": "Brás de Pina",
    "oswaldo cruz": "Osvaldo Cruz",
    "freguesia": "Freguesia (Jacarepaguá)",
    "freguesia ilha do governador": "Freguesia (Ilha)",
    "recreio": "Recreio dos Bandeirantes",
    "cavalcante": "Cavalcanti",
    "galeao ilha do governador": "Galeão",
    "ilha de paqueta": "Paquetá",
    "praia vermelha": "Urca",
    "praca maua": "Centro",
    "bairro de fatima": "Centro",
    "sulacap": "Jardim Sulacap",
    "vicente carvalho": "Vicente de Carvalho",
}
ABBREV = {"sta": "santa", "sto": "santo", "jd": "jardim", "jardim": "jardim", "v": "vila", "mal": "marechal", "mar": "marechal", "ric": "ricardo", "pres": "presidente", "eng": "engenho", "sen": "senador", "pe": "padre"}
SUFFIXES = re.compile(r"\s+(jacarepagua|ilha do governador|ilha do gov|bonsucesso|mare|zona oeste|rj)$")


def norm(s) -> str:
    s = unicodedata.normalize("NFD", str(s)).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    return " ".join(ABBREV.get(w, w) for w in s.split())


def bairro_matcher(units: pd.DataFrame):
    names = {norm(n): i for n, i in zip(units["name"], units["id"])}
    # an alias whose bairro isn't in the layer (renamed or merged) is skipped, not fatal
    aliases = {norm(k): names[norm(v)] for k, v in ALIASES.items() if norm(v) in names}

    def match(raw) -> float:
        n = norm(raw)
        for cand in (n, SUFFIXES.sub("", n)):
            if cand in names:
                return names[cand]
            if cand in aliases:
                return aliases[cand]
        return np.nan

    return match


def census(units: pd.DataFrame) -> pd.DataFrame:
    path = fetch(CFG["schools"]["censo"], RAW / "inep" / CFG["schools"]["censo"].rsplit("/", 1)[-1])
    cols = ["CO_MUNICIPIO", "NO_ENTIDADE", "CO_ENTIDADE", "TP_DEPENDENCIA", "TP_SITUACAO_FUNCIONAMENTO", "NO_BAIRRO", "IN_FUND_AI", "IN_FUND_AF", "IN_MED", "QT_MAT_FUND_AI", "QT_MAT_FUND_AF"]
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if re.search(r"microdados_ed_basica_\d{4}\.csv$", n))
        d = pd.read_csv(z.open(name), sep=";", encoding="latin1", usecols=cols, low_memory=False)
    d = d[(d["CO_MUNICIPIO"] == RIO_IBGE) & (d["TP_SITUACAO_FUNCIONAMENTO"] == 1)].copy()
    d["id"] = d["NO_BAIRRO"].map(bairro_matcher(units))
    L.info("%d active schools; %.1f%% matched to a bairro", len(d), 100 * d["id"].notna().mean())
    return d.dropna(subset=["id"]).astype({"id": int})


def ideb(stage: str) -> pd.DataFrame:
    url = CFG["schools"]["ideb"].format(stage=stage)
    path = fetch(url, RAW / "inep" / f"ideb_{stage}_escolas_2023.zip")
    with zipfile.ZipFile(path) as z:
        name = next(n for n in z.namelist() if n.endswith(".xlsx"))
        d = pd.read_excel(z.open(name), engine="calamine", header=9)
    d = d[d["CO_MUNICIPIO"] == RIO_IBGE]
    return pd.DataFrame({"CO_ENTIDADE": d["ID_ESCOLA"].astype(int), "ideb": pd.to_numeric(d["VL_OBSERVADO_2023"], errors="coerce")}).dropna()


def neighbours(units: gpd.GeoDataFrame) -> dict[int, list[int]]:
    g = units[["id", "geometry"]].copy()
    g["geometry"] = g.buffer(20)  # bairro lines from the city layer don't always touch exactly
    pairs = gpd.sjoin(g, g, predicate="intersects")
    return pairs.groupby("id_left")["id_right"].apply(list).to_dict()


def main() -> None:
    units = load_units()
    near = neighbours(units)
    schools = census(units)
    pop = units.set_index("id")["pop"]

    out = pd.DataFrame({"id": units["id"]}).set_index("id")
    zs = []
    for key, stage in STAGES.items():
        s = schools[schools["TP_DEPENDENCIA"].isin(PUBLIC)].merge(ideb(stage), on="CO_ENTIDADE")
        w = s[f"QT_MAT_FUND_{key.upper()}"].clip(lower=1)
        mean, sd = np.average(s["ideb"], weights=w), s["ideb"].std()
        vals, ns, fb = {}, {}, {}
        for bid in out.index:
            pool = s[s["id"] == bid]
            fallback = len(pool) < MIN_RATED
            if fallback:
                pool = s[s["id"].isin(near.get(bid, [bid]))]
            if len(pool):
                vals[bid] = np.average(pool["ideb"], weights=w.loc[pool.index])
                ns[bid], fb[bid] = len(pool), fallback
        out[f"ideb_{key}"] = pd.Series(vals).round(2)
        out[f"ideb_{key}_n"] = pd.Series(ns)
        out[f"ideb_{key}_fallback"] = pd.Series(fb)
        zs.append((out[f"ideb_{key}"] - mean) / sd)
        L.info("IDEB %s: %d rated public schools, city mean %.2f", stage, len(s), mean)
    out["ideb_z"] = pd.concat(zs, axis=1).mean(axis=1).round(3)

    priv = schools[(schools["TP_DEPENDENCIA"] == PRIVATE) & (schools[["IN_FUND_AI", "IN_FUND_AF", "IN_MED"]].fillna(0).sum(axis=1) > 0)]
    per_bairro = priv.groupby("id").size().reindex(out.index, fill_value=0)
    out["private_schools"] = per_bairro
    out["private_schools_near"] = [int(per_bairro.loc[near.get(b, [b])].sum()) for b in out.index]
    foot = units.set_index("id")["footprint_km2"].fillna(0)
    group_km2 = np.array([foot.loc[near.get(b, [b])].sum() for b in out.index])
    out["private_schools_per_km2"] = (out["private_schools_near"] / np.maximum(group_km2, 0.5)).round(2)

    df = out.reset_index()
    save_metric(df, "schools", "INEP Censo Escolar 2024 (schools); INEP IDEB 2023 by school", "IDEB 2023; schools 2024")
    named = df.merge(units[["id", "name"]], on="id").sort_values("ideb_z")
    L.info("public schools best: %s", named.tail(5)[["name", "ideb_ai", "ideb_af"]].values.tolist())
    L.info("public schools worst: %s", named.head(5)[["name", "ideb_ai", "ideb_af"]].values.tolist())
    p = named.sort_values("private_schools_per_km2")
    L.info("private schools per km², most: %s", p.tail(6)[["name", "private_schools_near", "private_schools_per_km2"]].values.tolist())
    L.info("private schools per km², fewest: %s", p.head(4)[["name", "private_schools_near", "private_schools_per_km2"]].values.tolist())


if __name__ == "__main__":
    main()
