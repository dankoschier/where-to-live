# Where should we live?

Interactive maps of where to live, scored on what matters to you, at https://dankoschier.github.io/where-to-live/. You set how much each factor matters (0 to 10 bars each), and the map, the ranking and the area details update instantly.

- **London** (`/london/`): everywhere within a 15-minute walk of London's 389 Tube, Overground, Elizabeth line and DLR stations.
- **Rio de Janeiro** (`/rio/`): all 167 bairros of the city, each described by where its residents live.

A switcher at the top of the panel moves between the cities, and each keeps its own settings. The bare address opens the
city used last on that device (London the first time).

## Quick start

```bash
brew install uv           # Python env manager (the pipeline pins Python 3.12)
cd web && npm install && cd ..
make data                 # London: downloads open data and builds web/public/data/london (cached after the first run)
make dev                  # http://localhost:5173 (opens /london/; Rio at /rio/)
```

Rio: `make data CITY=rio` also needs `brew install osmium-tool openjdk@21` (clipping the OSM extract, and Java 21 for the
r5py router).

Optional: `export TFL_APP_KEY=...` (free from api-portal.tfl.gov.uk) before `make data` for faster commute queries.

Commute destinations: `pipeline/cities/london/config.yaml` only holds neutral names ("Office A", "Office B"). Put the
real locations in a `config.local.yaml` next to it, which is gitignored and merged over `config.yaml`:

```yaml
destinations:
  a: {location: "<lat>,<lon>"}
  b: {location: "<lat>,<lon>"}
```

## Publishing (GitHub Pages)

The site is static, so GitHub Pages hosts it. `.github/workflows/pages.yml` runs the web tests, builds `web/` and
deploys `web/dist` on every push to `main`. The site moved from `london-home-map` in December 2026; a one-page repo of
that name forwards the old address, settings included. The data pipeline doesn't run in CI: the generated files in
`web/public/data/<city>/` are committed. To refresh the data, run `make data CITY=<city>` locally, commit that folder and push.

## How it works

### Framework and cities

The app is a small framework with one folder per city:

| Part | Shared core | Per city |
|---|---|---|
| Pipeline | `pipeline/homemap/`: config and paths, OSM extract, walking catchments, export, search, checks, green space, amenities | `pipeline/cities/<city>/`: `config.yaml` (steps, CRS, boundary, settings), city-only steps and metrics |
| Web | `web/src/core/`: map, panel, cards, scoring, URL state, search, phone sheets, palettes | `web/src/cities/<city>/`: a `CityConfig` (factors, options, limits, toggles, wording, plugins) and the page entry |
| Data | | `data/<city>/{raw,interim}` (gitignored), `web/public/data/<city>/` (published) |

- `make data CITY=<city>` runs the steps listed in that city's config. Use `make step CITY=<city> S=<module>` for one step,
  and `make check CITY=<city>` to check the output.
- Every city publishes `areas.geojson` (one polygon per area, with `id`, `name`, `lon`/`lat`, tags and every metric
  column), `meta.json` and `search.json`, plus any extra files its config uses (London: `lines.geojson`, `schools.geojson`,
  `school_details.json`, `new_homes.geojson`, `new_homes_details.json`).
- A city can show point layers next to its areas (`pois` in its config, one `PoiPlugin` each: London has schools as dots
  and new-build blocks as squares). Each draws its points for the selected area, a section in the area's card, its own
  card, and optionally search results.
- The web app is one page per city, each in its own folder (`london/index.html`, `rio/index.html`), listed in
  `web/src/cities/index.ts`, which drives both the build and the city switcher. The root `index.html` only forwards to
  a city (`web/src/root.ts`).
- `web/src/core/city.ts` documents the `CityConfig` contract. London's config, in `web/src/cities/london/config.ts`, is
  the full example.

**London pipeline** (`pipeline/cities/london/config.yaml` lists the steps). Each step caches its output in `data/london/interim`.

| Step | What it does |
|---|---|
| `cities.london.stations` | Fetches stations from the TfL API. It merges interchanges (hub code, or same name within 250 m) and keeps those inside Greater London. |
| `homemap.osm` | Reads the city's Geofabrik extract. It produces the walking network (same rules as OSMnx `walk`), public green space and amenities. |
| `homemap.catchments` | Runs a multi-source Dijkstra search from the station point and its entrances, 15 min × 80 m/min = 1.2 km along streets. The reached streets (partial edges included) are buffered by 40 m, merged and simplified. |
| `cities.london.metrics.*`, `homemap.metrics.amenities` | Compute the per-catchment measures below. |
| `homemap.metrics.groups` | Combines measures into the app's factors (config `groups`): each measure's percentile among the stations, averaged. |
| `cities.london.developers` | Reads the London developments that developers and rental landlords list on their own sites (config `developers`): see below. |
| `cities.london.new_homes` | New-build blocks of flats from the GLA's Planning London Datahub (config `new_homes`), named after those companies: see below. They are shown, never scored. |
| `homemap.export` | Writes `areas.geojson` and `meta.json` to `web/public/data/london`. |
| `cities.london.extras` | Writes the rail lines and the schools layer. |
| `homemap.search` | Builds the search index: OpenStreetMap place names, plus London's postcode districts and sectors (Code-Point Open), all state schools and the new-build blocks. |
| `cities.london.school_details` | Writes `school_details.json`: per-school facts, Ofsted grades and GCSE results for the school cards. |
| `homemap.check` (`make check`) | Sanity checks: catchment sizes, missing values, best and worst stations per metric. |

| Metric | Source | Value |
|---|---|---|
| Safety | data.police.uk, last 12 months (Met + City) | Crimes per km² per year, weighted by type (London config) |
| Primary schools | GIAS + Ofsted management information | Pupil-weighted Ofsted score (1–5). Report cards and older grades are put on one scale. |
| Secondary schools | GIAS + DfE KS4 performance | Pupil-weighted Attainment 8. Progress 8 isn't published for 2024/25 or 2025/26. |
| Affordability | HM Land Registry Price Paid (24 months) + OS Code-Point Open | Median price for flats, houses or all sales |
| Green space | OpenStreetMap | Share of the catchment that is public parks, commons, woods and heath |
| Air quality | GLA LAEI 2022 (20 m grid) | Mean annual NO₂ |
| Amenities | OpenStreetMap | log(1 + weighted count of cafés, restaurants, pubs, supermarkets, gyms, pharmacies, GPs) |
| Commute | TfL Journey Planner | Public transport or walking (no cycling or driving), arriving 09:00 on a weekday at each destination in the London config. The fastest journey wins, so a short walk counts when it's quicker. |
| City centre | TfL Journey Planner | Public transport or walking to Charing Cross (`centre` in the London config), weekday off-peak, arriving 13:00 |
| London character | VOA council tax stock of properties (build period per LSOA, ONS boundaries); planning.data.gov.uk conservation areas; OpenStreetMap brand tags | How established rather than newly built: half from the age of the homes (share built before 1945 for, since 2000 against, area-weighted from LSOAs), a quarter from the share of the walk in conservation areas, a quarter from the share of independent cafés, restaurants, pubs and bars. Each part is a percentile across stations. |

If a catchment has fewer than 2 rated schools, the school metrics use the nearest 3 within 2 km.

The app shows seven factors: Safety, Schools (primary and secondary), Affordability, Green & clean air (green space
and air quality), Convenience (amenities and the city centre), Commute and London character. A combined factor
averages its two measures' percentiles, and the station card shows each measure on its own line.

**Rio pipeline** (`pipeline/cities/rio/config.yaml` lists the steps and documents every source). Each step caches its output in `data/rio/interim`.

| Step | What it does |
|---|---|
| `cities.rio.bairros` | The city's 167 bairros (IPP) and the 13,782 census tracts of 2022 (IBGE, via the city GIS). Tracts with at least 1,000 residents per km² form each bairro's lived-in footprint; label points sit inside it. |
| `cities.rio.osm_clip`, `homemap.osm`, `cities.rio.osm_extra` | Cut the city from Geofabrik's south-east Brazil extract with osmium (no ready-made extract covers the whole city), then green space, amenities, beaches, schools and rail/BRT lines. |
| `cities.rio.rail_gtfs` | An approximate GTFS for Metrô, SuperVia and VLT, which publish no timetables: stations from the city's maps in running order, typical off-peak headways and average speeds (config `rail`). |
| `cities.rio.metrics.*` | The per-bairro metrics below. |
| `homemap.export`, `cities.rio.extras`, `homemap.search` | `areas.geojson`, `meta.json`, the lines overlay, the schools layer (`schools.geojson`), each bairro's schools for its card (`bairro_schools.json`) and the search index. |

Most Rio figures are worked out per census tract and averaged per bairro weighted by residents, so a bairro that is
mostly forest, massif or lagoon (Alto da Boa Vista, Barra) is described by where its people live.

The app has six factors. Four combine two measures each: every measure is ranked among the bairros and the two
percentiles are averaged (`cities.rio.metrics.groups`), and the bairro card shows both measures.

| Factor | Measures | Sources |
|---|---|---|
| Safety | Weighted crimes per 1,000 residents, each tract taking its precinct's rate (left out for the 21 bairros where most residents live in favelas); shootings a year within 500 m of where people live | ISP-RJ monthly records by police precinct (CISP), 12 months; Fogo Cruzado, 24 months |
| Affordability | R$/m² to buy (bairros with 10+ sales) or rent, switchable. Rent is published for about 30 bairros; the rest are estimated from sale price (a log-log fit on the published ones, leave-one-out error 12% median) | City ITBI records (sales, 24 months); QuintoAndar/Imovelweb rent index (`pipeline/cities/rio/data/rent.csv`) |
| Schools | One kind at a time, switchable. International: travel time to the nearest of ten. Private: private primary/secondary schools in the bairro and its neighbours per km² lived in. Public: pupil-weighted IDEB, years 1–5 and 6–9, each against the city mean. A school counts for the bairro its position is in | OpenStreetMap positions of the schools listed in the config; INEP Censo Escolar 2024; INEP IDEB 2023 by school; the city's municipal schools layer and address locator (positions) |
| Beach & green | Travel time to the nearest ocean beach; share of the footprint plus 500 m that is public green space | OpenStreetMap (beaches listed in the config) |
| Convenience | log(1 + weighted amenities per km² of footprint); travel time to Carioca | OpenStreetMap |
| Heat & hazards | Median summer land surface temperature where people live; share of residents in high (1) or medium (½) flood and landslide risk areas | Landsat 8/9 (Planetary Computer); CPRM flood susceptibility (2017); GeoRio landslide susceptibility |

Travel times come from r5py on OpenStreetMap, the city's bus and BRT GTFS and the approximate rail feed, from
resident-weighted origins in each bairro: public transport or walking leaving 13:00 on a weekday, or free-flow car.

"Rule out" hides bairros above a limit:
- **Price:** sale price or rent, as one slider that follows the buy/rent switch.
- **Shootings nearby:** shootings a year within 500 m of where people live.
- **Favela residents:** the share living in census tracts that IBGE (2022) classes as favelas and urban communities, down to none.
- **Time to Centro.**

**Schools** work as in London: a selected bairro shows its schools and those of the bairros next door as dots
(private, public, international), so you can see how far the nearest good ones are. Its card lists them by kind,
the bairro's own first and the ones next door folded below (public schools by IDEB), and each school opens a card of
its own with its years, IDEB for public schools, its address and a Google Maps link. Search finds them too. The school census has addresses but no
coordinates, so `cities.rio.school_points` places them:
- **Municipal schools:** exact positions from the city's own schools layer, matched on the designation that starts
  each census name.
- **Other schools:** the city's address locator. A house-number match is kept within 1.5 km of the census bairro,
  since the census often names a neighbouring or older, bigger bairro ("Jacarepaguá" for a school in Taquara). A
  street-only match is kept only inside the census bairro, and its card says the position is approximate.
- **Where a school counts:** for the bairro its position is in, in the card and in the Schools factor alike.
- **Coverage:** 87% of the 2,558 listed schools are placed. The rest stay in the card list, ringed, and open a map
  search. Answers are cached in `data/rio/raw/geocode/`.

**Web app** (`web/`): Vite, TypeScript and MapLibre GL on the OpenFreeMap basemap. No server and no API keys.

**Scoring** (`web/src/core/scoring.ts`):
- Each metric is converted to a percentile rank across stations, flipped where lower is better.
- The score is the weighted mean of those percentiles.
- Colours follow rank among the stations in play, so each colour covers about the same number of stations. Four palettes are available from the legend.
- Where catchments overlap, the best station is drawn on top, so every point shows the best station you can walk to.
- Limits (maximum price, maximum commute) grey stations out and drop them from the ranking.
- Networks (Tube, Overground, Elizabeth line, DLR) can be switched off. That hides stations served only by switched-off networks; interchanges stay while any of their networks is on. Scores don't change, only who is in the ranking and the colour scale. Journey times still use every network.
- The whole view is stored in the URL hash, so you can bookmark or share it.

Every factor has an “i” next to it in the app with a short note on how it's worked out.

**Search** (`web/src/core/fuzzy.ts`, `web/src/core/search.ts`): fuzzy matching over stations, areas, schools and postcodes, tolerant of typos and half-typed words. Picking a place drops a pin and selects the best station within walking distance. Press `/` to jump to the search box.

**School cards** (`web/src/cities/london/schools.ts`, `poi.ts`): click a school dot on the map, a school in a station's card, or a school in search. The card shows the latest Ofsted grades (report card or older graded inspection), GCSE results against the London average, size, the stations within walking distance, and links to the school's Ofsted reports, its GOV.UK profile and its website. The details file is loaded the first time a school is opened.

**New-build blocks** (`pipeline/cities/london/new_homes.py`, `web/src/cities/london/homes.ts`): squares on the map for a
selected station, a list in its card, and a card of their own with the homes, bedrooms, what was approved, the stations
in reach and a search for flats to rent there. They come from the GLA's Planning London Datahub, through the public
guest API its own map uses (one request, cached in `data/london/raw/pld`):
- **Which blocks:** completed since 2015, 50 homes or more, newly built (no office conversions), and mostly flats (not
  houses, student rooms or co-living).
- **Built to rent** (filled squares): homes marked "market for rent", discount market rent as the only affordable
  tenure (the London Plan's build-to-rent kind), or a description that says so. Only records from about 2020 on carry
  the tenure, so many older rental blocks (much of Wembley Park, for one) show as ordinary new builds.
- **One per building:** amendments and re-permissions of one scheme sit at the same spot, so records within 60 m with
  about the same number of homes are merged, keeping the newest. Records placed at the grid's origin move to their
  postcode.
- **Who built or lets it:** `cities.london.developers` reads the site index of each company in the config (Berkeley
  Group and its brands, Ballymore, Get Living, Quintain Living, Grainger, Greystar, Essential Living, Fizzy, Uncle).
  It respects robots.txt, waits between pages and caches them in `data/london/raw/developers`. From each development
  page it takes a name and a position: coordinates if the page has them, else its most frequent valid London postcode.
  A position that recurs on most of a company's pages (a footer office, one pin for a whole estate) is ignored.
- **Matching:** a development names the records within 700 m that use its name, or else the nearest record within
  150 m; a bare street name matches by distance only. A landlord's block counts as built to rent and shows the
  building's name. Developments no record matches (some still being built, like London Dock) get a square of their
  own, without a year or size. Barratt London, Mount Anvil and Folio aren't included: their pages give no address
  that can be read, or the site didn't answer.

## Caveats

- Crime density is per km², so busy centres such as the West End score low partly because of footfall rather than residents' risk.
- The OSM extract stops at the Greater London boundary, so catchments of stations on the edge (Grange Hill, Chingford, Upminster…) lose streets outside London.
- Primary school quality uses Ofsted, not KS2 results. School-level KS2 data is only on the Find and Compare Schools site, which blocks scripted downloads.
- Journey times are for one fixed weekday (09:00 for commutes, 13:00 for the centre) and start at the station, so they don't include the walk to it.

Rio:

- Crime is only published per police precinct (42 in the city), so bairros in a precinct share its rate, and
  per-resident rates are high in commercial bairros with few residents (Centro, Lapa). Police records miss most crime
  where armed groups are in control (Rocinha's precinct records 1/75 of the city's robbery rate), so Safety leaves out
  the 21 bairros where most residents live in favela tracts; Shootings covers them. Militia areas see fewer shootings
  than their control would suggest.
- Big bairros (Barra, Jacarepaguá, Campo Grande, Guaratiba) are averaged as one area, and favelas inside formal bairros
  disappear into the average. Ruling out bairros by favela share works per bairro, so a bairro with few favela
  residents can still border a large favela.
- Rents are only published for about 30 bairros, from a commercial index's lists. The rest are estimated from sale
  prices: too low where flats are small or let short-term (Centro, Santa Teresa), too high where they're big (Lagoa).
- Metrô, SuperVia and VLT times come from an approximate timetable; car times ignore traffic. Ferries aren't routed,
  so Paquetá has no travel times, and trips over 2½ hours count as unreachable (Grumari to Centro).
- OpenStreetMap is less complete in the Zona Norte, the Zona Oeste and favelas, which lowers their amenity counts.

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

Rio:

- Prefeitura da Cidade do Rio de Janeiro / Instituto Pereira Passos (data.rio, ODbL): bairros, census tracts as
  republished by the city, ITBI transactions, station and line maps, GeoRio landslide susceptibility, CPRM flood
  susceptibility as hosted by the city.
- IBGE Censo Demográfico 2022. INEP: Censo Escolar 2024 microdata, IDEB 2023. ISP-RJ (Instituto de Segurança Pública).
- Shootings: Instituto Fogo Cruzado (fogocruzado.org.br). Its API needs an approved account: set `FOGO_CRUZADO_EMAIL`
  and `FOGO_CRUZADO_PASSWORD` before `make data CITY=rio`. Only per-bairro totals are published.
- SMTR (Secretaria Municipal de Transportes) GTFS. Rents: Índice de Aluguel QuintoAndar/Imovelweb (published figures).
- Landsat 8/9 courtesy of the U.S. Geological Survey, via Microsoft Planetary Computer.
