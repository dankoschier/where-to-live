import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from cities.rio.metrics.schools import bairro_matcher
from cities.rio.rail_gtfs import ordered_stops
from cities.rio.raster import Grid, resident_mean


def test_resident_mean_weights_by_population_and_skips_missing():
    tracts = pd.DataFrame({"id": [1, 1, 1, 2], "pop": [100, 300, 50, 10]})
    out = resident_mean(tracts, [10.0, 20.0, np.nan, 5.0])
    assert out.loc[1] == 17.5  # (10*100 + 20*300) / 400; the tract without a value drops out
    assert out.loc[2] == 5.0


def test_grid_window_takes_cells_whose_centres_are_inside():
    g = Grid(np.arange(16, dtype=float).reshape(4, 4), x0=0, y1=40, cell=10)  # rows from north to south
    # the south-west 20 x 20 m block covers rows 2-3, columns 0-1
    assert sorted(g.window(shapely.box(0, 0, 20, 20)).tolist()) == [8, 9, 12, 13]
    # smaller than a cell: the cell under the polygon
    assert g.window(shapely.box(31, 31, 33, 33)).tolist() == [3]


def test_bairro_names_from_the_school_census_are_matched():
    units = pd.DataFrame({"id": [1, 2, 3, 4], "name": ["Freguesia (Jacarepaguá)", "Imperial de São Cristóvão", "Santa Cruz", "Taquara"]})
    match = bairro_matcher(units)
    assert match("FREGUESIA") == 1  # alias
    assert match("Sao Cristovao") == 2  # renamed bairro
    assert match("STA CRUZ") == 3  # abbreviation
    assert match("Taquara - Jacarepaguá") == 4  # region suffix
    assert np.isnan(match("Ilha do Governador"))  # a region, not one bairro


def test_stations_are_chained_from_a_terminal():
    pts = [(0, 0), (3000, 0), (1000, 0), (2000, 50), (4000, 0)]
    st = gpd.GeoDataFrame({"name": ["A", "D", "B", "C", "E"]}, geometry=[shapely.Point(p) for p in pts], crs=31983)
    out = ordered_stops(shapely.LineString([(0, 0), (4000, 0)]), st)
    assert "".join(out["name"]) in ("ABCDE", "EDCBA")
    assert out["along"].iloc[-1] > 4000  # track distance includes the detour factor
