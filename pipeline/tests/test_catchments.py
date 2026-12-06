import numpy as np
import pytest
from scipy.sparse.csgraph import dijkstra

from homemap.catchments import WalkGraph, catchment_polygon, reached_segments


def grid_graph(n=11, spacing=100.0) -> WalkGraph:
    """n x n street grid with 100 m blocks; node (i, j) has index i * n + j."""
    xy = np.array([(i * spacing, j * spacing) for i in range(n) for j in range(n)])
    edges = []
    for i in range(n):
        for j in range(n):
            if i + 1 < n:
                edges.append((i * n + j, (i + 1) * n + j))
            if j + 1 < n:
                edges.append((i * n + j, i * n + j + 1))
    edges = np.array(edges)
    return WalkGraph(xy, edges, np.full(len(edges), spacing))


CENTRE = 5 * 11 + 5


def test_partial_edges_are_cut_at_the_budget():
    g = grid_graph()
    dist = dijkstra(g.csr, directed=False, indices=[CENTRE], limit=250, min_only=True)
    segs = reached_segments(g, dist, 250)
    on_axis = segs[np.all(np.abs(segs[:, :, 1] - 500) < 1e-6, axis=1)]
    # along the x-axis from the centre we can reach 250 m: two full blocks plus half of the third
    assert on_axis[:, :, 0].max() == pytest.approx(750)
    assert on_axis[:, :, 0].min() == pytest.approx(250)


def test_catchment_is_a_diamond_on_a_grid():
    g = grid_graph()
    poly = catchment_polygon(g, [CENTRE], budget=300, buffer_m=10, min_hole=20_000, simplify=1)
    # reach is 300 m (+10 m buffer) along each axis from the centre at (500, 500)
    assert poly.bounds == pytest.approx((190, 190, 810, 810), abs=1)
    # 12 fully enclosed blocks are filled in; the outline stays within the Manhattan diamond
    assert 12 * 100**2 < poly.area < 2 * 310**2
    assert poly.contains(poly.centroid)


def test_multiple_sources_extend_the_catchment():
    g = grid_graph()
    one = catchment_polygon(g, [CENTRE], 200, 10, 20_000, 1)
    two = catchment_polygon(g, [CENTRE, CENTRE + 22], 200, 10, 20_000, 1)
    assert two.area > one.area
