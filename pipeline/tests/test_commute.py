from cities.london.metrics.commute import best_journey


def leg(mode: str, name: str | None = None) -> dict:
    return {"mode": {"id": mode, "name": mode}, "routeOptions": [{"name": name or mode}]}


def journey(minutes: int, *modes: str) -> dict:
    return {"duration": minutes, "legs": [leg(m) for m in modes]}


def test_takes_the_fastest_journey_even_if_it_is_a_walk():
    resp = {"journeys": [journey(14, "walking"), journey(20, "walking", "tube", "walking")]}
    assert best_journey(resp) == {"minutes": 14, "changes": 0, "route": "Walk"}


def test_takes_public_transport_when_it_is_faster():
    resp = {"journeys": [journey(25, "walking"), journey(12, "walking", "tube", "walking")]}
    assert best_journey(resp)["minutes"] == 12


def test_counts_changes_between_rides():
    resp = {"journeys": [journey(30, "walking", "overground", "walking", "tube", "walking")]}
    assert best_journey(resp)["changes"] == 1


def test_no_journeys():
    assert best_journey({})["minutes"] is None
