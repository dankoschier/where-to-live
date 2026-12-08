"""New-build blocks of flats from the GLA's Planning London Datahub: where to look for a newly built flat to rent.

They are shown on the map and in a station's card, and never scored. Config (`new_homes` in config.yaml):

    new_homes:
      since: 2015       # finished in or after this year
      min_homes: 50     # homes in the scheme

A scheme counts when the Datahub marks it completed, it was newly built (not an office conversion), and most
of its new homes are flats (not houses or student rooms). It is "built to rent" when its homes are marked
"market for rent", when its only affordable homes are discount market rent (the London Plan's build-to-rent
tenure), or when its description says so. The same building often has several permissions (amendments,
phases of one permission); records within 60 m of each other with about the same number of homes are merged.

Writes metric_new_homes (each area's `home_ids`), interim new_homes.parquet (for search), and
web new_homes.geojson (the points) plus new_homes_details.json (what the card shows, loaded on demand).
"""

from __future__ import annotations

import json
import re

import geopandas as gpd
import numpy as np
import pandas as pd
import requests

from homemap.export import to_geojson, write
from homemap.metrics.common import load_areas, points_in_areas, save_metric
from homemap.util import CRS, INTERIM, RAW, WGS84, load_config, log

L = log("new_homes")

PLD_URL = "https://planningdata.london.gov.uk/api-guest/applications/_search"
# the Datahub's public guest access, as used by its own map (maps.london.gov.uk/ldd)
PLD_HEADERS = {"X-API-AllowRequest": "be2rmRnt&", "Content-Type": "application/json"}
R = "application_details.residential_details"
FIELDS = [
    "id", "lpa_app_no", "borough", "site_name", "site_number", "street_name", "postcode", "status", "description",
    "development_type", "application_type_full", "decision_date", "actual_completion_date", "centroid",
    "url_planning_app", "application_details.scheme_name",
    f"{R}.total_no_proposed_residential_units",
    f"{R}.total_no_proposed_residential_units_market_for_rent",
    f"{R}.total_no_proposed_residential_units_market_for_sale",
    f"{R}.total_no_proposed_residential_units_discount_market_rent",
    f"{R}.total_no_proposed_residential_affordable_units",
    f"{R}.residential_units.unit_type",
    f"{R}.residential_units.change_type",
    f"{R}.residential_units.no_bedrooms",
]
NOT_NEW = {"Change of Use", "Conversion", "Extension", "Notifications", "Certificates of Lawful Development"}
BTR_TEXT = re.compile(r"build[- ]to[- ]rent|\bBTR\b|private rented sector|\bPRS\b", re.I)
# site names that say nothing on their own
VAGUE = re.compile(r"^(land|site|plot|plots|sites|development|former|phase|car park)\b.{0,12}$|^[\d\s,&\-–abc]*$|\b(of|at|to|by|and|the|on)$", re.I)
STREET = re.compile(r"\b((?:[A-Z][a-z']+ ){1,3}(?:Road|Street|Way|Lane|Avenue|Place|Square|Wharf|Walk|Gardens|Grove|Hill|Terrace|Close|Drive|Row|Quay|Parade|Broadway))\b")
MERGE_M = 60


def fetch(min_homes: int) -> list[dict]:
    """Every completed scheme with at least min_homes homes (one request; cached in data/london/raw)."""
    path = RAW / "pld" / f"completed_{min_homes}.json"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        query = {
            "size": 10000,
            "track_total_hits": True,
            "query": {"bool": {
                "must": [{"range": {f"{R}.total_no_proposed_residential_units": {"gte": min_homes}}}],
                "filter": [{"term": {"status.raw": "Completed"}}],
            }},
            "_source": FIELDS,
        }
        L.info("POST %s", PLD_URL)
        r = requests.post(PLD_URL, headers=PLD_HEADERS, json=query, timeout=300)
        r.raise_for_status()
        body = r.json()
        total = body["hits"]["total"]["value"]
        assert total < 10000, f"{total} schemes: page through them (search_after) instead of one request"
        path.write_text(json.dumps([h["_source"] for h in body["hits"]["hits"]]))
    return json.loads(path.read_text())


def first_line(v) -> str:
    """The first non-empty line, without a trailing postcode, 'London' or punctuation."""
    if not isinstance(v, str):
        return ""
    line = next((x.strip() for x in v.splitlines() if x.strip()), "")
    line = re.sub(r",?\s*(London\s*)?[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\s*$", "", line)
    line = re.sub(r"\s+", " ", line).strip(" ,.-")
    line = re.sub(r",\s*London$", "", line)
    return line.title() if line.isupper() else line


def tidy(n: str, street: str) -> str:
    """A site name fit for a heading: no plot codes or 'Land at', short, and with its street after a bare number."""
    n = re.sub(r"^S\d+:\s*", "", n)
    n = re.sub(r"^(land|site|sites)\s+(at|adjacent to|to the rear of|rear of|of|on)\s+(?=\d|former\b)", "", n, flags=re.I)
    n = n[0].upper() + n[1:] if n else n
    if len(n) > 48:
        n = re.sub(r"\s*\([^)]*\)?", "", n)
    if len(n) > 48:
        parts, out = n.split(", "), ""
        for part in parts:
            if out and len(out) + len(part) > 46:
                break
            out = f"{out}, {part}" if out else part
        n = out
    if street and re.search(r"\d+[A-Za-z]?$", n) and street.lower() not in n.lower():
        n = f"{n} {street}"
    return n


def name_of(s: dict) -> str:
    street = first_line(s.get("street_name"))
    for raw in ((s.get("application_details") or {}).get("scheme_name"), s.get("site_name")):
        n = tidy(first_line(raw), street)
        if n and not VAGUE.search(n) and len(n) <= 60:
            return n
    if street:
        return street
    # a long site description: the first street it names, else the borough
    m = STREET.search(s.get("site_name") or "")
    return m.group(1) if m else f"New homes in {borough_of(s)}"


def borough_of(s: dict) -> str:
    b = (s.get("borough") or "").replace("_", " ").replace(" & ", " and ").removesuffix(" Council")
    b = {"LLDC": "Olympic Park (LLDC)", "OPDC": "Old Oak (OPDC)"}.get(b, b)
    return re.sub(r"^(London|Royal) Borough of ", "", b)


def postcode(s: dict) -> str | None:
    """The scheme's postcode, from its field or else from the end of its site name."""
    pc = (s.get("postcode") or "").strip().upper()
    if re.fullmatch(r"[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}", pc):
        return pc
    m = re.search(r"[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}", (s.get("site_name") or "").upper())
    return m.group(0) if m else (pc or None)


def scheme_row(s: dict) -> dict | None:
    r = (s.get("application_details") or {}).get("residential_details") or {}
    gains = [u for u in r.get("residential_units") or [] if u.get("change_type") == "Gain"]
    kinds = pd.Series([u.get("unit_type") for u in gains], dtype=object)
    beds = [int(u["no_bedrooms"]) for u in gains if u.get("no_bedrooms") is not None and u.get("unit_type") != "Student Accommodation"]
    known = kinds.notna().sum()
    flats = kinds.isin(["Flat Apartment Maisonette", "Studio Bedsit"]).sum()
    centroid = s.get("centroid") or {}
    homes = r.get("total_no_proposed_residential_units") or 0
    n = lambda k: int(r.get(k) or 0)  # noqa: E731
    rent, sale, dmr = n(f"total_no_proposed_residential_units_market_for_rent"), n("total_no_proposed_residential_units_market_for_sale"), n("total_no_proposed_residential_units_discount_market_rent")
    affordable = n("total_no_proposed_residential_affordable_units")
    desc = re.sub(r"\s+", " ", s.get("description") or "").strip()
    return {
        "pld_id": s["id"],
        "ref": s.get("lpa_app_no"),
        "name": name_of(s),
        "street": first_line(s.get("street_name")) or None,
        "postcode": postcode(s),
        "borough": borough_of(s) or None,
        "kind": s.get("development_type"),
        "app_type": s.get("application_type_full") or "",
        "completed": pd.to_datetime(s.get("actual_completion_date"), format="%d/%m/%Y", errors="coerce"),
        "decided": pd.to_datetime(s.get("decision_date"), format="%d/%m/%Y", errors="coerce"),
        "homes": int(homes),
        "flat_share": flats / known if known else 1.0,
        "student_share": (kinds == "Student Accommodation").sum() / known if known else 0.0,
        "rent": rent,
        "affordable": affordable,
        "btr": rent > 0 or (dmr > 0 and sale == 0 and rent == 0 and dmr >= affordable / 2) or bool(BTR_TEXT.search(desc)),
        "beds_min": min(beds) if beds else None,
        "beds_max": max(beds) if beds else None,
        "description": desc,
        "url": s.get("url_planning_app") if (s.get("url_planning_app") or "").startswith("http") else None,
        "lon": pd.to_numeric(centroid.get("lon"), errors="coerce"),
        "lat": pd.to_numeric(centroid.get("lat"), errors="coerce"),
    }


def place_by_postcode(df: pd.DataFrame) -> pd.DataFrame:
    """Some records sit at the grid's origin (off Scilly); those with a full postcode move to its centre."""
    from cities.london.metrics.housing import load_postcodes

    off = ~(df.lon.between(-0.6, 0.4) & df.lat.between(51.2, 51.8))
    if not off.any():
        return df
    pc = load_postcodes().set_index("key")
    keys = df.loc[off, "postcode"].fillna("").str.replace(" ", "", regex=False)
    found = keys[keys.isin(pc.index)]
    if len(found):
        pts = gpd.GeoSeries(gpd.points_from_xy(pc.loc[found, "x"], pc.loc[found, "y"]), crs=CRS).to_crs(WGS84)
        df.loc[found.index, "lon"] = pts.x.values
        df.loc[found.index, "lat"] = pts.y.values
    L.info("%d records without a usable position, %d placed by postcode", off.sum(), len(found))
    return df


def select(df: pd.DataFrame, since: int) -> pd.DataFrame:
    keep = (
        (df.completed.dt.year >= since)
        & ~df.kind.isin(NOT_NEW)
        & ~df.app_type.str.match(r"Prior Approval|Lawful development|Approval of details", case=False)
        & (df.flat_share >= 0.6)
        & (df.student_share < 0.5)
        & df.lon.between(-0.6, 0.4)
        & df.lat.between(51.2, 51.8)
    )
    return df[keep]


def merge_duplicates(g: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """One record per building: amendments and re-permissions of a scheme sit at about the same spot."""
    g = g.sort_values(["completed", "decided", "homes"], ascending=False).reset_index(drop=True)
    xy = np.column_stack([g.geometry.x, g.geometry.y])
    kept: list[int] = []
    for i in range(len(g)):
        dupe = next(
            (k for k in kept if np.hypot(*(xy[i] - xy[k])) < MERGE_M and min(g.homes[i], g.homes[k]) >= 0.7 * max(g.homes[i], g.homes[k])),
            None,
        )
        if dupe is None:
            kept.append(i)
        else:
            # the newest record stays; it inherits a flag or a name only an older one has
            g.loc[dupe, "btr"] = g.btr[dupe] or g.btr[i]
            if g.name[dupe] == (g.street[dupe] or "New homes") and g.name[i] != (g.street[i] or "New homes"):
                g.loc[dupe, "name"] = g.name[i]
    return g.loc[kept].reset_index(drop=True)


# words too common in development names to tie one to a planning record
STOP = set("""london the and park parks gardens garden square place house village wharf quarter yard riverside phase west east
north south central court tower towers point road street lane apartments homes living collection residences new city green
gate view building plaza quay dock docks works mills reach walk row hill heights exchange estate centre side upper lower""".split())
NEAR_M = 150
NAMED_M = 700
NAMED_MAX = 8


STREET_WORDS = {"road", "street", "lane", "avenue", "way", "drive", "grove", "terrace", "crescent", "hill", "rise", "parade"}


def words(s: str) -> list[str]:
    return re.sub(r"[^a-z0-9 ]+", " ", s.lower().replace("'", "").replace("’", "")).split()


def attach_developers(g: gpd.GeoDataFrame, devs: pd.DataFrame) -> gpd.GeoDataFrame:
    """Name the planning records each company's development covers; developments that match none become points.

    A development matches the records within 700 m that use its name (Kidbrooke Village: every phase that says so;
    Royal Arsenal Riverside: also "Royal Arsenal", its name without generic last words), up to eight, or else the
    nearest record within 150 m. A one-word name ("Canvas Wembley" without "Canvas") is too likely a place, so it
    only matches by distance. A landlord's match is built to rent. A record two developments claim goes to the nearer.
    """
    for col in ("developer", "dev_kind", "company", "dev_name", "dev_url", "planning_name"):
        g[col] = None
    if devs.empty:
        return g
    d = gpd.GeoDataFrame(devs, geometry=gpd.points_from_xy(devs.lon, devs.lat), crs=WGS84).to_crs(CRS)
    text = (g["name"].fillna("") + " " + g["description"].fillna("")).map(lambda t: f" {' '.join(words(t))} ")
    claim: dict[int, tuple[float, int]] = {}
    wanted: dict[int, list[int]] = {}
    unmatched = []
    for j, dev in d.iterrows():
        dist = g.distance(dev.geometry)
        full = words(dev["name"])
        core = list(full)
        while core and core[-1] in STOP:
            core.pop()
        phrases = {" ".join(x) for x in (full, core) if len(x) >= 2}
        if full and full[-1] in STREET_WORDS and not full[0].isdigit():
            phrases = set()  # a bare street name ("City Road") would claim every block on the street
        named = dist.index[(dist < NAMED_M) & text.map(lambda t: any(f" {p} " in t for p in phrases))] if phrases else []
        if 0 < len(named) <= NAMED_MAX:
            hits = list(named)
        elif dist.min() < NEAR_M:
            hits = [dist.idxmin()]
        else:
            unmatched.append(j)
            continue
        wanted[j] = hits
        for i in hits:
            if i not in claim or dist[i] < claim[i][0]:
                claim[i] = (dist[i], j)
    # a development that lost every record it wanted to a nearer one stays on the map, unless that one is its own company's
    winners = {j for _, j in claim.values()}
    for j, hits in wanted.items():
        if j not in winners and d.loc[claim[hits[0]][1], "company"] != d.loc[j, "company"]:
            unmatched.append(j)
    for i, (_, j) in claim.items():
        dev = d.loc[j]
        g.loc[i, ["developer", "dev_kind", "company", "dev_name", "dev_url"]] = [dev["brand"], dev["kind"], dev["company"], dev["name"], dev["url"]]
        if dev["kind"] == "landlord":
            g.loc[i, "btr"] = True
            # renters look for the building's own name ("Landsby West", not "Quintain masterplan")
            g.loc[i, "planning_name"] = g.loc[i, "name"]
            g.loc[i, "name"] = dev["name"]
    extra = d.loc[unmatched]
    if len(extra):
        add = gpd.GeoDataFrame(
            {
                "pld_id": "dev-" + (extra["company"] + "-" + extra["name"]).str.lower().str.replace(r"[^a-z0-9]+", "-", regex=True),
                "name": extra["name"], "street": None, "postcode": None, "borough": None, "ref": None, "url": None,
                "homes": pd.NA, "rent": 0, "affordable": 0, "btr": extra["kind"] == "landlord", "beds_min": None, "beds_max": None,
                "description": "", "completed": pd.NaT, "developer": extra["brand"], "dev_kind": extra["kind"], "company": extra["company"],
                "dev_name": extra["name"], "dev_url": extra["url"],
            },
            geometry=extra.geometry.values, crs=CRS,
        )
        g = pd.concat([g, add], ignore_index=True)
    L.info("%d named developments: %d planning records named, %d developments added as their own points",
           len(d), len(claim), len(unmatched))
    return g


def short_ids(g: gpd.GeoDataFrame) -> pd.Series:
    """Stable short ids for URLs and search: the Datahub id, compacted."""
    return g.pld_id.str.replace(r"[^A-Za-z0-9]+", "", regex=True).str.lower()


def main():
    cfg = load_config()["new_homes"]
    raw = fetch(cfg["min_homes"])
    df = place_by_postcode(pd.DataFrame([r for r in map(scheme_row, raw) if r]))
    df = select(df, cfg["since"])
    g = gpd.GeoDataFrame(df, geometry=gpd.points_from_xy(df.lon, df.lat), crs=WGS84).to_crs(CRS)
    g = merge_duplicates(g)
    L.info("%d new-build schemes of %d+ homes finished since %d (%d built to rent), from %d Datahub records",
           len(g), cfg["min_homes"], cfg["since"], g.btr.sum(), len(raw))
    devs_path = INTERIM / "developers.parquet"
    g = attach_developers(g, pd.read_parquet(devs_path) if devs_path.exists() else pd.DataFrame())
    g = g.drop_duplicates(subset="pld_id").reset_index(drop=True)
    g["id"] = short_ids(g)
    assert g["id"].is_unique
    g["year"] = g.completed.dt.year.astype("Int64")
    g["homes"] = pd.to_numeric(g["homes"], errors="coerce").astype("Int64")

    areas = load_areas()
    hits = points_in_areas(g[["id", "geometry"]], areas).rename(columns={"id_left": "home", "id_right": "id"})
    per_area = hits.groupby("id")["home"].apply(sorted).rename("home_ids").reset_index()
    out = areas[["id"]].merge(per_area, on="id", how="left")
    out["home_ids"] = out["home_ids"].apply(lambda v: v if isinstance(v, list) else [])
    period = f"finished {cfg['since']}–{g.year.max()}, {cfg['min_homes']}+ homes; developers' and landlords' own sites"
    save_metric(out, "new_homes", "GLA Planning London Datahub; developer and landlord websites", period)

    used = g[g["id"].isin(hits["home"])]
    used.to_parquet(INTERIM / "new_homes.parquet")
    L.info("%d schemes within some station's walk", len(used))
    points = used[["id", "name", "year", "homes", "btr", "developer", "dev_kind", "geometry"]]
    write("new_homes.geojson", to_geojson(points.to_crs(WGS84)))
    ll = used.to_crs(WGS84)
    details = {
        r.id: {
            "name": r.name,
            "address": ", ".join(x for x in (r.street, r.postcode) if isinstance(x, str) and x) or None,
            "borough": r.borough if isinstance(r.borough, str) else None,
            "year": None if pd.isna(r.year) else int(r.year),
            "homes": None if pd.isna(r.homes) else int(r.homes),
            "rent": int(r.rent),
            "affordable": int(r.affordable),
            "btr": bool(r.btr),
            "beds": None if pd.isna(r.beds_min) else [int(r.beds_min), int(r.beds_max)],
            "description": r.description[:600] or None,
            "ref": r.ref if isinstance(r.ref, str) else None,
            "url": r.url if isinstance(r.url, str) else None,
            "developer": r.developer if isinstance(r.developer, str) else None,
            "dev_kind": r.dev_kind if isinstance(r.dev_kind, str) else None,
            "company": r.company if isinstance(r.company, str) else None,
            "dev_name": r.dev_name if isinstance(r.dev_name, str) else None,
            "dev_url": r.dev_url if isinstance(r.dev_url, str) else None,
            "planning_name": r.planning_name if isinstance(r.planning_name, str) else None,
            "lon": round(r.geometry.x, 5),
            "lat": round(r.geometry.y, 5),
        }
        for r in ll.itertuples()
    }
    write("new_homes_details.json", details)


if __name__ == "__main__":
    main()
