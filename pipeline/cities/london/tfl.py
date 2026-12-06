"""TfL Unified API helpers (London only)."""

from __future__ import annotations

import os

TFL_API = "https://api.tfl.gov.uk"


def tfl_params(**params) -> dict:
    """Request parameters, plus TFL_APP_KEY from the environment when set (higher rate limits)."""
    key = os.environ.get("TFL_APP_KEY")
    if key:
        params["app_key"] = key
    return params
