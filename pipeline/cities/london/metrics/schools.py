"""School quality: GIAS register + Ofsted (primary quality) + DfE KS4 Attainment 8 (secondary quality).

School-level KS2 results are only published on the Find and Compare Schools website, which does not
allow scripted downloads, so primary quality is based on the latest Ofsted inspection outcomes.
"""

from __future__ import annotations

import re
from datetime import date, timedelta

import geopandas as gpd
import numpy as np
import pandas as pd

from homemap.util import CRS, INTERIM, RAW, download, get_json, load_config, log
from homemap.metrics.common import load_catchments, points_in_catchments, save_metric

L = log("schools")

GIAS_URL = "https://ea-edubase-api-prod.azurewebsites.net/edubase/downloads/public/edubasealldata{d}.csv"
OFSTED_PAGE = "https://www.gov.uk/api/content/government/statistical-data-sets/monthly-management-information-ofsteds-school-inspections-outcomes"
KS4_URL = "https://explore-education-statistics.service.gov.uk/data-catalogue/data-set/bf138f04-daa2-4759-b950-937a17a4c675/csv"

REPORT_CARD_GRADES = {
    "Exceptional": 5,
    "Strong standard": 4,
    "Expected standard": 3,
    "Needs attention": 2,
    "Urgent improvement": 1,
}
REPORT_CARD_AREAS = [
    "Inclusion",
    "Curriculum and teaching",
    "Achievement",
    "Attendance and behaviour",
    "Personal development and wellbeing",
    "Leadership and governance",
]
OLD_GRADE_NAMES = {1: "Outstanding", 2: "Good", 3: "Requires improvement", 4: "Inadequate"}
# put old 1-4 grades (1 = best) on the report card's 1-5 scale
OLD_TO_NEW = ([1, 2, 3, 4], [4.5, 3.5, 2.0, 1.0])
# ungraded inspections confirm (or question) the previous grade; "Standards maintained" etc. don't say
# which grade, and most such schools were Good, so they are treated as roughly Good
UNGRADED = {
    "School remains Outstanding": (4.5, "Outstanding"),
    "School remains Good (Improving) - S5 Next": (3.75, "Good, improving"),
    "School remains Good": (3.5, "Good"),
    "Improved significantly": (4.0, "Improved significantly"),
    "Standards maintained": (3.5, "Standards maintained"),
    "School remains Good (Concerns) - S5 Next": (3.0, "Good, with concerns"),
    "Some aspects not as strong": (3.0, "Some aspects not as strong"),
}


def load_gias() -> pd.DataFrame:
    for back in range(10):
        d = (date.today() - timedelta(days=back)).strftime("%Y%m%d")
        path = RAW / "schools" / f"edubasealldata{d}.csv"
        try:
            download(GIAS_URL.format(d=d), path)
            break
        except Exception:
            continue
    else:
        raise RuntimeError("no GIAS extract found in the last 10 days")
    g = pd.read_csv(path, dtype=str, encoding="cp1252")
    g = g[
        g["EstablishmentStatus (name)"].str.startswith("Open")
        & (g["GOR (name)"] == "London")
        & g["EstablishmentTypeGroup (name)"].isin(["Local authority maintained schools", "Academies", "Free Schools"])
        & ~g["TypeOfEstablishment (name)"].str.contains("special|alternative|pupil referral", case=False)
        & g["Easting"].notna()
    ]
    phase = g["PhaseOfEducation (name)"]
    g = g.assign(
        is_primary=phase.isin(["Primary", "Middle deemed primary", "All-through"]),
        is_secondary=phase.isin(["Secondary", "Middle deemed secondary", "All-through"]),
        pupils=pd.to_numeric(g["NumberOfPupils"], errors="coerce").fillna(200),
        selective=g["AdmissionsPolicy (name)"] == "Selective",
        faith=g["ReligiousCharacter (name)"].where(~g["ReligiousCharacter (name)"].isin(["Does not apply", "None"])),
    )
    g = g[g.is_primary | g.is_secondary]
    return g.rename(columns={"URN": "urn", "EstablishmentName": "name", "PhaseOfEducation (name)": "phase"})[
        ["urn", "name", "phase", "is_primary", "is_secondary", "pupils", "selective", "faith", "Easting", "Northing"]
    ]


def load_ofsted() -> pd.DataFrame:
    page = get_json(OFSTED_PAGE)

    def as_at(title: str):
        m = re.search(r"as at (\d{1,2} \w+ \d{4})", title)
        return pd.to_datetime(m.group(1), format="mixed") if m else pd.NaT

    candidates = [
        a
        for a in page["details"]["attachments"]
        if "state-funded schools - latest inspections" in a["title"] and a["url"].endswith(".csv") and pd.notna(as_at(a["title"]))
    ]
    latest = max(candidates, key=lambda a: as_at(a["title"]))
    L.info("Ofsted: %s", latest["title"])
    o = pd.read_csv(download(latest["url"], RAW / "schools" / latest["url"].rsplit("/", 1)[-1]), dtype=str)

    new = o[REPORT_CARD_AREAS].apply(lambda c: c.map(REPORT_CARD_GRADES)).mean(axis=1)
    old_overall = pd.to_numeric(o["Latest OEIF overall effectiveness"], errors="coerce")
    old_parts = o[
        [
            "Latest OEIF quality of education",
            "Latest OEIF behaviour and attitudes",
            "Latest OEIF personal development",
            "Latest OEIF effectiveness of leadership and management",
        ]
    ].apply(pd.to_numeric, errors="coerce").mean(axis=1)
    old = old_overall.fillna(old_parts)
    ungraded = o["Ungraded inspection overall outcome"].map(lambda v: UNGRADED.get(v, (np.nan, None))[0])
    score = new.fillna(pd.Series(np.interp(old, *OLD_TO_NEW), index=o.index).where(old.notna())).fillna(ungraded)

    def label(i):
        if pd.notna(new[i]):
            return f"Report card {o.at[i, 'Publication date'][-4:]}: achievement {o.at[i, 'Achievement'].lower()}"
        if pd.notna(old_overall[i]):
            year = str(o.at[i, "Publication date of latest OEIF graded inspection"])[-4:]
            return f"{OLD_GRADE_NAMES[int(old_overall[i])]} ({year})"
        outcome = UNGRADED.get(o.at[i, "Ungraded inspection overall outcome"])
        if outcome:
            return f"{outcome[1]} (ungraded, {str(o.at[i, 'Date of latest ungraded inspection'])[-4:]})"
        return None

    return pd.DataFrame({"urn": o["URN"], "ofsted_score": score, "ofsted": [label(i) for i in o.index]})


def load_ks4() -> pd.DataFrame:
    path = download(KS4_URL, RAW / "schools" / "ks4_institution_performance.csv")
    k = pd.read_csv(
        path,
        dtype=str,
        usecols=["time_period", "geographic_level", "school_urn", "breakdown_topic", "attainment8_average", "engmath_95_percent"],
    )
    k = k[(k.geographic_level == "School") & (k.breakdown_topic == "Total")]
    year = k.time_period.max()
    k = k[k.time_period == year]
    L.info("KS4 year %s: %d schools", year, len(k))
    return pd.DataFrame(
        {
            "urn": k.school_urn,
            "a8": pd.to_numeric(k.attainment8_average, errors="coerce"),
            "em95": pd.to_numeric(k.engmath_95_percent, errors="coerce"),
        }
    ), f"{year[:4]}/{year[4:]}"


def weighted(df: pd.DataFrame, col: str) -> float:
    d = df.dropna(subset=[col])
    return float(np.average(d[col], weights=d["pupils"])) if len(d) else np.nan


def main():
    cfg = load_config()["schools"]
    ks4, ks4_year = load_ks4()
    schools = load_gias().merge(load_ofsted(), on="urn", how="left").merge(ks4, on="urn", how="left")
    schools = gpd.GeoDataFrame(
        schools,
        geometry=gpd.points_from_xy(schools.Easting.astype(float), schools.Northing.astype(float)),
        crs=CRS,
    ).drop(columns=["Easting", "Northing"])
    L.info("%d London state mainstream schools (%d with Ofsted score, %d with A8)",
           len(schools), schools.ofsted_score.notna().sum(), schools.a8.notna().sum())
    schools.to_parquet(INTERIM / "schools.parquet")

    catch = load_catchments()
    stations = gpd.read_parquet(INTERIM / "stations.parquet").set_index("id")
    hits = points_in_catchments(schools, catch)

    rows = []
    for sid, grp in hits.groupby("id"):
        rows.append({"id": sid, "school_urns": sorted(grp.urn)})
    urns = pd.DataFrame(rows)

    def phase_metric(mask_col: str, value_col: str, prefix: str) -> pd.DataFrame:
        pool = schools[schools[mask_col] & schools[value_col].notna()]
        inside = hits[hits[mask_col] & hits[value_col].notna()]
        out = []
        for sid in catch["id"]:
            grp = inside[inside["id"] == sid]
            fallback = len(grp) < cfg["min_in_catchment"]
            if fallback:
                d = pool.distance(stations.at[sid, "geometry"])
                grp = pool.loc[d[d < cfg["fallback_max_m"]].nsmallest(cfg["fallback_nearest"]).index]
            out.append({"id": sid, f"{prefix}": weighted(grp, value_col), f"{prefix}_n": len(grp), f"{prefix}_fallback": fallback})
        return pd.DataFrame(out)

    df = (
        catch[["id"]]
        .merge(phase_metric("is_primary", "ofsted_score", "primary_ofsted"), on="id")
        .merge(phase_metric("is_secondary", "a8", "secondary_a8"), on="id")
        .merge(urns, on="id", how="left")
    )
    df["school_urns"] = df["school_urns"].apply(lambda v: v if isinstance(v, (list, np.ndarray)) else [])
    save_metric(df, "schools", "DfE GIAS; Ofsted management information; DfE KS4 performance", f"Ofsted to date; KS4 {ks4_year}")
    L.info("primary Ofsted: %s", df.primary_ofsted.describe().round(2).to_dict())
    L.info("secondary A8: %s", df.secondary_a8.describe().round(1).to_dict())


if __name__ == "__main__":
    main()
