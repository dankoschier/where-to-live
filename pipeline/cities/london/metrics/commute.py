"""Public transport journey times from each station (TfL Journey Planner).

Targets:
- the two commute destinations (`destinations.a/b`), arriving by `commute.arrive_by` on a weekday;
- the city centre (`centre`), arriving by `centre.arrive_by` on the same weekday (off-peak).

Only public transport and walking are planned (Tube, Overground, Elizabeth line, DLR, bus, rail, tram;
no cycling or driving). The fastest journey TfL returns is used, so a short walk wins when it's quicker
(e.g. Bank to an office round the corner).

Responses are cached per station, so reruns only query what is missing. Set TFL_APP_KEY for higher rate limits.
"""

from __future__ import annotations

import json
import os
import time
from datetime import date, timedelta

import geopandas as gpd
import pandas as pd
from tqdm import tqdm

from homemap.util import INTERIM, RAW, get_json, load_config, log

from cities.london.tfl import TFL_API, tfl_params
from homemap.metrics.common import save_metric

L = log("commute")

MODES = "tube,overground,elizabeth-line,dlr,bus,walking,national-rail,tram"


def next_tuesday() -> date:
    d = date.today() + timedelta(days=2)
    return d + timedelta(days=(1 - d.weekday()) % 7)


def best_journey(resp: dict) -> dict:
    journeys = resp.get("journeys") or []
    if not journeys:
        return {"minutes": None, "changes": None, "route": None}
    j = min(journeys, key=lambda j: j["duration"])
    ride = [leg for leg in j["legs"] if leg["mode"]["id"] != "walking"]
    names = []
    for leg in ride:
        opt = (leg.get("routeOptions") or [{}])[0].get("name") or leg["mode"]["name"]
        if not names or names[-1] != opt:
            names.append(opt)
    return {"minutes": j["duration"], "changes": max(len(ride) - 1, 0), "route": " → ".join(names) or "Walk"}


def targets(cfg: dict) -> list[dict]:
    """(cache key, column prefix, name, "lat,lon", arrive-by time) for every place to plan to."""
    out = []
    for key, dest in cfg["destinations"].items():
        if dest.get("location"):
            out.append({"key": key, "prefix": f"commute_{key}", "name": dest["name"], "location": dest["location"], "arrive_by": cfg["commute"]["arrive_by"]})
        else:
            L.warning("destination %s has no location; skipping", key)
    centre = cfg.get("centre")
    if centre and centre.get("location"):
        out.append({"key": "centre", "prefix": "centre", "name": centre["name"], "location": centre["location"], "arrive_by": centre.get("arrive_by", "1300")})
    return out


def main():
    cfg = load_config()
    stations = gpd.read_parquet(INTERIM / "stations.parquet")
    day = next_tuesday().strftime("%Y%m%d")
    # anonymous use is limited to roughly 50 requests a minute
    delay = 0.15 if os.environ.get("TFL_APP_KEY") else 1.5
    out = pd.DataFrame({"id": stations["id"]})
    names = {}
    failures = 0  # consecutive; TfL (Cloudflare) blocks for a while once the anonymous limit is hit
    for t in targets(cfg):
        names[t["key"]] = t["name"]
        cache_dir = RAW / "tfl" / "journeys" / t["key"]
        cache_dir.mkdir(parents=True, exist_ok=True)
        rows = []
        for sid in tqdm(stations["id"], desc=f"journeys to {t['key']}"):
            path = cache_dir / f"{sid}.json"
            if path.exists():
                resp = json.loads(path.read_text())
            elif failures >= 5:
                resp = {}  # stop querying for now; a rerun picks up the missing ones
            else:
                url = f"{TFL_API}/Journey/JourneyResults/{sid}/to/{t['location']}"
                try:
                    resp = get_json(url, tfl_params(date=day, time=t["arrive_by"], timeIs="Arriving", mode=MODES))
                    path.write_text(json.dumps(resp))
                    failures = 0
                except Exception as e:  # rate limit or a station TfL can't route from; not cached, so a rerun retries it
                    L.warning("%s → %s failed: %s", sid, t["key"], e)
                    resp = {}
                    failures += 1
                    if failures == 5:
                        L.warning("TfL keeps refusing requests; stopping. Rerun this step later (or set TFL_APP_KEY).")
                time.sleep(delay)
            best = best_journey(resp)
            rows.append({"id": sid, **{f"{t['prefix']}_{k}": v for k, v in best.items()}})
        out = out.merge(pd.DataFrame(rows), on="id")
        col = f"{t['prefix']}_minutes"
        L.info("%s minutes: %s (%d stations missing)", t["key"], out[col].describe().round(0).to_dict(), out[col].isna().sum())
    save_metric(out, "commute", "TfL Journey Planner", f"weekday arriving {cfg['commute']['arrive_by']}; centre off-peak")
    (INTERIM / "destinations.json").write_text(json.dumps(names))


if __name__ == "__main__":
    main()
