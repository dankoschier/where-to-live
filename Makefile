PY := cd pipeline && uv run python -m

.PHONY: data stations osm catchments metrics export search check test dev build

## Full data build (cached downloads make reruns fast)
data: stations osm catchments metrics export search

stations:
	$(PY) lhm.stations

osm:
	$(PY) lhm.osm

catchments:
	$(PY) lhm.catchments

metrics:
	$(PY) lhm.metrics.crime
	$(PY) lhm.metrics.housing
	$(PY) lhm.metrics.schools
	$(PY) lhm.metrics.environment
	$(PY) lhm.metrics.amenities
	$(PY) lhm.metrics.character
	$(PY) lhm.metrics.commute

export:
	$(PY) lhm.export

## Place, postcode and school names for the search box
search:
	$(PY) lhm.search
	$(PY) lhm.school_details

## Sanity checks on the generated data
check:
	$(PY) lhm.check

test:
	cd pipeline && uv run pytest -q
	cd web && npm test

dev:
	cd web && npm run dev

build:
	cd web && npm run build
