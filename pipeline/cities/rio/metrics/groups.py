"""Factors made of several measures, so the app shows a few clear sliders instead of many.

Each measure becomes a percentile among the bairros that have it (100 = best), and a factor is the
weighted mean of its measures' percentiles over those the bairro has. Measures that depend on the
travel mode (beach, Centro and international school times) give one column per mode, which the app
picks from. The app ranks these scores again, and the bairro card still shows the measures.

Schools aren't combined: a family picks one kind, so the app switches between them. They are only
turned into percentiles here, so every school type ranks the same way round (higher = better).
"""

from __future__ import annotations

from functools import reduce

import pandas as pd

from homemap.util import INTERIM, log

from ..base import save_metric

L = log("groups")
MODES = ("transit", "car")
SOURCES = ("crime", "shootings", "schools", "environment", "amenities", "risk", "heat", "travel")

# factor -> {measure: (better, weight)}; "{mode}" gives one factor per travel mode
GROUPS: dict[str, dict[str, tuple[str, float]]] = {
    "safety": {"crime_weighted_per_1k": ("lower", 1), "shootings_per_year": ("lower", 1)},
    "outdoors_{mode}": {"beach_{mode}_minutes": ("lower", 1), "green_share": ("higher", 1)},
    "convenience_{mode}": {"amenity_index": ("higher", 1), "centre_{mode}_minutes": ("lower", 1)},
    "climate": {"heat_c": ("lower", 1), "hazard_index": ("lower", 1)},
    "schools_intl_{mode}": {"intl_{mode}_minutes": ("lower", 1)},
    "schools_private": {"private_schools_per_km2": ("higher", 1)},
    "schools_public": {"ideb_z": ("higher", 1)},
}


def percentile(s: pd.Series, better: str) -> pd.Series:
    """0-100 among the non-missing values, mid-rank for ties; 100 is the best."""
    s = pd.to_numeric(s, errors="coerce")
    p = (s.rank(method="average") - 1) / max(s.notna().sum() - 1, 1) * 100
    return p if better == "higher" else 100 - p


def combine(df: pd.DataFrame, parts: dict[str, tuple[str, float]]) -> pd.Series:
    num = pd.Series(0.0, index=df.index)
    den = pd.Series(0.0, index=df.index)
    for col, (better, w) in parts.items():
        p = percentile(df[col], better)
        num += p.fillna(0) * w
        den += p.notna() * w
    return (num / den.where(den > 0)).round(1)


def scores(df: pd.DataFrame) -> pd.DataFrame:
    out = df[["id"]].copy()
    for name, parts in GROUPS.items():
        for mode in MODES if "{mode}" in name else (None,):
            f = (lambda s: s.format(mode=mode)) if mode else (lambda s: s)
            out[f"{f(name)}_score"] = combine(df, {f(c): v for c, v in parts.items()})
    return out


def main() -> None:
    tables = [pd.read_parquet(INTERIM / f"metric_{m}.parquet") for m in SOURCES]
    df = reduce(lambda a, b: a.merge(b, on="id", how="outer"), tables)
    out = scores(df)
    save_metric(out, "groups", "percentiles of the measures above, averaged per factor", "as the measures")
    for c in [c for c in out.columns if c != "id"]:
        L.info("%s: %d bairros scored", c, out[c].notna().sum())


if __name__ == "__main__":
    main()
