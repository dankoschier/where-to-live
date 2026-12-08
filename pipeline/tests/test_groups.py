import pandas as pd

from homemap.metrics.groups import combine, percentile


def test_percentile_direction_and_ties():
    s = pd.Series([1.0, 2.0, 2.0, 4.0, None])
    assert percentile(s, "higher").tolist()[:4] == [0.0, 50.0, 50.0, 100.0]
    assert percentile(s, "lower").tolist()[:4] == [100.0, 50.0, 50.0, 0.0]
    assert pd.isna(percentile(s, "higher").iloc[4])


def test_combine_averages_available_measures():
    df = pd.DataFrame({"a": [1, 2, 3], "b": [30, None, 10], "c": [None, None, None]})
    out = combine(df, {"a": "higher", "b": "lower", "c": "higher"})
    # row 0: a=0, b=0 -> 0; row 1: only a=50 -> 50; row 2: a=100, b=100 -> 100
    assert out.tolist() == [0.0, 50.0, 100.0]


def test_combine_weights_and_all_missing():
    df = pd.DataFrame({"a": [1, 2], "b": [1, 2], "c": [None, None]})
    assert combine(df, {"a": "higher", "b": ["lower", 3]}).tolist() == [75.0, 25.0]
    assert combine(df, {"c": "higher"}).isna().all()
