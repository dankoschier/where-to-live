import geopandas as gpd
import numpy as np
import pandas as pd
import shapely

from cities.rio.metrics.schools import bairro_matcher, stages, tidy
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


def test_shootings_period_is_the_last_full_months():
    from datetime import date

    from cities.rio.metrics.shootings import period

    assert period(24, date(2026, 12, 8)) == (date(2024, 12, 1), date(2026, 11, 30))
    assert period(12, date(2026, 1, 31)) == (date(2025, 1, 1), date(2025, 12, 31))


def test_shootings_are_counted_within_the_radius_of_each_home():
    from cities.rio.metrics.shootings import near_counts

    homes = gpd.GeoSeries([shapely.Point(0, 0), shapely.Point(5000, 0)], crs=31983)
    shots = gpd.GeoDataFrame({"police": [1, 0, 1], "shot": [2, 0, 0]}, geometry=[shapely.Point(100, 0), shapely.Point(0, 499), shapely.Point(800, 0)], crs=31983)
    out = near_counts(homes, shots, 500, ["police", "shot"])
    assert out["shootings"].tolist() == [2, 0]
    assert out["police"].tolist() == [1, 0]
    assert out["shot"].tolist() == [2, 0]


def test_a_factor_averages_its_measures_percentiles():
    from cities.rio.metrics.groups import combine

    df = pd.DataFrame({"crime": [1.0, 2.0, 3.0, np.nan], "shots": [9.0, 0.0, 3.0, 0.0]})
    out = combine(df, {"crime": ("lower", 1), "shots": ("lower", 1)})
    # crime: 100, 50, 0 (lower is better); shots: 0, 83.3, 33.3, 83.3 (the two zeros share a mid-rank)
    assert out.tolist() == [50.0, 66.7, 16.7, 83.3]  # the last has no crime figure, so shots alone


def test_missing_rents_are_estimated_from_sale_prices():
    from cities.rio.metrics.prices import estimate_rents

    # published rents are 0.5% of the sale price a month: the estimate follows the same line
    df = pd.DataFrame({"id": [1, 2, 3, 4, 5], "buy_m2": [2000.0, 4000.0, 8000.0, 6000.0, np.nan], "rent_m2": [10.0, 20.0, 40.0, np.nan, np.nan]})
    out = estimate_rents(df)
    assert out["rent_m2"].tolist()[:4] == [10.0, 20.0, 40.0, 30.0]
    assert out["rent_estimated"].tolist() == [False, False, False, True, False]
    assert np.isnan(out["rent_m2"].iloc[4])  # no sale price, no estimate


def test_school_census_names_and_addresses_read_naturally():
    assert tidy("0204014 EM PRESIDENTE ARTHUR DA COSTA E SILVA", "municipal") == "Escola Municipal Presidente Arthur da Costa e Silva"
    assert tidy("CE MEXICO", "state") == "Colégio Estadual México"
    assert tidy("COL BARAO DE LUCENA LTDA-ME", "private") == "Colégio Barão de Lucena"
    assert tidy("CENTRO REABILITACAO N S DA GLORIA", "private") == "Centro Reabilitação Nossa Senhora da Glória"
    assert tidy("CIEP 432 ALBERTO CAVALCANTI", "state") == "CIEP 432 Alberto Cavalcanti"
    # addresses: abbreviations, mixed case, a street called "A"
    assert tidy("R MARQUES DE SAO VICENTE") == "Rua Marquês de São Vicente"
    assert tidy("Av Nelson Cardoso") == "Avenida Nelson Cardoso"
    assert tidy("RUA A") == "Rua A"


def test_school_stages_from_census_flags():
    assert stages(True, True, True, True) == "Nursery, years 1–9, secondary"
    assert stages(False, False, True, False) == "Years 6–9"
    assert stages(False, False, False, True) == "Secondary"
