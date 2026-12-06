"""Per-school details for the school card in the web app (loaded on demand, keyed by URN).

Reads the GIAS register and Ofsted inspection files that the schools step already downloaded,
plus the scored schools table. Output: web/public/data/school_details.json
"""

from __future__ import annotations

import json
import math
from datetime import datetime

import geopandas as gpd
import pandas as pd

from homemap.export import write
from cities.london.metrics.schools import OLD_GRADE_NAMES, REPORT_CARD_AREAS
from homemap.util import INTERIM, RAW, WGS84, log

L = log("school_details")

GIAS_COLS = {
    "URN": "urn",
    "TypeOfEstablishment (name)": "type",
    "StatutoryLowAge": "age_low",
    "StatutoryHighAge": "age_high",
    "Gender (name)": "gender",
    "AdmissionsPolicy (name)": "admissions",
    "OfficialSixthForm (name)": "sixth_form",
    "NumberOfPupils": "pupils",
    "SchoolCapacity": "capacity",
    "PercentageFSM": "fsm",
    "SchoolWebsite": "website",
    "Street": "street",
    "Town": "town",
    "Postcode": "postcode",
    "LA (name)": "borough",
}
OLD_AREAS = {
    "Latest OEIF quality of education": "Quality of education",
    "Latest OEIF behaviour and attitudes": "Behaviour and attitudes",
    "Latest OEIF personal development": "Personal development",
    "Latest OEIF effectiveness of leadership and management": "Leadership and management",
    "Latest OEIF early years provision (where applicable)": "Early years",
    "Latest OEIF sixth form provision (where applicable)": "Sixth form",
}
EXTRA_REPORT_CARD_AREAS = {"Early years (where applicable)": "Early years", "Post-16 provision (where applicable)": "Post-16"}
CONCERNS = {"SM": "Special measures", "SWK": "Serious weaknesses"}


def text(v) -> str | None:
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    v = str(v).strip()
    return v if v and v.upper() not in {"NULL", "NOT APPLICABLE", "NA"} else None


def number(v) -> float | None:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(x) else x


def iso_date(v) -> str | None:
    v = text(v)
    if not v:
        return None
    for fmt in ("%d/%m/%Y", "%Y-%m-%d", "%d-%m-%Y"):
        try:
            return datetime.strptime(v[:10], fmt).date().isoformat()
        except ValueError:
            continue
    return None


def old_grade(v) -> str | None:
    x = number(v)
    return OLD_GRADE_NAMES.get(int(x)) if x is not None and int(x) in OLD_GRADE_NAMES else None


def website(v) -> str | None:
    v = text(v)
    if not v:
        return None
    return v if v.startswith(("http://", "https://")) else f"https://{v}"


def ofsted(r: pd.Series) -> dict:
    report_card = None
    grades = [[a, text(r.get(a))] for a in REPORT_CARD_AREAS] + [[label, text(r.get(col))] for col, label in EXTRA_REPORT_CARD_AREAS.items()]
    grades = [g for g in grades if g[1]]
    if grades:
        report_card = {"date": iso_date(r.get("Publication date")), "grades": grades, "safeguarding": text(r.get("Safeguarding standards"))}

    graded = None
    overall = old_grade(r.get("Latest OEIF overall effectiveness"))
    parts = [[label, old_grade(r.get(col))] for col, label in OLD_AREAS.items()]
    parts = [p for p in parts if p[1]]
    if overall or parts:
        graded = {
            "date": iso_date(r.get("Publication date of latest OEIF graded inspection")),
            "overall": overall,
            "grades": parts,
            "safeguarding": text(r.get("Latest OEIF safeguarding is effective?")),
        }

    ungraded = None
    outcome = text(r.get("Ungraded inspection overall outcome"))
    if outcome:
        ungraded = {"date": iso_date(r.get("Ungraded inspection publication date")) or iso_date(r.get("Date of latest ungraded inspection")), "outcome": outcome}

    concern = text(r.get("Most recent category of concern")) or text(r.get("Category of concern"))
    return {
        "report_card": report_card,
        "graded": graded,
        "ungraded": ungraded,
        "concern": CONCERNS.get(concern or "", concern),
        "trust": text(r.get("Multi-academy trust name")),
    }


def main():
    schools = gpd.read_parquet(INTERIM / "schools.parquet").to_crs(WGS84)
    schools["urn"] = schools["urn"].astype(str)

    gias_path = max(RAW.glob("schools/edubasealldata*.csv"))
    gias = pd.read_csv(gias_path, dtype=str, encoding="cp1252", usecols=list(GIAS_COLS)).rename(columns=GIAS_COLS)
    ofsted_path = max(RAW.glob("schools/*latest_inspections*.csv"))
    insp = pd.read_csv(ofsted_path, dtype=str).rename(columns={"URN": "urn"}).drop_duplicates("urn").set_index("urn")
    df = schools.merge(gias, on="urn", how="left", suffixes=("", "_gias"))

    period = json.loads((INTERIM / "metric_schools.json").read_text()).get("period", "")
    ks4_year = period.rsplit("KS4 ", 1)[-1] if "KS4 " in period else None

    out = {}
    for r in df.to_dict("records"):
        low, high = number(r["age_low"]), number(r["age_high"])
        sixth = text(r["sixth_form"])
        out[r["urn"]] = {
            "name": r["name"],
            "phase": text(r["phase"]),
            "type": text(r["type"]),
            "ages": f"{int(low)}–{int(high)}" if low is not None and high is not None else None,
            "gender": text(r["gender"]),
            "admissions": text(r["admissions"]),
            "faith": text(r["faith"]),
            "sixth_form": None if not sixth else sixth.startswith("Has"),
            "pupils": number(r["pupils_gias"]),
            "capacity": number(r["capacity"]),
            "fsm": number(r["fsm"]),
            "website": website(r["website"]),
            "address": ", ".join(x for x in (text(r["street"]), text(r["town"]), text(r["postcode"])) if x) or None,
            "borough": text(r["borough"]),
            "ofsted_headline": text(r["ofsted"]),
            "ofsted": ofsted(insp.loc[r["urn"]]) if r["urn"] in insp.index else None,
            "a8": number(r["a8"]),
            "em95": number(r["em95"]),
            "lon": round(r["geometry"].x, 5),
            "lat": round(r["geometry"].y, 5),
        }
    n_card = sum(1 for v in out.values() if v["ofsted"] and v["ofsted"]["report_card"])
    L.info("%d schools (%d with a report card, from %s and %s)", len(out), n_card, gias_path.name, ofsted_path.name)
    write("school_details.json", {"ks4_year": ks4_year, "schools": out})


if __name__ == "__main__":
    main()
