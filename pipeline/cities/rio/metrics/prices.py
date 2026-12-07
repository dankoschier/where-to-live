"""Home prices per m² in each bairro: sales from the city's ITBI records, rents from a curated table.

ITBI (property transfer tax) is published per bairro and month as averages: number of sales, mean
built area and mean property value. Price per m² is total value over total area across the last
`months` months of residential sales. Rent has no complete open source; data/rent.csv holds the
bairros that published rent indexes cover, and the rest stay empty.
"""

from __future__ import annotations

import unicodedata
from datetime import date

import pandas as pd

from homemap.util import log

from ..base import CFG, CITY_DIR, RAW, load_units, save_metric, arcgis_table

L = log("prices")
MIN_SALES = 10  # below this, the bairro's price is left empty


def norm(name: str) -> str:
    s = unicodedata.normalize("NFD", str(name)).encode("ascii", "ignore").decode().lower().strip()
    return " ".join(s.split())


def sales(units: pd.DataFrame) -> tuple[pd.DataFrame, str]:
    months = CFG["prices"]["months"]
    t = arcgis_table(CFG["prices"]["itbi"], RAW / "itbi_bairro_mes.parquet", where="uso='RESIDENCIAL'")
    t["ym"] = t["ano_transação"] * 12 + t["mês_transação"] - 1
    last = int(t["ym"].max())
    t = t[t["ym"] > last - months]
    n = t["total_transações"]
    t = t.assign(value=n * t["média_valor_imóvel"], area=n * t["média_área_construída"], n=n)
    g = t.groupby(t["codbairro"].astype(int))[["value", "area", "n"]].sum()
    out = pd.DataFrame({"id": g.index, "buy_m2": (g["value"] / g["area"]).round(0), "buy_n": g["n"].astype(int)})
    out.loc[out["buy_n"] < MIN_SALES, "buy_m2"] = None
    unknown = set(out["id"]) - set(units["id"])
    if unknown:
        L.warning("ITBI bairro codes not in the bairro layer: %s", unknown)
    ym = lambda v: f"{v // 12}-{v % 12 + 1:02d}"  # noqa: E731
    return out, f"{ym(last - months + 1)} to {ym(last)}"


def rents(units: pd.DataFrame) -> tuple[pd.DataFrame, str]:
    r = pd.read_csv(CITY_DIR / "data" / "rent.csv")
    ids = {norm(n): i for n, i in zip(units["name"], units["id"])}
    r["id"] = r["bairro"].map(lambda n: ids.get(norm(n)))
    missing = r.loc[r["id"].isna(), "bairro"].tolist()
    assert not missing, f"rent.csv names not matching a bairro: {missing}"
    period = f"{r['period'].str[:7].min()} to {r['period'].str[-7:].max()}"
    return r[["id", "rent_m2"]].astype({"id": int}), period


def main() -> None:
    units = load_units()
    buy, buy_period = sales(units)
    rent, rent_period = rents(units)
    df = units[["id"]].merge(buy, on="id", how="left").merge(rent, on="id", how="left")
    save_metric(
        df,
        "prices",
        "Prefeitura do Rio ITBI transactions (sales); QuintoAndar/Imovelweb rent index (rents)",
        f"sales {buy_period}; rents {rent_period}",
    )
    named = df.merge(units[["id", "name"]], on="id")
    L.info("buy R$/m² for %d bairros; top:\n%s", named["buy_m2"].notna().sum(), named.nlargest(8, "buy_m2")[["name", "buy_m2", "buy_n"]].to_string(index=False))
    L.info("cheapest:\n%s", named.nsmallest(5, "buy_m2")[["name", "buy_m2", "buy_n"]].to_string(index=False))
    L.info("rent for %d bairros", named["rent_m2"].notna().sum())
    L.info("sale vs rent rank correlation: %.2f", named[["buy_m2", "rent_m2"]].corr(method="spearman").iloc[0, 1])


if __name__ == "__main__":
    main()
