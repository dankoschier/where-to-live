"""Shared paths, config loading and download helpers."""

from __future__ import annotations

import logging
import os
import time
from pathlib import Path

import requests
import yaml

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "data" / "raw"
INTERIM = ROOT / "data" / "interim"
WEB_DATA = ROOT / "web" / "public" / "data"

WGS84 = "EPSG:4326"
BNG = "EPSG:27700"  # British National Grid, metres; used for all metric math

TFL_API = "https://api.tfl.gov.uk"

for d in (RAW, INTERIM, WEB_DATA):
    d.mkdir(parents=True, exist_ok=True)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s: %(message)s", datefmt="%H:%M:%S")


def log(name: str) -> logging.Logger:
    return logging.getLogger(name)


def merge(base: dict, override: dict) -> dict:
    """Recursively merge `override` into a copy of `base` (nested dicts merge, everything else replaces)."""
    out = dict(base)
    for k, v in override.items():
        out[k] = merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def load_config() -> dict:
    """config.yaml, with the optional private config.local.yaml (gitignored) merged over it."""
    with open(ROOT / "config.yaml") as f:
        cfg = yaml.safe_load(f)
    local = ROOT / "config.local.yaml"
    if local.exists():
        with open(local) as f:
            cfg = merge(cfg, yaml.safe_load(f) or {})
    return cfg


def tfl_params(**params) -> dict:
    key = os.environ.get("TFL_APP_KEY")
    if key:
        params["app_key"] = key
    return params


def get_json(url: str, params: dict | None = None, retries: int = 5):
    for attempt in range(retries):
        r = requests.get(url, params=params, timeout=60)
        if r.status_code == 429 or r.status_code >= 500:
            retry_after = r.headers.get("Retry-After", "")
            time.sleep(float(retry_after) if retry_after.isdigit() else 5 * 2**attempt)
            continue
        r.raise_for_status()
        return r.json()
    raise RuntimeError(f"giving up on {url} after {retries} attempts")


def download(url: str, dest: Path, force: bool = False) -> Path:
    """Download url to dest once; later calls reuse the cached file."""
    if dest.exists() and not force:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    log("download").info("GET %s", url)
    with requests.get(url, stream=True, timeout=120) as r:
        r.raise_for_status()
        with open(tmp, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
    tmp.rename(dest)
    return dest
