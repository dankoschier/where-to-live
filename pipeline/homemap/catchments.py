"""Build a walking-catchment polygon for each station from the OSM walk network.

Input: data/<city>/interim/<catchments.anchors> (id, point geometry, optional `entrances`: list of x,y in the city CRS).
Output: data/<city>/interim/catchments.parquet (city CRS): id, area_km2, geometry
"""

from __future__ import annotations

from dataclasses import dataclass

import geopandas as gpd
import numpy as np
import shapely
from scipy.sparse import coo_array
from scipy.sparse.csgraph import connected_components, dijkstra
from scipy.spatial import cKDTree
from shapely.geometry import Polygon
from tqdm import tqdm

from .util import CRS, INTERIM, load_config, log

L = log("catchments")


@dataclass
class WalkGraph:
    xy: np.ndarray  # (N, 2) node coordinates in metres
    edges: np.ndarray  # (E, 2) undirected node index pairs
    lengths: np.ndarray  # (E,) metres

    def __post_init__(self):
        n = len(self.xy)
        self.csr = coo_array((self.lengths, (self.edges[:, 0], self.edges[:, 1])), shape=(n, n)).tocsr()

    @classmethod
    def load(cls, path=INTERIM / "walk_graph.npz") -> "WalkGraph":
        d = np.load(path)
        return cls(d["xy"], d["edges"], d["lengths"])

    def main_component_nodes(self) -> np.ndarray:
        _, labels = connected_components(self.csr, directed=False)
        return np.flatnonzero(labels == np.bincount(labels).argmax())


def reached_segments(g: WalkGraph, dist: np.ndarray, budget: float) -> np.ndarray:
    """Street segments (or parts of them) within `budget` of the sources, as (K, 2, 2) coordinates."""
    a, b = g.edges[:, 0], g.edges[:, 1]
    ra, rb = budget - dist[a], budget - dist[b]  # remaining budget at each end (-inf if unreached)
    touched = (ra > 0) | (rb > 0)
    a, b, ra, rb, length = a[touched], b[touched], ra[touched], rb[touched], g.lengths[touched]
    pa, pb = g.xy[a], g.xy[b]
    full = ra + rb >= length
    segs = [np.stack([pa[full], pb[full]], axis=1)]
    for p_from, p_to, r in ((pa, pb, ra), (pb, pa, rb)):
        part = ~full & (r > 0)
        t = (np.minimum(r[part], length[part]) / length[part])[:, None]
        segs.append(np.stack([p_from[part], p_from[part] + (p_to[part] - p_from[part]) * t], axis=1))
    return np.concatenate(segs)


def fill_small_holes(geom, min_area: float):
    def fix(p: Polygon) -> Polygon:
        return Polygon(p.exterior, [r for r in p.interiors if Polygon(r).area >= min_area])

    if geom.geom_type == "Polygon":
        return fix(geom)
    return shapely.MultiPolygon([fix(p) for p in geom.geoms])


def catchment_polygon(g: WalkGraph, sources, budget: float, buffer_m: float, min_hole: float, simplify: float):
    dist = dijkstra(g.csr, directed=False, indices=list(sources), limit=budget, min_only=True)
    segs = reached_segments(g, dist, budget)
    # buffering segments one by one and merging is ~100x faster than buffering one big MultiLineString
    poly = shapely.union_all(shapely.buffer(shapely.linestrings(segs), buffer_m, quad_segs=4))
    poly = fill_small_holes(poly, min_hole).simplify(simplify)
    if poly.geom_type == "MultiPolygon" and len(poly.geoms) > 1:
        # drop slivers from tiny bits of network on the far side of a barrier
        poly = shapely.MultiPolygon([p for p in poly.geoms if p.area > 5_000])
    return poly


def main():
    cfg = load_config()
    walk = cfg["walk"]
    budget = walk["minutes"] * walk["speed_m_per_min"]
    stations = gpd.read_parquet(INTERIM / cfg.get("catchments", {}).get("anchors", "stations.parquet"))

    g = WalkGraph.load()
    main_nodes = g.main_component_nodes()
    tree = cKDTree(g.xy[main_nodes])
    L.info("graph: %d nodes (%d in main component), %d edges", len(g.xy), len(main_nodes), len(g.edges))

    rows = []
    for _, st in tqdm(stations.iterrows(), total=len(stations), desc="catchments"):
        entrances = st["entrances"] if "entrances" in st and st["entrances"] is not None else []
        pts = [(st.geometry.x, st.geometry.y)] + [tuple(e) for e in entrances]
        dists, idx = tree.query(pts)
        sources = {main_nodes[i] for d, i in zip(dists, idx) if d < 150} or {main_nodes[idx[0]]}
        poly = catchment_polygon(g, sources, budget, walk["edge_buffer_m"], walk["min_hole_m2"], walk["simplify_m"])
        rows.append({"id": st["id"], "area_km2": poly.area / 1e6, "geometry": poly})

    out = gpd.GeoDataFrame(rows, crs=CRS)
    out.to_parquet(INTERIM / "catchments.parquet")
    L.info("area km²: %s", out["area_km2"].describe().round(2).to_dict())


if __name__ == "__main__":
    main()
