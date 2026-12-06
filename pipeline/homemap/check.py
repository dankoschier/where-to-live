"""Sanity checks on the exported data: area sizes, missing metrics, best and worst areas per metric.

Config (`check`): `metrics` maps column -> "higher"/"lower" (which is better); `area_km2` is an
optional [min, max] range: smaller areas are listed, larger ones fail the check.
"""

from __future__ import annotations

import json
import sys

import pandas as pd

from .util import CITY, WEB_DATA, load_config


def main():
    cfg = load_config().get("check", {})
    fc = json.loads((WEB_DATA / "areas.geojson").read_text())
    df = pd.DataFrame([f["properties"] for f in fc["features"]])
    problems = []

    print(f"{CITY}: {len(df)} areas; km² median {df.area_km2.median():.2f}")
    if cfg.get("area_km2"):
        lo, hi = cfg["area_km2"]
        small, big = df[df.area_km2 < lo], df[df.area_km2 > hi]
        if len(small):
            print(f"  {len(small)} areas under {lo} km²: "
                  + ", ".join(f"{n} {a:.2f}" for n, a in small.sort_values("area_km2")[["name", "area_km2"]].values))
        if len(big):
            problems.append(f"{len(big)} areas over {hi} km²: {', '.join(big.name)}")

    for col, better in cfg.get("metrics", {}).items():
        if col not in df:
            problems.append(f"missing column {col}")
            continue
        missing = df[df[col].isna()]
        if len(missing):
            print(f"  {col}: no value for {', '.join(missing.name)}")
        best = df.sort_values(col, ascending=(better == "lower")).dropna(subset=[col])
        fmt = lambda r: f"{r['name']} ({r[col]:,.3g})"  # noqa: E731
        print(f"\n{col} ({better} is better)")
        print("  best:  " + ", ".join(fmt(r) for _, r in best.head(8).iterrows()))
        print("  worst: " + ", ".join(fmt(r) for _, r in best.tail(8).iloc[::-1].iterrows()))

    if problems:
        print("\nPROBLEMS:\n  " + "\n  ".join(problems))
        sys.exit(1)
    print("\nall checks passed")


if __name__ == "__main__":
    main()
