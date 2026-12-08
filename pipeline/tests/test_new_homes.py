import geopandas as gpd
import pandas as pd

from cities.london.new_homes import merge_duplicates, name_of, scheme_row


def rec(**kw):
    base = {"id": "Brent-1", "site_name": None, "street_name": None, "borough": "London_Borough_of_Brent", "description": "",
            "application_details": {"scheme_name": None, "residential_details": {"total_no_proposed_residential_units": 100, "residential_units": []}}}
    base.update(kw)
    return base


def test_names_skip_vague_sites_and_add_the_street_to_a_bare_number():
    assert name_of(rec(site_name="Land at", street_name="Ealing Road")) == "Ealing Road"
    assert name_of(rec(site_name="Hampton House, 20", street_name="Albert Embankment")) == "Hampton House, 20 Albert Embankment"
    assert name_of(rec(site_name="S19: Gallions Quarter Phase 2B")) == "Gallions Quarter Phase 2B"
    assert name_of(rec(site_name="Land to the east of Rutherford Way and the north of Engineers Way (Plot NE03)")) == "Rutherford Way"
    assert name_of(rec()) == "New homes in Brent"


def test_build_to_rent_from_tenure_or_description():
    r = rec()
    r["application_details"]["residential_details"]["total_no_proposed_residential_units_market_for_rent"] = 80
    assert scheme_row(r)["btr"]
    assert scheme_row(rec(description="Erection of a Build to Rent scheme"))["btr"]
    assert not scheme_row(rec(description="Erection of 100 flats"))["btr"]


def test_amendments_of_one_building_merge_but_neighbours_stay():
    df = pd.DataFrame({
        "pld_id": ["a", "b", "c"], "name": ["Tower", "Tower", "Other"], "street": [None] * 3, "btr": [False, True, False],
        "homes": [200, 190, 120],
        "completed": pd.to_datetime(["2024-01-01", "2023-01-01", "2024-01-01"]), "decided": pd.to_datetime(["2020-01-01"] * 3),
    })
    g = gpd.GeoDataFrame(df, geometry=gpd.points_from_xy([0, 20, 30], [0, 0, 0]), crs="EPSG:27700")
    out = merge_duplicates(g)
    assert sorted(out.pld_id) == ["a", "c"]
    assert out.set_index("pld_id").btr["a"]  # inherits the amendment's flag
