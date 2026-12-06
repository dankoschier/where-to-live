"""Street-level crime from data.police.uk for the last N months.

Reads only the Met and City of London CSVs out of the (1.7 GB) monthly archive with HTTP range requests.
"""

from __future__ import annotations

import geopandas as gpd
import pandas as pd
from remotezip import RemoteZip

from homemap.util import CRS, RAW, WGS84, get_json, load_config, log
from homemap.metrics.common import load_catchments, points_in_catchments, save_metric

L = log("crime")

CATEGORY_SLUGS = {
    "Anti-social behaviour": "anti-social-behaviour",
    "Bicycle theft": "bicycle-theft",
    "Burglary": "burglary",
    "Criminal damage and arson": "criminal-damage-arson",
    "Drugs": "drugs",
    "Other crime": "other-crime",
    "Other theft": "other-theft",
    "Possession of weapons": "possession-of-weapons",
    "Public order": "public-order",
    "Robbery": "robbery",
    "Shoplifting": "shoplifting",
    "Theft from the person": "theft-from-the-person",
    "Vehicle crime": "vehicle-crime",
    "Violence and sexual offences": "violent-crime",
}


def months_available(n: int) -> list[str]:
    dates = get_json("https://data.police.uk/api/crimes-street-dates")
    return sorted(d["date"] for d in dates)[-n:]


def fetch(months: list[str], forces: list[str]) -> pd.DataFrame:
    out_dir = RAW / "police"
    out_dir.mkdir(parents=True, exist_ok=True)
    wanted = {f"{m}/{m}-{f}-street.csv" for m in months for f in forces}
    missing = [w for w in wanted if not (out_dir / w).exists()]
    if missing:
        url = f"https://policeuk-data.s3.amazonaws.com/archive/{months[-1]}.zip"
        L.info("extracting %d files from %s", len(missing), url)
        with RemoteZip(url) as z:
            for name in missing:
                z.extract(name, out_dir)
    frames = [
        pd.read_csv(out_dir / w, usecols=["Month", "Longitude", "Latitude", "Crime type"]).dropna()
        for w in sorted(wanted)
    ]
    return pd.concat(frames, ignore_index=True)


def main():
    cfg = load_config()["crime"]
    months = months_available(cfg["months"])
    L.info("months %s to %s", months[0], months[-1])
    crimes = fetch(months, cfg["forces"])
    crimes["category"] = crimes["Crime type"].map(CATEGORY_SLUGS).fillna("other-crime")
    crimes["weight"] = crimes["category"].map(cfg["weights"]).fillna(1.0)
    pts = gpd.GeoDataFrame(
        crimes[["category", "weight"]],
        geometry=gpd.points_from_xy(crimes.Longitude, crimes.Latitude),
        crs=WGS84,
    ).to_crs(CRS)
    L.info("%d crimes", len(pts))

    catch = load_catchments()
    hits = points_in_catchments(pts, catch)
    per_year = 12 / len(months)
    agg = hits.groupby("id").agg(
        crime_weighted=("weight", "sum"),
        crime_count=("weight", "size"),
        crime_violent=("category", lambda s: (s == "violent-crime").sum()),
        crime_burglary=("category", lambda s: (s == "burglary").sum()),
    )
    df = catch[["id", "area_km2"]].merge(agg, on="id", how="left").fillna(0)
    for col in ["crime_weighted", "crime_count", "crime_violent", "crime_burglary"]:
        df[col + "_per_km2"] = df[col] * per_year / df["area_km2"]
    df = df[["id"] + [c for c in df.columns if c.endswith("_per_km2")]]
    save_metric(df, "crime", "data.police.uk street-level crime", f"{months[0]} to {months[-1]}")
    L.info("weighted crimes/km²/yr: %s", df["crime_weighted_per_km2"].describe().round(0).to_dict())


if __name__ == "__main__":
    main()
