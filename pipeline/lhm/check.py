"""Sanity checks on the exported data: catchment sizes, missing metrics, top/bottom stations."""

from __future__ import annotations

import json
import sys

import pandas as pd

from .util import WEB_DATA

METRICS = {
    "crime_weighted_per_km2": "lower",
    "primary_ofsted": "higher",
    "secondary_a8": "higher",
    "price_flat_median": "lower",
    "green_share": "higher",
    "no2": "lower",
    "amenity_index": "higher",
    "commute_a_minutes": "lower",
    "commute_b_minutes": "lower",
    "centre_minutes": "lower",
    "character_index": "higher",
}


def main():
    fc = json.loads((WEB_DATA / "stations.geojson").read_text())
    df = pd.DataFrame([f["properties"] for f in fc["features"]])
    problems = []

    small, big = df[df.area_km2 < 1.5], df[df.area_km2 > 4.6]
    print(f"{len(df)} stations; catchment km² median {df.area_km2.median():.2f}")
    if len(small):
        print(f"  {len(small)} catchments under 1.5 km² (rivers, airports, the edge of London): "
              + ", ".join(f"{n} {a:.2f}" for n, a in small.sort_values("area_km2")[["name", "area_km2"]].values))
    if len(big):
        problems.append(f"{len(big)} catchments over the theoretical maximum: {', '.join(big.name)}")

    for col, better in METRICS.items():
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
