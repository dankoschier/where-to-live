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
- Schools are placed on the map first (`cities.rio.school_points`), and a school with a position counts for
  the bairro it is in, not the one its census entry names (often a neighbouring or older, bigger bairro).
- school_list.parquet: those schools one by one (tidied name, network, stages, IDEB, street address, position
  if any) for the bairro card and the map; `cities.rio.extras` publishes them.
"""

from __future__ import annotations

import re
import unicodedata
import zipfile

import geopandas as gpd
import numpy as np
import pandas as pd

from homemap.util import INTERIM, RAW, log

from ..base import CFG, fetch, load_units, save_metric
from ..school_points import locate

L = log("schools")
RIO_IBGE = 3304557
MIN_RATED = 2
STAGES = {"ai": "anos_iniciais", "af": "anos_finais"}
PUBLIC = {1, 2, 3}  # federal, state, municipal
PRIVATE = 4
NETWORK = {1: "federal", 2: "state", 3: "municipal", 4: "private"}
TAUGHT = ["IN_FUND_AI", "IN_FUND_AF", "IN_MED"]  # years 1-5, 6-9, secondary: what the factor counts

# The census spells names and addresses in capitals without accents ("0204010 EM FRANCISCO ALVES").
# Enough of the common words to read naturally; anything else is just title-cased.
ACCENTS = {
    w.lower().translate(str.maketrans("ÁÂÃÀÉÊÍÓÔÕÚÜÇáâãàéêíóôõúüç", "AAAAEEIOOOUUCaaaaeeiooouuc")): w
    for w in """Colégio Educação Educacional Educandário Espaço Infância Criança Crianças Aplicação Técnica Técnico
    Tecnológico Pedagógico Acadêmico Básico Ciências Saúde União Fundação Associação Comunitária Comunitário
    Núcleo Prática Música Língua Bíblico Evangélico Católica Católico Cristão Bilíngue Lúdico Mágico Príncipe
    Árvore Ação Construção Evolução Integração Formação Criação Coração Assunção Conceição Glória Paraíso Sabiá
    República Barão Alemã Francês Inglês Logosófico Dinâmica Cívico Irmã Tóquio Japão Família Mãe
    João José São Antônio Mário Mônica Gonçalves Araújo Maurício Guimarães Magalhães Sebastião Estácio Tomé
    Célia Leôncio Olegário Otávio Elísio Eusébio César Cesário Cândido Flávio Fábio Júlio Cláudio Emílio
    Inácio Cristóvão Getúlio Amélia Lúcia Júlia Vitória Patrícia Inês Hélio Sérgio Rogério Márcio Simões
    Simão Leão Romão Estêvão Petrópolis Niterói Jacarepaguá Gávea Méier Andaraí Irajá Inhaúma Tauá Maré
    Grajaú Brás Praça Avenida Misericórdia Sá Patrício Jerônimo Cecília Anísio Angélica Ângela Mercúrio Vitória México""".split()
}
NAME_ABBREV = {"ESC": "Escola", "COL": "Colégio", "JD": "Jardim", "INST": "Instituto", "PROF": "Professor", "PROFA": "Professora",
          "R": "Rua", "AV": "Avenida", "AV.": "Avenida", "PCA": "Praça", "ESTR": "Estrada", "TV": "Travessa", "LGO": "Largo",
          "LAD": "Ladeira", "D": "Dom", "DR": "Doutor", "GEN": "General", "STA": "Santa", "STO": "Santo"}
FIRST = {("EM", "municipal"): "Escola Municipal", ("CE", "state"): "Colégio Estadual", ("CE", "private"): "Centro Educacional"}
KEEP_UPPER = {"CIEP", "CPII", "CAP", "IURJ", "DNA", "UFRJ", "UERJ", "CEFET", "FAETEC", "IFRJ", "SESC", "SENAI", "SESI", "ISERJ", "ORT", "EEM", "CEI", "CE", "EM", "PH"}
SMALL = {"de", "da", "do", "das", "dos", "e", "a", "o", "em", "na", "no"}
ROMAN = re.compile(r"^(?=[IVX])X{0,3}(IX|IV|V?I{0,3})$")
COMPANY = {"LTDA", "LTDA-ME", "ME", "EPP", "EIRELI", "S/A"}
# regular endings that lost their accent: EDUCACAO, GUSMAO, SIMOES, GUIMARAES, PROVIDENCIA, INFANCIA, ROSARIO
ENDINGS = [("cao", "ção"), ("ao", "ão"), ("oes", "ões"), ("aes", "ães"), ("encia", "ência"), ("ancia", "ância"), ("ario", "ário")]


def _word(w: str) -> str:
    """One capitalised word, accents restored where the spelling is regular or known."""
    if w in KEEP_UPPER or ROMAN.match(w) or any(c.isdigit() for c in w) or not re.search(r"[AEIOU]", w):
        return w
    low = w.lower()
    if low in ACCENTS:
        return ACCENTS[low]
    for plain, accented in ENDINGS:
        if low.endswith(plain) and len(low) > len(plain) + 1:
            low = low[: -len(plain)] + accented
            break
    return low.capitalize()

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


def tidy(raw, network: str | None = None) -> str:
    """'0204010 EM PRESIDENTE ARTHUR DA COSTA E SILVA' -> 'Escola Municipal Presidente Arthur da Costa e Silva'."""
    text = re.sub(r"^\d+\s*(-\s*)?", "", str(raw).strip().upper())
    words = re.sub(r"\bN\.?\s?S(RA)?\.?(?=\s|$)", "NOSSA SENHORA", text).split()
    while len(words) > 1 and words[-1] in COMPANY:
        words.pop()
    out = []
    for i, w in enumerate(words):
        if i == 0 and (w, network) in FIRST:
            out.append(FIRST[(w, network)])
        elif w == "EDUC":
            out.append("Educacional" if out and out[-1] == "Centro" else "Educandário" if i == 0 else "Educ.")
        elif w == "INF":
            out.append("Infância" if out and out[-1] == "de" else "Infantil")
        elif w == "MARQUES" and i + 1 < len(words) and words[i + 1] == "DE":
            out.append("Marquês")
        elif w.rstrip(".") in NAME_ABBREV:
            out.append(NAME_ABBREV[w.rstrip(".")])
        elif 0 < i < len(words) - 1 and w.lower() in SMALL:
            out.append(w.lower())
        else:
            out.append("-".join(_word(p) for p in w.split("-")))
    return " ".join(out)


def stages(inf, ai, af, med) -> str:
    """'Nursery, years 1–9, secondary' from the census flags."""
    years = "years 1–9" if ai and af else "years 1–5" if ai else "years 6–9" if af else None
    s = ", ".join(p for p in ("nursery" if inf else None, years, "secondary" if med else None) if p)
    return s[:1].upper() + s[1:]


def school_list(schools: pd.DataFrame, idebs: dict[str, pd.DataFrame]) -> pd.DataFrame:
    s = schools[schools[TAUGHT].fillna(0).sum(axis=1) > 0].copy()
    for key, d in idebs.items():
        s = s.merge(d.rename(columns={"ideb": f"ideb_{key}"}).drop_duplicates("CO_ENTIDADE"), on="CO_ENTIDADE", how="left")
    s["network"] = s["TP_DEPENDENCIA"].map(NETWORK)
    s["name"] = [tidy(n, k) for n, k in zip(s["NO_ENTIDADE"], s["network"])]
    s["stages"] = [stages(*f) for f in s[["IN_INF", *TAUGHT]].fillna(0).astype(bool).itertuples(index=False)]
    number = s["NU_ENDERECO"].astype("string").str.strip()
    number = number.mask(number.str.fullmatch(r"(?i)(S\s*/?\s*N.*|0+|)"), pd.NA)
    street = s["DS_ENDERECO"].fillna("").map(tidy)
    s["address"] = [f"{st}, {n}" if isinstance(n, str) else st for st, n in zip(street, number)]
    s["inep"] = s["CO_ENTIDADE"].astype(int)
    # municipal schools' names start with the city's designation ("0204010 EM ..."), the key of its schools layer
    s["designation"] = pd.to_numeric(s["NO_ENTIDADE"].str.extract(r"^(\d{5,8})\b")[0], errors="coerce").astype("Int64")
    cols = ["id", "inep", "designation", "name", "network", "stages", "ideb_ai", "ideb_af", "address"]
    return s[cols].round({"ideb_ai": 1, "ideb_af": 1}).sort_values(["id", "name"]).reset_index(drop=True)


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
    cols = ["CO_MUNICIPIO", "NO_ENTIDADE", "CO_ENTIDADE", "TP_DEPENDENCIA", "TP_SITUACAO_FUNCIONAMENTO", "NO_BAIRRO", "DS_ENDERECO", "NU_ENDERECO",
            "IN_INF", "IN_FUND_AI", "IN_FUND_AF", "IN_MED", "QT_MAT_FUND_AI", "QT_MAT_FUND_AF"]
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
    idebs = {key: ideb(stage) for key, stage in STAGES.items()}
    # a school with a position counts for the bairro it is in
    where = locate(school_list(schools, idebs), units)
    schools["id"] = schools["CO_ENTIDADE"].map(where.set_index("inep")["id"]).fillna(schools["id"]).astype(int)
    for key, stage in STAGES.items():
        s = schools[schools["TP_DEPENDENCIA"].isin(PUBLIC)].merge(idebs[key], on="CO_ENTIDADE")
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
    # the bairros next door, whose schools the card and the map show too
    out["neighbours"] = pd.Series({b: sorted(set(near.get(b, [])) - {b}) for b in out.index})

    listed = school_list(schools, idebs).merge(where.drop(columns="id"), on="inep", how="left")
    listed.to_parquet(INTERIM / "school_list.parquet")
    L.info("placed on the map: %s of %d", listed["located"].value_counts().to_dict(), len(listed))
    L.info("not placed, by network: %s", listed[listed["located"].isna()]["network"].value_counts().to_dict())
    L.info("listed %d schools for the bairro cards, e.g. %s", len(listed), listed.sample(5, random_state=0)[["name", "address"]].values.tolist())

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
