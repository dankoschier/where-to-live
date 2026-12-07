"""An approximate GTFS feed for Rio's rail: Metrô, SuperVia trains and the VLT.

None of these operators publishes a timetable feed, so this builds one from the city's own station
and line maps (Transporte_publico layers) plus typical off-peak headways and average speeds (config
`rail`). Stations are ordered along each line by projecting them onto its geometry; the running time
between neighbours is distance at the line's average speed (which includes stops). Services run in
both directions every `headway` minutes from 05:00 to 24:00 (GTFS frequencies), so journey times
are right to within a few minutes, not to the timetable.
"""

from __future__ import annotations

import csv
import io
import zipfile

import geopandas as gpd
import numpy as np
import shapely

from homemap.util import CRS, RAW, WGS84, log

from .base import CFG, arcgis_layer

L = log("rail_gtfs")
OUT = RAW / "gtfs" / "rail_approx.zip"
DWELL_S = 30
DETOUR = 1.1  # track length over straight-line distance between neighbouring stations
START, END = "05:00:00", "24:00:00"


def ordered_stops(line: shapely.Geometry, stations: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """Stations in running order, with `along` = cumulative track distance in metres.

    The line drawings come in disjoint pieces (some branches are drawn twice), so instead of
    projecting onto them the order is a nearest-neighbour chain from the terminal farthest from the
    middle; track distance is the straight hop times DETOUR. Stations far from the drawing are flagged.
    """
    s = stations.reset_index(drop=True)
    xy = np.c_[s.geometry.x, s.geometry.y]
    left = list(range(len(s)))
    cur = int(np.argmax(np.linalg.norm(xy - xy.mean(axis=0), axis=1)))
    order = [cur]
    left.remove(cur)
    while left:
        cur = min(left, key=lambda k: float(np.linalg.norm(xy[k] - xy[cur])))
        order.append(cur)
        left.remove(cur)
    s = s.iloc[order].reset_index(drop=True)
    hops = np.linalg.norm(np.diff(xy[order], axis=0), axis=1) * DETOUR
    s["along"] = np.r_[0, np.cumsum(hops)]
    far = [n for n, p in zip(s["name"], s.geometry) if line.distance(p) > 500]
    if far:
        L.warning("stations far from their line drawing: %s", far)
    return s


def lines_and_stops() -> list[dict]:
    """[{route_id, name, mode, colour, headway_min, speed_kmh, stops: GeoDataFrame(name, along)}]"""
    rail = CFG["rail"]
    base = CFG["transit"]["rail_layers"]
    out = []

    metro_lines = arcgis_layer(f"{base}/18", RAW / "rail" / "metro_lines.geojson").to_crs(CRS)
    metro_st = arcgis_layer(f"{base}/19", RAW / "rail" / "metro_stations.geojson").to_crs(CRS)
    for code, spec in rail["metro"].items():
        geom = metro_lines.loc[metro_lines["codlinmetr"] == int(code), "geometry"].union_all()
        st = metro_st[metro_st[f"flg_linha{code}"] == 1].rename(columns={"nome": "name"})
        out.append({"route_id": f"metro{code}", "name": f"Metrô Linha {code}", "mode": 1, **spec, "stops": ordered_stops(geom, st)})

    sv_lines = arcgis_layer(f"{base}/15", RAW / "rail" / "supervia_lines.geojson").to_crs(CRS)
    sv_st = arcgis_layer(f"{base}/16", RAW / "rail" / "supervia_stations.geojson").to_crs(CRS)
    for ramal, spec in rail["supervia"].items():
        geom = sv_lines.loc[sv_lines["ramal"] == ramal, "geometry"].union_all()
        flag = "flg_" + ramal.lower().replace(" ", "")
        st = sv_st[sv_st[flag] == 1].rename(columns={"nome": "name"})
        out.append({"route_id": f"sv_{flag[4:]}", "name": f"SuperVia {ramal}", "mode": 2, **spec, "stops": ordered_stops(geom, st)})

    vlt_lines = arcgis_layer(f"{base}/10", RAW / "rail" / "vlt_lines.geojson").to_crs(CRS)
    vlt_st = arcgis_layer(f"{base}/9", RAW / "rail" / "vlt_stops.geojson").to_crs(CRS)
    for code, spec in rail["vlt"].items():
        geom = vlt_lines.loc[vlt_lines["cod_linha"] == int(code), "geometry"].union_all()
        st = vlt_st[vlt_st[f"linha_{code}"].astype(str) == "1"].rename(columns={"nome": "name"})
        out.append({"route_id": f"vlt{code}", "name": f"VLT Linha {code}", "mode": 0, **spec, "stops": ordered_stops(geom, st)})
    return out


def hms(seconds: float) -> str:
    s = int(round(seconds))
    return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}"


def build() -> None:
    routes = lines_and_stops()
    stops_rows, stop_ids = [], {}
    routes_rows, trips_rows, times_rows, freq_rows = [], [], [], []
    for r in routes:
        st = r["stops"]
        if len(st) < 2:
            L.warning("%s: fewer than 2 stations, skipped", r["name"])
            continue
        ll = st.to_crs(WGS84)
        ids = []
        for name, pt in zip(st["name"], ll.geometry):
            sid = f"{r['route_id']}_{len(ids)}"
            stops_rows.append([sid, str(name).strip(), f"{pt.y:.6f}", f"{pt.x:.6f}"])
            ids.append(sid)
        routes_rows.append([r["route_id"], "approx", r["route_id"], r["name"], r["mode"]])
        speed = r["speed_kmh"] * 1000 / 3600
        along = st["along"].to_numpy()
        for direction, order in ((0, list(range(len(ids)))), (1, list(range(len(ids)))[::-1])):
            trip = f"{r['route_id']}_{direction}"
            trips_rows.append([r["route_id"], "daily", trip, direction])
            t = 0.0
            for seq, i in enumerate(order):
                if seq:
                    t += abs(along[i] - along[order[seq - 1]]) / speed
                times_rows.append([trip, hms(t), hms(t + (DWELL_S if seq else 0)), ids[i], seq])
                if seq:
                    t += DWELL_S
            freq_rows.append([trip, START, END, r["headway_min"] * 60])
        L.info("%s: %d stations, %.1f km, %.0f min end to end", r["name"], len(ids), (along.max() - along.min()) / 1000, t / 60)

    files = {
        "agency.txt": [["agency_id", "agency_name", "agency_url", "agency_timezone"], ["approx", "Approximate rail (Metrô, SuperVia, VLT)", "https://www.data.rio", "America/Sao_Paulo"]],
        "stops.txt": [["stop_id", "stop_name", "stop_lat", "stop_lon"], *stops_rows],
        "routes.txt": [["route_id", "agency_id", "route_short_name", "route_long_name", "route_type"], *routes_rows],
        "trips.txt": [["route_id", "service_id", "trip_id", "direction_id"], *trips_rows],
        "stop_times.txt": [["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence"], *times_rows],
        "frequencies.txt": [["trip_id", "start_time", "end_time", "headway_secs"], *freq_rows],
        "calendar.txt": [
            ["service_id", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "start_date", "end_date"],
            ["daily", 1, 1, 1, 1, 1, 0, 0, "20240101", "20301231"],
        ],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED) as z:
        for name, rows in files.items():
            buf = io.StringIO()
            csv.writer(buf, lineterminator="\n").writerows(rows)
            z.writestr(name, buf.getvalue())
    L.info("wrote %s: %d routes, %d stops", OUT.name, len(routes_rows), len(stops_rows))


def main() -> None:
    build()


if __name__ == "__main__":
    main()
