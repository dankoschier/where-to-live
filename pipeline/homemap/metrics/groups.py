"""Factors made of several measures, so the app shows a few clear sliders instead of many.

Each measure becomes a percentile among the areas that have it (100 = best), and a factor is the weighted
mean of its measures' percentiles over those the area has. The app ranks these scores again, and the area
card still shows the measures. Config:

    groups:
      sources: [schools, environment]          # metric_<name>.parquet tables holding the measures
      factors:
        schools: {primary_ofsted: higher, secondary_a8: higher}
        outdoors: {green_share: higher, no2: [lower, 2]}      # [better, weight]; the weight defaults to 1

Each factor is written as <factor>_score.
"""

from __future__ import annotations

from functools import reduce

import pandas as pd

from ..util import INTERIM, load_config, log
from .common import save_metric

L = log("groups")


def percentile(s: pd.Series, better: str) -> pd.Series:
    """0-100 among the non-missing values, mid-rank for ties; 100 is the best."""
    s = pd.to_numeric(s, errors="coerce")
    p = (s.rank(method="average") - 1) / max(s.notna().sum() - 1, 1) * 100
    return p if better == "higher" else 100 - p


def combine(df: pd.DataFrame, parts: dict[str, str | list]) -> pd.Series:
    """Weighted mean of the measures' percentiles; null where the area has none of them."""
    num = pd.Series(0.0, index=df.index)
    den = pd.Series(0.0, index=df.index)
    for col, spec in parts.items():
        better, w = (spec, 1) if isinstance(spec, str) else (spec[0], spec[1])
        assert better in ("higher", "lower"), f"{col}: better must be higher or lower, not {better!r}"
        p = percentile(df[col], better)
        num += p.fillna(0) * w
        den += p.notna() * w
    return (num / den.where(den > 0)).round(1)


def scores(df: pd.DataFrame, factors: dict[str, dict]) -> pd.DataFrame:
    out = df[["id"]].copy()
    for name, parts in factors.items():
        out[f"{name}_score"] = combine(df, parts)
    return out


def main() -> None:
    cfg = load_config()["groups"]
    tables = [pd.read_parquet(INTERIM / f"metric_{m}.parquet") for m in cfg["sources"]]
    df = reduce(lambda a, b: a.merge(b, on="id", how="outer"), tables)
    out = scores(df, cfg["factors"])
    save_metric(out, "groups", "Combined from the measures above", "as the measures")
    for c in [c for c in out.columns if c != "id"]:
        L.info("%s: %d areas scored", c, out[c].notna().sum())


if __name__ == "__main__":
    main()
