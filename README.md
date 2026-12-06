# London Home Map

An interactive map of everywhere within a 15-minute walk of London's 389 Tube, Overground, Elizabeth line and DLR stations, scored on what matters to you. You set how much each factor matters (0–5 bars each), and the map, the ranking and the station details update instantly.

## Quick start

```bash
brew install uv           # Python env manager (the pipeline pins Python 3.12)
cd web && npm install && cd ..
make data                 # downloads open data and builds web/public/data (cached after the first run)
make dev                  # http://localhost:5173
```

Optional: `export TFL_APP_KEY=...` (free from api-portal.tfl.gov.uk) before `make data` for faster commute queries.

Commute destinations: `config.yaml` only holds neutral names ("Office A", "Office B"). Put the real locations in a
`config.local.yaml` next to it, which is gitignored and merged over `config.yaml`:

```yaml
destinations:
  a: {location: "<lat>,<lon>"}
  b: {location: "<lat>,<lon>"}
```

## Publishing (GitHub Pages)

The site is static, so GitHub Pages hosts it. `.github/workflows/pages.yml` runs the web tests, builds `web/` and
deploys `web/dist` on every push to `main`. The data pipeline doesn't run in CI: the generated files in
`web/public/data` are committed. To refresh the data, run `make data` locally, commit `web/public/data` and push.

## How it works

**Pipeline** (`pipeline/lhm`, run with `make data`). Each step caches its output in `data/interim`.

| Step | What it does |
|---|---|
| `stations` | Fetches stations from the TfL API. It merges interchanges (hub code, or same name within 250 m) and keeps those inside Greater London. |
| `osm` | Reads the Geofabrik Greater London extract. It produces the walking network (same rules as OSMnx `walk`), public green space and amenities. |
| `catchments` | Runs a multi-source Dijkstra search from the station point and its entrances, 15 min × 80 m/min = 1.2 km along streets. The reached streets (partial edges included) are buffered by 40 m, merged and simplified. |
| `metrics.*` | Computes the per-catchment metrics below. |
| `export` | Writes GeoJSON and JSON to `web/public/data`. |
| `search` | Builds the search index: OpenStreetMap place names, postcode districts and sectors (Code-Point Open) and all London state schools. Also writes `school_details.json` (`lhm.school_details`): per-school facts, Ofsted grades and GCSE results for the school cards. |
| `check` | Sanity checks: catchment sizes, missing values, best and worst stations per metric. |

| Metric | Source | Value |
|---|---|---|
| Safety | data.police.uk, last 12 months (Met + City) | Crimes per km² per year, weighted by type (`config.yaml`) |
| Primary schools | GIAS + Ofsted management information | Pupil-weighted Ofsted score (1–5). Report cards and older grades are put on one scale. |
| Secondary schools | GIAS + DfE KS4 performance | Pupil-weighted Attainment 8. Progress 8 isn't published for 2024/25 or 2025/26. |
| Affordability | HM Land Registry Price Paid (24 months) + OS Code-Point Open | Median price for flats, houses or all sales |
| Green space | OpenStreetMap | Share of the catchment that is public parks, commons, woods and heath |
| Air quality | GLA LAEI 2022 (20 m grid) | Mean annual NO₂ |
| Amenities | OpenStreetMap | log(1 + weighted count of cafés, restaurants, pubs, supermarkets, gyms, pharmacies, GPs) |
| Commute | TfL Journey Planner | Public transport or walking (no cycling or driving), arriving 09:00 on a weekday at each destination in `config.yaml`. The fastest journey wins, so a short walk counts when it's quicker. |
| City centre | TfL Journey Planner | Public transport or walking to Charing Cross (`centre` in `config.yaml`), weekday off-peak, arriving 13:00 |
| London character | VOA council tax stock of properties (build period per LSOA, ONS boundaries); planning.data.gov.uk conservation areas; OpenStreetMap brand tags | How established rather than newly built: half from the age of the homes (share built before 1945 for, since 2000 against, area-weighted from LSOAs), a quarter from the share of the walk in conservation areas, a quarter from the share of independent cafés, restaurants, pubs and bars. Each part is a percentile across stations. |

If a catchment has fewer than 2 rated schools, the school metrics use the nearest 3 within 2 km.

**Web app** (`web/`): Vite, TypeScript and MapLibre GL on the OpenFreeMap basemap. No server and no API keys.

**Scoring** (`web/src/scoring.ts`):
- Each metric is converted to a percentile rank across stations, flipped where lower is better.
- The score is the weighted mean of those percentiles.
- Colours follow rank among the stations in play, so each colour covers about the same number of stations. Four palettes are available from the legend.
- Where catchments overlap, the best station is drawn on top, so every point shows the best station you can walk to.
- Limits (maximum price, maximum commute) grey stations out and drop them from the ranking.
- Networks (Tube, Overground, Elizabeth line, DLR) can be switched off. That hides stations served only by switched-off networks; interchanges stay while any of their networks is on. Scores don't change, only who is in the ranking and the colour scale. Journey times still use every network.
- The whole view is stored in the URL hash, so you can bookmark or share it.

Every factor has an “i” next to it in the app with a short note on how it's worked out.

**Search** (`web/src/fuzzy.ts`, `web/src/search.ts`): fuzzy matching over stations, areas, schools and postcodes, tolerant of typos and half-typed words. Picking a place drops a pin and selects the best station within walking distance. Press `/` to jump to the search box.

**School cards** (`web/src/school.ts`): click a school dot on the map, a school in a station's card, or a school in search. The card shows the latest Ofsted grades (report card or older graded inspection), GCSE results against the London average, size, the stations within walking distance, and links to the school's Ofsted reports, its GOV.UK profile and its website. The details file is loaded the first time a school is opened.

## Caveats

- Crime density is per km², so busy centres such as the West End score low partly because of footfall rather than residents' risk.
- The OSM extract stops at the Greater London boundary, so catchments of stations on the edge (Grange Hill, Chingford, Upminster…) lose streets outside London.
- Primary school quality uses Ofsted, not KS2 results. School-level KS2 data is only on the Find and Compare Schools site, which blocks scripted downloads.
- Journey times are for one fixed weekday (09:00 for commutes, 13:00 for the centre) and start at the station, so they don't include the walk to it.

## Data licences

- Contains public sector information licensed under the Open Government Licence v3.0: Police.uk, DfE (GIAS, KS4),
  Ofsted, HM Land Registry Price Paid Data, VOA Council Tax stock of properties, ONS boundaries, GLA/LAEI air quality,
  planning.data.gov.uk conservation areas.
- Powered by TfL Open Data. Contains OS data © Crown copyright and database right.
- OS Code-Point Open: contains OS data © Crown copyright and database right; Royal Mail data © Royal Mail copyright
  and database right; National Statistics data © Crown copyright and database right.
- Map data © OpenStreetMap contributors, available under the Open Database Licence (ODbL). The green space, amenity,
  place name and independent-shop figures are derived from OpenStreetMap and are shared under the ODbL too.
- Basemap: OpenFreeMap (OpenMapTiles schema).
