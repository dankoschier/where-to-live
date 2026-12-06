"""House prices from HM Land Registry Price Paid Data, located via OS Code-Point Open postcodes."""

from __future__ import annotations

import zipfile

import geopandas as gpd
import pandas as pd

from homemap.util import CRS, RAW, download, load_config, log
from homemap.metrics.common import load_catchments, points_in_catchments, save_metric

L = log("housing")

PPD_URL = "http://prod.publicdata.landregistry.gov.uk.s3-website-eu-west-1.amazonaws.com/pp-{year}.csv"
PPD_COLS = [
    "tid", "price", "date", "postcode", "type", "new_build", "tenure", "paon", "saon",
    "street", "locality", "town", "district", "county", "category", "status",
]
CODEPOINT_URL = "https://api.os.uk/downloads/v1/products/CodePointOpen/downloads?area=GB&format=CSV&redirect"
LONDON_POSTCODE_AREAS = {
    "e", "ec", "n", "nw", "se", "sw", "w", "wc", "br", "cr", "da", "en", "ha", "ig", "kt", "rm", "sm", "tw", "ub", "wd",
}


def load_sales(months: int) -> pd.DataFrame:
    end = pd.Timestamp.today()
    years = range(end.year - months // 12 - 1, end.year + 1)
    frames = []
    for y in years:
        path = download(PPD_URL.format(year=y), RAW / "landregistry" / f"pp-{y}.csv")
        df = pd.read_csv(path, header=None, names=PPD_COLS, usecols=["price", "date", "postcode", "type", "county", "category"])
        frames.append(df[(df.county == "GREATER LONDON") & (df.category == "A")])
    sales = pd.concat(frames, ignore_index=True)
    sales["date"] = pd.to_datetime(sales["date"])
    latest = sales["date"].max()
    sales = sales[sales["date"] > latest - pd.DateOffset(months=months)]
    L.info("%d London sales from %s to %s", len(sales), sales.date.min().date(), latest.date())
    return sales


def load_postcodes() -> pd.DataFrame:
    path = download(CODEPOINT_URL, RAW / "codepoint" / "codepo_gb.zip")
    frames = []
    with zipfile.ZipFile(path) as z:
        for name in z.namelist():
            stem = name.rsplit("/", 1)[-1].removesuffix(".csv").lower()
            if name.startswith("Data/CSV/") and stem in LONDON_POSTCODE_AREAS:
                frames.append(pd.read_csv(z.open(name), header=None, usecols=[0, 2, 3], names=["postcode", "x", "y"]))
    pc = pd.concat(frames, ignore_index=True)
    pc["key"] = pc["postcode"].str.replace(" ", "", regex=False)
    return pc[["key", "x", "y"]]


def main():
    cfg = load_config()["housing"]
    sales = load_sales(cfg["months"])
    pc = load_postcodes()
    sales["key"] = sales["postcode"].str.replace(" ", "", regex=False)
    sales = sales.merge(pc, on="key", how="inner")
    L.info("%d sales matched to postcode coordinates", len(sales))
    pts = gpd.GeoDataFrame(sales[["price", "type"]], geometry=gpd.points_from_xy(sales.x, sales.y), crs=CRS)

    catch = load_catchments()
    hits = points_in_catchments(pts, catch)
    hits["kind"] = hits["type"].map({"F": "flat", "D": "house", "S": "house", "T": "house"})
    all_ = hits.groupby("id")["price"].agg(price_all_median="median", price_all_n="size")
    by_kind = hits.dropna(subset=["kind"]).groupby(["id", "kind"])["price"].agg(["median", "size"]).unstack("kind")
    by_kind.columns = [f"price_{kind}_{'median' if stat == 'median' else 'n'}" for stat, kind in by_kind.columns]
    df = catch[["id"]].merge(all_, on="id", how="left").merge(by_kind, on="id", how="left")
    for c in [c for c in df.columns if c.endswith("_n")]:
        df[c] = df[c].fillna(0).astype(int)
    period = f"{sales.date.min():%Y-%m} to {sales.date.max():%Y-%m}"
    save_metric(df, "housing", "HM Land Registry Price Paid Data; OS Code-Point Open", period)
    L.info("median flat price: %s", df["price_flat_median"].describe().round(-3).to_dict())


if __name__ == "__main__":
    main()
