from homemap.util import merge


def test_merge_overrides_nested_values_and_keeps_the_rest():
    base = {"destinations": {"a": {"name": "Office A", "location": ""}, "b": {"name": "Office B", "location": ""}}, "walk": {"minutes": 15}}
    local = {"destinations": {"a": {"location": "51.5,-0.1"}}}
    out = merge(base, local)
    assert out["destinations"]["a"] == {"name": "Office A", "location": "51.5,-0.1"}
    assert out["destinations"]["b"] == {"name": "Office B", "location": ""}
    assert out["walk"] == {"minutes": 15}
    assert base["destinations"]["a"]["location"] == ""  # base untouched


def test_merge_replaces_non_dict_values():
    assert merge({"modes": ["tube"]}, {"modes": ["dlr"]}) == {"modes": ["dlr"]}
