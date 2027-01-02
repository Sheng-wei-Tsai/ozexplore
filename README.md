# OzExplore

A map of Australia's mineral deposits and mining tenements that keeps working without
signal, built on public government data.

**What works today**

- A national online map at `/national`, served as vector tiles by the Go and PostGIS API.
- A regional atlas you can download and use offline. It covers sites in Queensland, Western Australia, Victoria, Tasmania and New South Wales, with permit outlines for Queensland only.
- A field notebook for observation points, sample bags and photos, with an export for QGIS.

There is no public deployment yet, so you run it locally. It has been tested in phone-sized browsers, but not yet on physical phones.

## Why

Exploration geologists work in the field with patchy signal and need to see what's
been found, and who holds the ground, quickly. Typical web maps send every polygon to
the browser as GeoJSON and filter it there, which gets slow once there are thousands
of overlapping tenements, and many tools cover one state only.

OzExplore takes a different approach:

| Problem | Approach |
|---|---|
| Map lags with many overlapping polygons | **Vector tiles** generated in PostGIS (`ST_AsMVT`) and drawn on the GPU by MapLibre GL. The browser only ever holds the features in view, already clipped and simplified for the zoom level |
| Filtering in the browser re-renders everything | Filters run **in the database** against indexed columns; each filter combination is its own cacheable tile URL |
| One state only | One schema for **all states and territories**; each source has an ingest mapping |
| No signal in the field | **Offline packs**: each region's sites in one compressed JSON file, kept in the browser's cache. A service worker keeps the app itself available |

## Architecture

```mermaid
flowchart LR
  subgraph Sources[Public data, CC BY]
    GA[Geoscience Australia<br/>mineral deposits]
    ST[State tenement<br/>services]
  end
  GA --> I[cmd/ingest<br/>GeoJSON + mapping]
  ST --> I
  I --> DB[(PostGIS<br/>pre-projected EPSG:3857<br/>GiST + trigram indexes)]
  DB --> API[cmd/api in Go<br/>/tiles/{layer}/{z}/{x}/{y}<br/>/search · /deposits/{id}]
  API --> C[LRU tile cache<br/>ETag · Cache-Control]
  C --> W[Next.js + MapLibre GL<br/>national map]
  ST --> P[build_offline.py<br/>regional packs]
  P --> R[Next.js + MapLibre GL<br/>regional atlas and notebook]
```

Design decisions are recorded in [`docs/adr/`](docs/adr). [ADR 3](docs/adr/003-offline-pmtiles.md) proposes PMTiles for the
offline packs. That isn't built, and the packs use JSON for now.

## API

| Endpoint | Returns |
|---|---|
| `GET /tiles/deposits/{z}/{x}/{y}.pbf?commodity=AU&state=WA&status=operating` | Mapbox Vector Tile, layer `deposits` |
| `GET /tiles/tenements/{z}/{x}/{y}.pbf?state=QLD&status=granted` | Vector tile, layer `tenements` (zoom 6 and above) |
| `GET /search?q=mount isa&commodity=CU&state=QLD` | Deposits by name: prefix match first, then fuzzy (typo-tolerant) |
| `GET /deposits/{id}` | One deposit |
| `GET /health` | Database reachability |

Tiles return `204` when empty, carry an `ETag` and `Cache-Control`, and answer
`304` to `If-None-Match`, so browsers and CDNs can cache them.

## Run locally

```bash
docker compose up -d db
```

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/ozexplore go run ./cmd/api
```

```bash
go run ./cmd/ingest -mapping mappings/sample.json -file testdata/deposits_sample.geojson
```

```bash
curl -s 'localhost:8080/search?q=sample'
```

The map is in `web/`. It proxies tiles, search and deposit details to the API.

```bash
cd web && npm install && npm run dev
```

Open `http://localhost:3000`. To add Queensland mines and mineral occurrences from
the Geological Survey of Queensland, run these commands at the repository root
using the same `DATABASE_URL` as the API:

```bash
python3 scripts/fetch_qld_minocc.py data/qld-minocc.geojson
go run ./cmd/ingest -mapping mappings/qld-minocc.json -file data/qld-minocc.geojson
```

Restart the API after import to clear its in-memory tile cache. Search for
`Ernest Henry` and select QLD and Cu to open the published site record.
Re-importing updates matching site numbers. It leaves previously imported sites
in place if they later disappear from the publisher's inventory.

## Tests

```bash
go test ./...
```

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/ozexplore_test go test ./...
```

Unit tests cover tile and filter validation, the HTTP layer (caching, revalidation,
CORS allowlist, error handling) and ingest parsing. Integration tests run the real
SQL against PostGIS: tile contents per filter, the tenement minimum zoom, fuzzy
search and idempotent re-ingest. CI runs both.

## Data

Only public datasets under open licences are used, each recorded with its licence
and attribution in [`docs/data-sources.md`](docs/data-sources.md). Raw downloads
are not committed.

## Licence

Code: MIT. Data: see each source's licence; attribution is shown in the app.

## Regional atlas and offline use

Use Python 3.9+, PostgreSQL client tools, and the configured PostGIS database. First fetch Queensland MINOCC as above. From the repository root:

```sh
for state in wa vic tas nsw qld-permits; do
  python3 scripts/fetch_atlas.py "$state" "data/$state.geojson" || exit 1
done
for source in wa-minedex vic-minsite tas-mrt nsw-metindex; do
  go run ./cmd/ingest -mapping "mappings/$source.json" -file "data/${source%%-*}.geojson" || exit 1
done
python3 scripts/import_qld_permits.py data/qld-permits.geojson
python3 scripts/build_offline.py
cd web && npm ci && npm run build && npm start
```

Open the regional atlas over HTTPS or localhost. Choose a region and select **Download for offline use** before disconnecting. The saved map works after reload and supports clusters, site names, IDs, commodity filters and Queensland permit outlines from zoom 6. The offline basemap shows generalised state boundaries. The national online map is available at `/national`. Regional snapshots are rebuilt from the accepted sites, independently of the additive PostGIS upserts.

## Development log and next steps

Everything listed here is now merged into `main`. Entries that say "branch work only" were written before their merge.

| Completed | Evidence | Next |
| --- | --- | --- |
| Added Queensland MINOCC site import, search and map attribution. The Gemini review workflow now passes repository settings to both review attempts. | [PR #15](https://github.com/Sheng-wei-Tsai/ozexplore/pull/15) | Measure tile and search latency with the Queensland records loaded and record the dataset size, machine and results in `docs/benchmarks.md`. |
| 2026-12-09 · Regional map and search now match commodity symbols regardless of case, including previously downloaded Queensland packs. | On the 21,380-site QLD snapshot the filter matches 10,058 gold sites and 5,487 copper sites. [Atlas PR #17](https://github.com/Sheng-wei-Tsai/ozexplore/pull/17) | Resolve remaining atlas review findings, including permit repeat-import coverage and national overview evidence. |
| [#18](https://github.com/Sheng-wei-Tsai/ozexplore/issues/18) · Save bookmarks and field drafts offline. | [Offline crash recovery](docs/specs/18-field-trip.md) | Extend testing to physical phones. |
| [#19](https://github.com/Sheng-wei-Tsai/ozexplore/issues/19) · Check bookmarked regions for missing or damaged offline packs. | [Trip pack check](docs/acceptance/19/) | Exercise interrupted pack updates and low storage. |
| [#20](https://github.com/Sheng-wei-Tsai/ozexplore/issues/20) · Export observation points and notes as GeoJSON. | [Sample export](docs/acceptance/20/observations.geojson) | Included in the trip ZIP below. |
| [#21](https://github.com/Sheng-wei-Tsai/ozexplore/issues/21) · Capture a device position with fix time and reported accuracy. | [Device observations](docs/acceptance/21/) | Check outdoor GNSS accuracy on phones. |
| [#22](https://github.com/Sheng-wei-Tsai/ozexplore/issues/22) · Record multiple sample bags at one outcrop. | [Two-bag workflow](docs/acceptance/22/) | Verify sample labels during field handover. |
| [#23](https://github.com/Sheng-wei-Tsai/ozexplore/issues/23) · Read compact cluster counts and tap for exact totals. | [Overview at two screen sizes](docs/acceptance/23/) | Check readability outdoors. |
| [#24](https://github.com/Sheng-wei-Tsai/ozexplore/issues/24) · Open bookmarked sites across regions, including saved coordinates when a pack is missing. | [Mixed-state offline test](web/scripts/field-trip.cjs) | Field-test the bookmark workflow. |
| [#25](https://github.com/Sheng-wei-Tsai/ozexplore/issues/25) · Back up and restore the complete notebook. | [Repeat import and damaged-file checks](web/scripts/notebook-restore.cjs) | Test large photo backups on devices. |
| [#26](https://github.com/Sheng-wei-Tsai/ozexplore/issues/26) · Switch, archive and reopen independent trips. | [Trip migration and archive](docs/acceptance/26/) | Trial multi-day use. |
| [#27](https://github.com/Sheng-wei-Tsai/ozexplore/issues/27) · Use Map, Search and Notebook from phone navigation. | [Phone workflow](docs/acceptance/27/) | Test the software keyboard and one-handed use on iOS and Android. |
| [#28](https://github.com/Sheng-wei-Tsai/ozexplore/issues/28) · Attach original photos to outcrops and bags and include them in backups. | [Photo acceptance](docs/acceptance/28/) | Validate device camera selection. |
| 2026-12-09 · [Single-trip QGIS handover (#29)](https://github.com/Sheng-wei-Tsai/ozexplore/issues/29). From **Notebook**, choose the trip and tap **Export trip for QGIS (.zip)**. Extract the entire folder and open `trip.qgs`. | Offline two-trip test checks observations, text bag IDs and original image bytes. After moving the extracted folder, GDAL read one observation, two string bag IDs and three linked photos. [Download the simulated ZIP](docs/acceptance/29/simulated-trip.zip) · [Repeatable browser test](web/scripts/field-photos.cjs). | Trial the handover in desktop QGIS with a field colleague, then pilot an attributed offline surface-geology layer around Cloncurry. |
| 2026-12-10 · [Responsive offline trip ZIP export (#31)](https://github.com/Sheng-wei-Tsai/ozexplore/issues/31). A dedicated offline worker reads the selected trip and packages the original photos. | On the M3 Pro phone-size Chromium benchmark, median click-to-download time for 12 MiB fell from 488 ms to 133 ms. [Method, all runs and map timings](docs/benchmarks.md#photo-trip-export-and-map-search--2026-12-10) | Measure cold export and peak memory on physical iOS and Android phones. |

After the geology pilot, trial track recording with pause, resume and GPX export. Verify GPS continuity and battery use on physical phones before committing to background recording.

### 2026-12-14 · Strict import mappings (local branch `orca/strict-mapping`)

The import command rejects unknown keys, trailing JSON, missing required fields and invalid source identifiers before opening the data file. All six checked-in mappings loaded successfully. Formatting, `go vet ./...` and `go test -race -count=1 ./...` passed locally without PostGIS. Next, verify a sample import against a disposable PostGIS instance before release.

`cmd/ingest` `TestRun` loads two synthetic deposits (batch size 1) into a private schema, repeats the import, and checks mapped fields and geometry. The isolated URL sets `search_path` to that schema plus `public` as a startup parameter. `TestDatabaseURLWithSchemaSearchPath` checks `pgx.ParseConfig` runtime parameters without a database. A misspelled field and an invalid source fail before any write. `TestRun` skips when `TEST_DATABASE_URL` is unset.

Round 2 verification on 2026-12-14 passed with PostGIS 3.4.3 in a disposable database. Both imports loaded two rows and skipped zero. The final count stayed at two. The race-enabled suite passed with serialized packages. Next, keep the integration run in CI isolated from shared databases. This is local branch work only.

### 2026-12-25 · Strict import mappings against PostGIS (branch `orca/strict-mapping`, issue #40)

On this branch, `gofmt -l .` printed nothing, `go vet ./...` passed, and `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:55433/ozexplore_test?sslmode=disable go test -race -count=1 -v ./...` passed against disposable PostGIS 3.4 (`postgis/postgis:16-3.4`). `TestRun` ran and was not skipped; both imports loaded two deposits and skipped zero. After the suite, `public.deposits` still held only the three store-test rows, and no `oz_ingest_*` schema remained. A second parallel `-race` run also passed. All six files in `mappings/` still load. This is branch work only, not a merge or release. Next: draft PR against `codex/31-handover-performance` for review.

### 2026-12-25 · Notebook restore durability and old offline cache cleanup (branch `orca/notebook-hardening`, issue #42)

On this branch, notebook restore now uses IndexedDB `durability: "strict"`, the generated service worker deletes earlier `oz-shell-*` caches on activation while leaving `oz-regions` and the notebook database alone, and `fflate` is 0.8.3. `web/scripts/shell-cache.cjs` failed before the worker change because `oz-shell-stale` and the previous shell cache survived activation, then passed after the fix: old shell caches were removed, the Queensland pack remained, and an open tab still searched and kept the trip offline after the update. `npx tsc --noEmit` and `npm run build` passed in `web/`. Playwright 1.59.1 with Chromium 1217 ran `shell-cache.cjs`, `field-trip.cjs`, `field-photos.cjs`, `notebook-restore.cjs` and `phone-atlas.cjs`, and each printed PASS. This is branch work only, not a merge or release. Next: review the pull request for #42.

### 2026-12-25 · National API latency, tile coverage and `/national` load benchmark (branch `orca/national-bench`, issue #33)

Added the re-runnable benchmark script [`cmd/bench/national.cjs`](cmd/bench/national.cjs) and recorded measured results in [`docs/benchmarks.md`](docs/benchmarks.md#national-map-api-latency-and-low-zoom-tile-coverage--2026-12-25) with no changes to the API, SQL or web app. Against native `linux/arm64` PostgreSQL 16.16 / PostGIS 3.7.1 in Docker Desktop's VM on an Apple M3 Pro, the script finished in 14.16 s for Queensland only (21,380 deposits) and 16.76 s for all five states (120,794 deposits) after `VACUUM ANALYZE deposits`. On all five states, cold deposit tiles ranged from p50 47.11 ms at z=3 (up to 1.45 MB uncompressed) to 2.19 ms at z=11, cached tiles stayed at p50 0.16–0.63 ms, and settled name searches were p50 11.42 ms (common), 3.21 ms (rare) and 0.69 ms (no-match) — vs 180.44 ms for common searches immediately after bulk ingest before autovacuum flushed the `pg_trgm` GIN pending list. Decoding every Australia tile showed `LIMIT 20000` (with 0 buffer duplicates) drops 73,059 sites (60.48%, including 100% of VIC and 99.72% of NSW) at z=3, 47,791 (39.56%) at z=4, 12,811 (10.61%, all WA) at z=5 and 0 at z=6; at 390 × 844 `/national` loads at z=2.376 (`2/3/2.pbf`, 1.25 MB, dropping 83.44% including all of WA, VIC and TAS) in p50 1,070.62 ms under SwiftShader software rendering (not phone performance). This is branch work only, not a merge or release. Next: use these numbers in #16 to replace low-zoom (`z <= 5`/`6`) raw point tiles with server-side clustered overview tiles and response compression.

### 2026-12-25 · National cluster tiles, gzip and `/national` overview (branch `orca/national-clusters`, issue #16)

On this branch, deposit tiles at zoom 0–6 are 8×8 PostGIS clusters with an exact `count` at the mean site position; a one-site cell keeps that site's id and name. `/national` draws those clusters, zooms in on click, and flies a search hit to zoom 7 so the site's own point is drawn. Tiles are gzip-cached when the client accepts gzip, and ingest runs `VACUUM (ANALYZE) deposits` after a successful load. `TestDepositClusterCountsMatchRows` failed first (z=0 summed 20,000 of 20,077 fixture rows) and then passed, together with `TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55434/ozexplore_test?sslmode=disable go test -race -count=1 ./...`. `gofmt -l .` printed nothing, `go vet ./...` passed, and `npx tsc --noEmit` plus `npm run build` passed in `web/`. With all five states loaded (120,794 deposits), `cmd/bench/national.cjs` reported 0 sites missing at zooms 2–6; `2/3/2.pbf` fell from 1.25 MB / 20,000 capped points to 363 B covering every site. Gzip survived the Next.js rewrite. Playwright 1.59.1 with Chromium 1217 ran the five existing browser scripts and each printed PASS. Screenshots are in [`docs/acceptance/16/`](docs/acceptance/16/). This is branch work only, not a merge or release. Next: review the pull request for #16.
