# Which city to build (pipeline/cities/<city>/config.yaml)
CITY ?= london
PY := cd pipeline && HOMEMAP_CITY=$(CITY) uv run python -m

.PHONY: data step check test dev build

## Full data build for CITY: runs the steps listed in its config (cached downloads make reruns fast)
data:
	$(PY) homemap.run --city $(CITY)

## One step, e.g. make step S=cities.london.metrics.crime
step:
	$(PY) $(S)

## Sanity checks on the generated data
check:
	$(PY) homemap.check

test:
	cd pipeline && uv run pytest -q
	cd web && npm test

dev:
	cd web && npm run dev

build:
	cd web && npm run build
