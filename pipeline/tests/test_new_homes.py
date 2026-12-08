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


def test_developers_name_matching_records_and_add_the_rest():
    from cities.london.new_homes import attach_developers

    recs = pd.DataFrame({
        "pld_id": ["k1", "k2", "x"], "name": ["Kidbrooke Village Phase 4", "Block B", "Other"],
        "description": ["", "Phase 5 of Kidbrooke Village", ""], "btr": [False, False, False], "homes": [300, 200, 80],
    })
    g = gpd.GeoDataFrame(recs, geometry=gpd.points_from_xy([0, 400, 5000], [0, 0, 0]), crs="EPSG:27700")
    to_ll = lambda x, y: gpd.GeoSeries(gpd.points_from_xy([x], [y]), crs="EPSG:27700").to_crs(4326).iloc[0]  # noqa: E731
    k, far, near = to_ll(200, 0), to_ll(20000, 0), to_ll(5050, 0)
    devs = pd.DataFrame({
        "company": ["Berkeley Group", "Get Living", "Get Living"], "brand": ["Berkeley Homes", "Get Living", "Get Living"],
        "kind": ["developer", "landlord", "landlord"], "name": ["Kidbrooke Village", "Somewhere Far", "Next Door"],
        "url": ["https://a", "https://b", "https://c"], "lon": [k.x, far.x, near.x], "lat": [k.y, far.y, near.y],
    })
    out = attach_developers(g, devs).set_index("pld_id")
    assert out.loc[["k1", "k2"], "developer"].tolist() == ["Berkeley Homes", "Berkeley Homes"]
    assert out.loc["x", "developer"] == "Get Living" and out.loc["x", "btr"]  # the nearest record, now built to rent
    assert out.loc["dev-get-living-somewhere-far", "btr"]  # no record near: a point of its own
