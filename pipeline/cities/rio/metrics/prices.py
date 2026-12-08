"""Home prices per m² in each bairro: sales from the city's ITBI records, rents from a curated table.

ITBI (property transfer tax) is published per bairro and month as averages: number of sales, mean
built area and mean property value. Price per m² is total value over total area across the last
`months` months of residential sales. Rent has no complete open source; data/rent.csv holds the
bairros that published rent indexes cover. The rest get an estimate from their sale price: across the
bairros with both, log(rent) follows log(sale price) closely, so a straight-line fit on the logs
fills the gaps (`rent_estimated`). Bairros without a sale price stay empty.
"""

from __future__ import annotations

import unicodedata
from datetime import date

import numpy as np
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


def estimate_rents(df: pd.DataFrame) -> pd.DataFrame:
    """Fill rent_m2 from buy_m2 where only the sale price is known; returns a copy with rent_estimated."""
    both = df.dropna(subset=["buy_m2", "rent_m2"])
    x, y = np.log(both["buy_m2"].to_numpy(float)), np.log(both["rent_m2"].to_numpy(float))
    slope, intercept = np.polyfit(x, y, 1)
    # how far off it would have been for each published bairro, fitted without it
    miss = []
    for i in range(len(both)):
        keep = np.arange(len(both)) != i
        b, a = np.polyfit(x[keep], y[keep], 1)
        miss.append(abs(np.exp(a + b * x[i]) / np.exp(y[i]) - 1))
    L.info("rent = %.3f x sale^%.2f from %d bairros; leave-one-out error median %.0f%%, 80th pct %.0f%%", np.exp(intercept), slope, len(both), 100 * np.median(miss), 100 * np.percentile(miss, 80))
    out = df.copy()
    gap = out["rent_m2"].isna() & out["buy_m2"].notna()
    out["rent_estimated"] = gap
    out.loc[gap, "rent_m2"] = np.exp(intercept + slope * np.log(out.loc[gap, "buy_m2"].astype(float))).round(0)
    return out


def main() -> None:
    units = load_units()
    buy, buy_period = sales(units)
    rent, rent_period = rents(units)
    df = units[["id"]].merge(buy, on="id", how="left").merge(rent, on="id", how="left")
    df = estimate_rents(df)
    save_metric(
        df,
        "prices",
        "Prefeitura do Rio ITBI transactions (sales); QuintoAndar/Imovelweb rent index (rents; the rest estimated from sale prices)",
        f"sales {buy_period}; rents {rent_period}",
    )
    named = df.merge(units[["id", "name"]], on="id")
    L.info("buy R$/m² for %d bairros; top:\n%s", named["buy_m2"].notna().sum(), named.nlargest(8, "buy_m2")[["name", "buy_m2", "buy_n"]].to_string(index=False))
    L.info("cheapest:\n%s", named.nsmallest(5, "buy_m2")[["name", "buy_m2", "buy_n"]].to_string(index=False))
    L.info("rent for %d bairros, %d of them estimated", named["rent_m2"].notna().sum(), named["rent_estimated"].sum())
    est = named[named["rent_estimated"]]
    L.info("estimated rents, priciest:\n%s", est.nlargest(8, "rent_m2")[["name", "buy_m2", "rent_m2"]].to_string(index=False))


if __name__ == "__main__":
    main()
