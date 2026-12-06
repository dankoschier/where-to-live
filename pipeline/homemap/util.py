"""Shared paths, config loading and download helpers.

Everything is per city. The city comes from the HOMEMAP_CITY environment variable (default "london"),
which `python -m homemap.run --city <city>` and `make data CITY=<city>` set. Each city has:
- pipeline/cities/<city>/config.yaml (committed) and config.local.yaml (gitignored, private values)
- data/<city>/raw (downloads) and data/<city>/interim (step outputs)
- web/public/data/<city>/ (what the web app loads)
"""

from __future__ import annotations

import logging
import os
import time
from pathlib import Path

import requests
import yaml

ROOT = Path(__file__).resolve().parents[2]
CITY = os.environ.get("HOMEMAP_CITY", "london")
CITY_DIR = ROOT / "pipeline" / "cities" / CITY
RAW = ROOT / "data" / CITY / "raw"
INTERIM = ROOT / "data" / CITY / "interim"
WEB_DATA = ROOT / "web" / "public" / "data" / CITY

WGS84 = "EPSG:4326"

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


def load_config(city_dir: Path | None = None) -> dict:
    """The city's config.yaml, with its optional private config.local.yaml (gitignored) merged over it."""
    d = city_dir or CITY_DIR
    path = d / "config.yaml"
    if not path.exists():
        raise FileNotFoundError(f"no config for city {d.name!r}: expected {path}")
    with open(path) as f:
        cfg = yaml.safe_load(f)
    local = d / "config.local.yaml"
    if local.exists():
        with open(local) as f:
            cfg = merge(cfg, yaml.safe_load(f) or {})
    return cfg


# projected CRS in metres used for all area and distance maths (London: British National Grid)
CRS = load_config().get("crs", "EPSG:3857")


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


def download(url: str, dest: Path, force: bool = False, verify: bool | str = True) -> Path:
    """Download url to dest once; later calls reuse the cached file.

    `verify` goes to requests: False, or the path of a CA bundle for servers whose certificate chain
    isn't in certifi's (e.g. Brazil's ICP-Brasil chain).
    """
    if dest.exists() and not force:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    log("download").info("GET %s", url)
    with requests.get(url, stream=True, timeout=120, verify=verify) as r:
        r.raise_for_status()
        with open(tmp, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
    tmp.rename(dest)
    return dest
