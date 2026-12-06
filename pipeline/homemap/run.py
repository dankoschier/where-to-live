"""Run a city's pipeline: every step listed under `steps` in its config, in order.

    python -m homemap.run --city london              # the whole pipeline
    python -m homemap.run --city london homemap.export cities.london.extras   # just these steps

Each step is a module with a main(). Steps cache their downloads and outputs under data/<city>/,
so reruns only redo what's missing.
"""

from __future__ import annotations

import argparse
import importlib
import os
import time


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--city", default=os.environ.get("HOMEMAP_CITY", "london"))
    ap.add_argument("steps", nargs="*", help="module names to run instead of the configured list")
    args = ap.parse_args()
    # paths and config are resolved per city at import time, so set the city before importing anything
    os.environ["HOMEMAP_CITY"] = args.city
    from .util import load_config, log

    L = log("run")
    steps = args.steps or load_config()["steps"]
    for step in steps:
        t = time.time()
        L.info("== %s", step)
        importlib.import_module(step).main()
        L.info("   %s done in %.0f s", step, time.time() - t)


if __name__ == "__main__":
    main()
