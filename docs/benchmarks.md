# Regional atlas benchmarks

2026-12-06, Apple M3 Pro, macOS arm64, local production Next.js and headless Chromium with SwiftShader, 1280×800. One run of `cmd/bench/atlas.cjs` with the Queensland snapshot (21,380 sites and 7,734 permit boundaries). After saving the shell and region, the browser context was switched offline.

| Observed operation | Elapsed |
|---|---:|
| Offline page reload until saved-region data was available to search | 400 ms |
| Fill exact ID 493641 until its result was visible | 12 ms |

These are single-run browser timings. The reload measurement ends before map rendering necessarily completes. The browser also opened Ernest Henry, toggled permit boundaries and switched online to find WA site S0000002. Set ATLAS_URL, PLAYWRIGHT_MODULE and CHROMIUM_PATH to run with your local preview and Playwright installation.

A separate run on the same Mac with a 390×844 viewport returned 883 ms and 20 ms respectively. A physical phone was not benchmarked.

## Photo trip export and map search · 2026-12-10

Apple M3 Pro, macOS arm64, local production builds and headless Chromium with SwiftShader at 390 × 844. The notebook was reloaded offline before three successive exports. Each trip contained one observation and twelve synthetic 1 MiB photo payloads. The resulting ZIP was 12,590,401 bytes. The payloads exercise packaging only. Actual PNG contents and trip isolation are tested separately in `web/scripts/field-photos.cjs`.

| Build | Button click to browser download event, ms (three runs) | Largest gap in an 8 ms page timer per run, ms |
| --- | --- | --- |
| #29, 002fd18 | 614, 488, 458 | 465, 487, 448 |
| #31, standalone export worker and typed-array decoding loop | 206, 133, 93 | 118, 37, 9 |

The first export follows page reload. The timer samples the whole click-to-download period, including delivery of the browser event. Run `ATLAS_URL=<production-preview> node cmd/bench/handover.cjs` with the Playwright and Chromium environment variables above.

On the #31 build, one separate `MOBILE=1` run of `cmd/bench/atlas.cjs` found saved Queensland data available 419 ms after offline reload and a visible exact-ID search result after 20 ms. The reload timer stops before map rendering necessarily finishes. These runs used desktop hardware with a phone viewport. Physical phone memory pressure and sustained large exports remain to be measured.

## National map, API latency and low-zoom tile coverage · 2026-12-25

Measured on branch `orca/national-bench` (issue #33) with no changes to the API, SQL or web app.

### Environment and dataset snapshots

- **Host:** Apple M3 Pro, 36 GiB RAM, macOS 27.2.1 (Build 26B131, `arm64`).
- **Database:** Native `linux/arm64` (`uname -m` = `aarch64`) `postgres:16-bookworm` container (`ozx-bench`) running in **Docker Desktop's VM** (Docker Engine 27.5.1, `linux/arm64`), bound to `127.0.0.1:55433`, with `postgresql-16-postgis-3` installed inside the container.
  - PostgreSQL: `PostgreSQL 16.16 (Debian 16.16-1.pgdg12+1) on aarch64-unknown-linux-gnu, 64-bit`.
  - PostGIS: `3.7.1 a70c552` (`GEOS 3.15.1-CAPI-1.21.2`, `PROJ 9.9.0`, `LIBPROTOBUF 1.4.1`, `WAGYU 0.5.0`).
- **Production builds running locally:**
  - Go `go1.27.5 darwin/arm64` compiled binaries (`cmd/api`, `cmd/ingest`).
  - Node.js `v26.15.1`, Next.js `16.5.0` production build (`npm run build` + `next start`), MapLibre GL `6.21.0`.
  - Browser: Playwright `1.59.1`, headless Chromium (`Google Chrome for Testing 147.0.7727.15`, arm64) with SwiftShader software WebGL (`--use-angle=swiftshader --enable-unsafe-swiftshader`).
- **Read-only source snapshots** (from the main checkout `data/` directory, unmodified; mtime timestamps recorded as checked on disk):
  - `qld-minocc.geojson` — `2026-12-06 14:15:43 +1000`, 4,917,615 bytes, 21,380 features (21,380 loaded, 0 skipped).
  - `vic.geojson` — `2026-12-06 14:41:58 +1000`, 3,625,511 bytes, 18,794 features (18,794 loaded, 0 skipped).
  - `tas.geojson` — `2026-12-06 14:42:03 +1000`, 1,827,881 bytes, 8,298 features (8,298 loaded, 0 skipped).
  - `wa.geojson` — `2026-12-06 14:42:14 +1000`, 10,923,565 bytes, 48,572 features (48,572 loaded, 0 skipped).
  - `nsw.geojson` — `2026-12-06 14:44:59 +1000`, 4,950,376 bytes, 23,750 features (23,750 loaded, 0 skipped).
  - Total across all five states: **120,794 deposits** (0 skipped). `qld-permits.geojson` (`2026-12-06 14:45:22 +1000`, 7,734 features) is tenements and was not loaded into `deposits`.

### Commands

```bash
# 1. Start native arm64 PostgreSQL 16 + PostGIS 3 in Docker Desktop's VM
docker run -d --platform linux/arm64 --name ozx-bench -p 127.0.0.1:55433:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=ozexplore postgres:16-bookworm
docker exec ozx-bench uname -m   # aarch64
docker exec ozx-bench bash -c \
  'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends postgresql-16-postgis-3'

# 2. Build production API, ingest binary and Next.js web app
go build -o /tmp/ozx-bench-bin/ozx-api ./cmd/api
go build -o /tmp/ozx-bench-bin/ozx-ingest ./cmd/ingest
(cd web && npm ci && OZEXPLORE_API=http://127.0.0.1:18080 npm run build)

# 3. Load QLD-only (then repeat after loading WA, VIC, TAS, NSW) and settle GIN/planner stats
DB_URL="postgres://postgres:postgres@127.0.0.1:55433/ozexplore?sslmode=disable"
DATABASE_URL="$DB_URL" /tmp/ozx-bench-bin/ozx-ingest -mapping mappings/qld-minocc.json -file "$DATA/qld-minocc.geojson"
psql "$DB_URL" -c "VACUUM ANALYZE deposits;"

# 4. Run production API (:18080) and Next.js (:13000), then execute the benchmark script
DATABASE_URL="$DB_URL" API_BIN=/tmp/ozx-bench-bin/ozx-api API_PORT=18081 \
  WEB_URL=http://127.0.0.1:13000 \
  PLAYWRIGHT_MODULE="<path-to-playwright>" CHROMIUM_PATH="<path-to-chromium>" \
  node cmd/bench/national.cjs
```

`cmd/bench/national.cjs` completed in **14.16 s** on Queensland-only and **16.76 s** on all five states. Percentiles use nearest-rank (`sorted[ceil(p * n) - 1]`). Cold tile rounds spawn a fresh `cmd/api` process per round (10 rounds, so every cold request misses the API's in-process LRU cache while PostgreSQL buffers remain warm).

### 1. API latency: deposit tiles

**Queensland only (21,380 deposits):**

| Zoom | Populated tiles tested | Cold `n` | Cold p50 / p95 / max (ms) | Cached `n` | Cached p50 / p95 / max (ms) | Tile bytes min / p50 / p95 / max |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 3 | `3/7/4` (1 tile) | 10 | 56.43 / 65.35 / 65.35 | 25 | 1.05 / 1.96 / 2.72 | 1,255,189 / 1,255,189 / 1,255,189 / 1,255,189 |
| 5 | `5/28/17`, `5/29/18`, `5/29/17`, `5/28/18` | 40 | 7.31 / 35.13 / 37.96 | 100 | 0.59 / 1.84 / 3.14 | 34,787 / 149,895 / 818,442 / 818,442 |
| 8 | `8/231/140`, `8/227/143`, `8/232/142`, `8/236/147` | 40 | 3.76 / 8.22 / 9.24 | 100 | 0.38 / 1.81 / 3.66 | 81,452 / 91,114 / 218,801 / 218,801 |
| 11 | `11/1850/1124`, `11/1892/1178`, `11/1850/1125`, `11/1849/1124` | 40 | 1.95 / 2.79 / 2.94 | 100 | 0.30 / 1.67 / 2.30 | 23,348 / 26,593 / 49,224 / 49,224 |

**All five states (120,794 deposits):**

| Zoom | Populated tiles tested | Cold `n` | Cold p50 / p95 / max (ms) | Cached `n` | Cached p50 / p95 / max (ms) | Tile bytes min / p50 / p95 / max |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 3 | `3/7/4`, `3/6/4`, `3/7/5` (3 tiles) | 30 | 47.11 / 70.24 / 74.19 | 75 | 0.63 / 2.43 / 3.48 | 399,194 / 1,254,839 / 1,453,893 / 1,453,893 |
| 5 | 4 QLD tiles + `5/26/18`, `5/26/17`, `5/28/19`, `5/29/19`, `5/29/20` (9 tiles) | 90 | 27.88 / 51.55 / 75.41 | 225 | 0.48 / 1.47 / 7.03 | 123,832 / 818,440 / 1,433,252 / 1,433,252 |
| 8 | 4 QLD tiles + `8/214/150`, `8/235/149`, `8/230/156`, `8/231/160` (8 tiles) | 80 | 5.23 / 18.18 / 30.77 | 200 | 0.25 / 1.15 / 4.06 | 81,252 / 130,492 / 560,266 / 560,266 |
| 11 | 4 QLD tiles + `11/1713/1209`, `11/1886/1198`, `11/1844/1251`, `11/1851/1286` (8 tiles) | 80 | 2.19 / 4.77 / 12.18 | 200 | 0.16 / 0.42 / 2.82 | 19,578 / 32,321 / 94,982 / 94,982 |

Round-1 cold tile timings and byte sizes (all five states):
- `z=3`: `3/7/4` 1,254,839 B (74.19 ms), `3/6/4` 1,453,893 B (57.48 ms), `3/7/5` 399,194 B (24.16 ms).
- `z=5`: `5/28/17` 818,440 B (45.44 ms), `5/29/18` 967,624 B (42.97 ms), `5/29/17` 149,895 B (7.88 ms), `5/28/18` 123,832 B (5.44 ms), `5/26/18` 1,433,252 B (75.41 ms), `5/26/17` 425,225 B (20.08 ms), `5/28/19` 991,929 B (41.65 ms), `5/29/19` 1,048,232 B (41.30 ms), `5/29/20` 234,830 B (10.63 ms).
- `z=8`: `8/231/140` 218,902 B (8.16 ms), `8/227/143` 99,495 B (4.39 ms), `8/232/142` 91,107 B (4.38 ms), `8/236/147` 81,252 B (3.71 ms), `8/214/150` 275,151 B (10.29 ms), `8/235/149` 130,492 B (8.81 ms), `8/230/156` 560,266 B (30.77 ms), `8/231/160` 138,759 B (8.25 ms).
- `z=11`: `11/1850/1124` 49,193 B (4.72 ms), `11/1892/1178` 32,321 B (8.64 ms), `11/1850/1125` 26,596 B (5.34 ms), `11/1849/1124` 23,397 B (4.73 ms), `11/1713/1209` 46,610 B (12.18 ms), `11/1886/1198` 45,682 B (11.97 ms), `11/1844/1251` 94,982 B (4.26 ms), `11/1851/1286` 19,578 B (1.89 ms).

Note that `LIMIT 20000` in `depositTileSQL` has no `ORDER BY`, so capped tiles (`3/6/4`, `3/7/4`, `2/3/2`) vary by a few dozen bytes across queries when PostgreSQL scan order varies.

### 1b. API latency: name search

`/search` has no in-process cache in `cmd/api`; every request hits PostGIS (`deposits_name_trgm` GIN index). Each category runs 3 queries × 10 repetitions (`n = 30`), measured after `VACUUM ANALYZE deposits`:

| Dataset | Category | Queries (hits returned) | `n` | p50 (ms) | p95 (ms) | max (ms) |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| QLD only (21,380) | Common | `mount` (20), `gold` (20), `creek` (20) | 30 | 4.72 | 6.63 | 8.27 |
| QLD only (21,380) | Rare | `ernest henry` (3), `kidston` (3), `charters towers` (4) | 30 | 1.16 | 2.70 | 2.85 |
| QLD only (21,380) | No-match | `zzzznoxsuchsite` (0), `qxvjkwplm` (0), `nonexistentdeposit99` (0) | 30 | 0.63 | 1.00 | 1.11 |
| All 5 states (120,794) | Common | `mount` (20), `gold` (20), `creek` (20) | 30 | 11.42 | 23.38 | 27.41 |
| All 5 states (120,794) | Rare | `ernest henry` (20), `kidston` (11), `charters towers` (16) | 30 | 3.21 | 4.38 | 4.72 |
| All 5 states (120,794) | No-match | `zzzznoxsuchsite` (0), `qxvjkwplm` (0), `nonexistentdeposit99` (0) | 30 | 0.69 | 1.59 | 1.69 |

Raw search runs, all five states (ms, 10 runs each):
- `mount`: `22.25, 10.84, 10.36, 10.35, 10.69, 10.33, 10.49, 10.62, 10.34, 10.47`
- `gold`: `11.44, 11.25, 11.43, 11.04, 11.20, 11.35, 11.58, 11.21, 11.42, 12.17`
- `creek`: `21.12, 23.38, 27.41, 21.69, 20.73, 23.03, 21.32, 20.05, 21.44, 20.47`
- `ernest henry`: `3.12, 3.12, 2.98, 2.77, 3.25, 3.05, 3.33, 3.15, 2.71, 2.99`
- `kidston`: `3.61, 3.35, 3.40, 3.20, 4.38, 3.21, 3.65, 3.92, 3.96, 4.09`
- `charters towers`: `3.63, 4.72, 4.10, 3.56, 3.06, 3.21, 2.74, 2.52, 3.06, 2.44`
- `zzzznoxsuchsite`: `0.77, 0.53, 0.64, 0.85, 0.68, 0.69, 0.82, 0.67, 0.58, 0.64`
- `qxvjkwplm`: `0.53, 0.44, 0.41, 0.49, 0.44, 0.46, 0.83, 0.81, 0.55, 0.48`
- `nonexistentdeposit99`: `1.54, 1.46, 1.51, 1.44, 1.54, 1.53, 1.69, 1.45, 1.59, 1.41`

**Post-ingest GIN pending-list note:** On an earlier run immediately after bulk-loading the four interstate files (99,414 new rows) with `ANALYZE deposits` only (before PostgreSQL autovacuum flushed the `pg_trgm` GIN `fastupdate` pending list 2.6 s after the run finished), common search latency was **p50 180.44 ms / p95 218.68 ms / max 225.32 ms**, rare **p50 9.79 ms**, and no-match **p50 8.13 ms**. Running `VACUUM ANALYZE deposits` immediately restored the 11.42 / 3.21 / 0.69 ms figures above.

### 2. National tile coverage (zooms 3–6)

Every deposit tile intersecting Australia's map bounds (`[112, -44]` to `[154, -10]`) was fetched from `cmd/api`, decoded from MVT protobuf, deduplicated by feature `id`, and compared against every row in `deposits`.

- **Tile buffers and duplicate IDs:** `cmd/bench/national.cjs` counts both raw decoded features and unique `id`s across tiles. At zooms 3, 4, 5 and 6 on both datasets, **buffer/edge duplicates were 0** (`rawFeatures === uniqueDecodedIds`, `multiTileIds = 0`, `unexpectedExtraIds = 0`, `droppedOutsideGrid = 0`, `droppedOther = 0`). In `internal/store/store.go`, `WHERE d.geom_3857 && ST_TileEnvelope($1, $2, $3)` uses a zero-margin tile envelope; `ST_AsMVTGeom(..., 4096, 64, true)` only buffers geometries that already passed the unbuffered `&&` filter, so points only repeat across adjacent tiles if they fall strictly on a tile boundary (none of the 120,794 points did).
- **Queensland only (21,380 rows):** At `z=3`, `3/7/4` contains all 21,380 QLD sites and `LIMIT 20000` drops **1,380 (6.45%)**; tile size is 1,255,189 bytes. At `z=4` (2/9 tiles, 1,344,527 B total), `z=5` (5/25 tiles, 1,341,302 B total) and `z=6` (12/72 tiles, 1,340,567 B total), **0 sites are dropped**.

**All five states (120,794 rows) — totals by zoom:**

| Zoom | Non-empty / grid tiles | Raw features | Unique IDs decoded | Buffer dupes | Dropped by `LIMIT 20000` | Tiles hitting `LIMIT 20000` | Total bytes (max tile) |
| --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| 3 | 3 / 4 | 47,735 | 47,735 | 0 | **73,059 (60.48%)** | `3/6/4` (20,000 / 48,572), `3/7/4` (20,000 / 64,487) | 3,108,006 (1,453,947) |
| 4 | 5 / 9 | 73,003 | 73,003 | 0 | **47,791 (39.56%)** | `4/13/9` (20,000 / 38,913), `4/14/9` (20,000 / 48,878) | 4,741,849 (1,450,440) |
| 5 | 15 / 25 | 107,983 | 107,983 | 0 | **12,811 (10.61%)** | `5/26/18` (20,000 / 32,811) | 7,140,209 (1,433,252) |
| 6 | 33 / 72 | 120,794 | 120,794 | 0 | **0 (0.00%)** | none (largest tile: `6/53/37`, 17,790 sites) | 8,098,533 (1,284,901) |

**All five states — dropped sites by state (`decoded / DB`, dropped count and %):**

| State | DB rows | z=3 dropped | z=4 dropped | z=5 dropped | z=6 dropped |
| --- | ---: | ---: | ---: | ---: | ---: |
| NSW | 23,750 | 23,683 (**99.72%**) | 23,665 (**99.64%**) | 0 (0.00%) | 0 (0.00%) |
| QLD | 21,380 | 1,447 (6.77%) | 0 (0.00%) | 0 (0.00%) | 0 (0.00%) |
| TAS | 8,298 | 563 (6.78%) | 563 (6.78%) | 0 (0.00%) | 0 (0.00%) |
| VIC | 18,794 | 18,794 (**100.00%**) | 4,650 (24.74%) | 0 (0.00%) | 0 (0.00%) |
| WA | 48,572 | 28,572 (**58.82%**) | 18,913 (**38.94%**) | 12,811 (**26.38%**) | 0 (0.00%) |
| **Total** | **120,794** | **73,059 (60.48%)** | **47,791 (39.56%)** | **12,811 (10.61%)** | **0 (0.00%)** |

Because `depositTileSQL` applies `LIMIT 20000` without `ORDER BY`, PostgreSQL returns whichever rows appear first in heap/index order. QLD was ingested first, so in eastern tiles (`3/7/4` and `4/14/9`) QLD consumes nearly the entire 20,000-row budget while VIC disappears completely at `z=3` and NSW loses >99.6% of its sites at `z=3` and `z=4`. On the initial mobile viewport tile `2/3/2.pbf` (checked directly with `ST_TileEnvelope(2, 3, 2)` and `LIMIT 20000`), all 20,000 returned rows were **19,933 QLD + 67 NSW**, dropping **100,794 sites (83.44%)**, including **100% of WA, VIC and TAS**.

### 3. `/national` map load (390 × 844)

Five fresh browser contexts per dataset, timed from `page.goto("/national")` until MapLibre fired `idle` with the `deposits` source loaded and `queryRenderedFeatures({ layers: ["deposits"] }).length > 0`.

> **Hardware / renderer caveat:** Headless Chromium ran on an Apple M3 Pro desktop CPU with **SwiftShader software WebGL**, not GPU-accelerated mobile hardware. These timings are **not phone performance** and include live network fetches to the external OpenFreeMap Positron basemap (`https://tiles.openfreemap.org/styles/positron`).

| Dataset | Runs (`n`) | p50 (ms) | p95 (ms) | max (ms) | Initial zoom | Rendered features | Deposit tile payload |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| QLD only (21,380) | 5 | 1,465.39 | 1,805.37 | 1,805.37 | 2.376 | 20,000 | `2/3/2.pbf` (1,255,189 B) + `2/3/1.pbf` (204) |
| All 5 states (120,794) | 5 | 1,070.62 | 1,371.53 | 1,371.53 | 2.376 | 20,000 | `2/3/2.pbf` (1,254,938 B) + `2/3/1.pbf` (204) |

Raw `/national` map load runs (ms, `idle` / `lastDepositTileArrived`):
- **QLD only:** `1465.39 / 1310.56`, `1496.89 / 1314.87`, `1181.86 / 954.00`, `1805.37 / 1352.35`, `1253.56 / 984.38` (0 page errors, 0 failed requests).
- **All five states:** `1371.53 / 1202.14`, `1038.51 / 906.95`, `1070.62 / 919.17`, `1065.20 / 928.25`, `1340.82 / 1083.02` (0 page errors, 0 failed requests).

Because `map-view.tsx` fits `[[112, -44], [154, -10]]` with 40 px padding on a 390 × 844 viewport, `/national` lands at `zoom = 2.376` and requests zoom-2 tiles (`2/3/2.pbf` + empty `2/3/1.pbf`). Run-to-run variation (`1,038.51–1,805.37 ms`) is dominated by loading the external `tiles.openfreemap.org` style/basemap before `map.on("load")` adds the `deposits` source (last deposit tile arrived at `906.95–1,352.35 ms` across the 10 runs), followed by `131.56–453.02 ms` from the last deposit tile response until `idle` for MapLibre and SwiftShader to decode and draw the 1.25 MB, 20,000-circle tile.

### Limits and unmeasured items

- Database ran inside Docker Desktop's Linux arm64 VM rather than bare-metal Linux or native macOS PostgreSQL.
- Cold tile runs cleared the Go API's LRU cache by restarting `cmd/api`, while PostgreSQL's `shared_buffers` and OS page cache stayed warm after the first pass.
- `/national` map load used SwiftShader software WebGL on an M3 Pro desktop and live external OpenFreeMap basemap requests; physical phone GPU, CPU, memory pressure, and cellular network latency were not measured.
- NT, SA and ACT deposits and tenement polygon tiles (`tenements`) were not loaded or measured in this run.

### Recommendation for #16

1. **Do not raise or remove `LIMIT 20000` on raw point tiles; replace low-zoom deposit tiles (`z <= 5`, or `z <= 6` for headroom) with server-side grid/cluster aggregation.**
   - Leaving `LIMIT 20000` in place drops **83.44% of sites on mobile initial load** (`2/3/2.pbf`, wiping out WA, VIC and TAS completely), **60.48% at `z=3`** (100% of VIC, 99.72% of NSW), **39.56% at `z=4`** (99.64% of NSW), and **10.61% at `z=5`** (26.38% of WA).
   - Simply raising the limit would also hurt mobile clients: a 20,000-point tile is already **1.25–1.45 MB uncompressed**, and all 33 tiles covering the 120,794 sites at `z=6` total **8.10 MB uncompressed**; shipping all 120,794 raw points in `2/3/2.pbf` would send a multi-megabyte single tile of overlapping dots.
   - Aggregating points in PostGIS into tile-grid clusters (e.g. `ST_SnapToGrid` cell centroids with `count` + dominant commodity/state breakdown) for `z < 6` (or `z < 7`, since `6/53/37` already holds 17,790 WA sites with little headroom before SA/NT arrive) solves both correctness and payload size at once while keeping individual clickable sites at `z >= 6`/`7`.
2. **Add gzip/brotli compression on MVT responses** (or serve behind a compressing proxy) — uncompressed 1.25–1.45 MB tiles are unnecessarily large on mobile connections even at `z=6` (max tile `1,284,901 B`).
3. **Keep the existing `/search` SQL and `pg_trgm` GIN index for #16, and run `VACUUM ANALYZE deposits` after bulk ingests** (or disable `fastupdate` on `deposits_name_trgm`). Once vacuumed, 120,794-row search is already fast (p50 11.42 ms common, 3.21 ms rare, 0.69 ms no-match), whereas an unflushed GIN pending list spiked common search p50 to 180.44 ms right after ingest.

## National cluster tiles, gzip and coverage · 2026-12-25

Measured on branch `orca/national-clusters` (issue #16) after replacing deposit tiles at zoom 0–6 with 8×8 PostGIS clusters, caching gzip tile bodies, and running `VACUUM (ANALYZE) deposits` after ingest.

### Environment

- **Host:** Apple M3 Pro, 36 GiB RAM, macOS 27.2.1 (Build 26B131, `arm64`).
- **Database:** Native `linux/arm64` (`uname -m` = `aarch64`) `postgres:16-bookworm` container (`ozx-16`) in Docker Desktop's VM (Docker Engine 27.5.1), bound to `127.0.0.1:55434`, with `postgresql-16-postgis-3` installed inside the container.
  - PostgreSQL: `PostgreSQL 16.16 (Debian 16.16-1.pgdg12+1) on aarch64-unknown-linux-gnu, 64-bit`.
  - PostGIS: `3.7.1 a70c552`.
- **Builds:** Go `go1.26.12 darwin/arm64`, Node.js `v22.24.0`, Next.js `16.5.0`, Playwright `1.59.1`, Chromium 1217 with SwiftShader.
- **Dataset:** the same five state snapshots as the #33 run, 120,794 deposits, 0 skipped. Ingest printed `VACUUM (ANALYZE) deposits` with no warning.

`cmd/bench/national.cjs` now sums each feature's `count` (missing count still counts as 1) and checks zooms 2–6. Node `fetch` decompresses gzip, so the byte columns below are decoded MVT sizes. The script finished in **23.1 s**.

### Before (#33, all five states) and after (this branch)

| Zoom | Before unique IDs / dropped | After summed count / dropped | Before max tile bytes | After max tile bytes |
| --- | ---: | ---: | ---: | ---: |
| 2 (`2/3/2`, mobile first view) | 20,000 / 100,794 (83.44%) | 120,794 / 0 | 1,254,938 | 363 |
| 3 | 47,735 / 73,059 (60.48%) | 120,794 / 0 | 1,453,947 | 401 |
| 4 | 73,003 / 47,791 (39.56%) | 120,794 / 0 | 1,450,440 | 869 |
| 5 | 107,983 / 12,811 (10.61%) | 120,794 / 0 | 1,433,252 | 1,422 |
| 6 | 120,794 / 0 | 120,794 / 0 | 1,284,901 | 1,515 |

After clustering, every Australia tile at zooms 2–6 summed to **120,794** with **0 sites missing**. Non-empty / grid tiles stayed 1/1, 3/4, 5/9, 15/25 and 33/72. Total decoded bytes were 363, 845, 2,531, 8,958 and 27,597.

### Deposit tile latency after clustering (all five states)

| Zoom | Cold p50 / p95 / max (ms) | Cached p50 / p95 / max (ms) | Decoded bytes min / p50 / p95 / max |
| --- | ---: | ---: | ---: |
| 3 | 75.66 / 152.22 / 170.21 | 0.23 / 0.75 / 1.65 | 102 / 342 / 401 / 401 |
| 5 | 18.27 / 71.80 / 117.65 | 0.25 / 1.69 / 16.32 | 181 / 632 / 1,422 / 1,422 |
| 8 | 12.64 / 55.24 / 88.24 | 0.94 / 3.99 / 16.67 | 81,252 / 130,492 / 560,266 / 560,266 |
| 11 | 4.81 / 13.25 / 27.35 | 0.42 / 1.84 / 24.25 | 19,578 / 32,321 / 94,982 / 94,982 |

#33 cold p50 on the same five-state dataset was 47.11 ms at z=3, 27.88 ms at z=5, 5.23 ms at z=8 and 2.19 ms at z=11. Cluster queries scan every matching site in the tile, so low-zoom cold latency rose while payloads fell. z=8 and z=11 still return raw points.

Round-1 cold tiles after the change: `3/7/4` 401 B (131.56 ms), `3/6/4` 342 B (71.12 ms), `3/7/5` 102 B (10.90 ms); `5/26/18` 1,422 B (52.30 ms).

### Search and `/national` load after the change

Search p50 / p95 / max (ms), n=30: common 20.66 / 76.22 / 150.14, rare 9.03 / 17.57 / 20.30, no-match 3.58 / 6.81 / 10.36. #33 recorded 11.42 / 3.21 / 0.69 p50 on a different container and Node build.

Five `/national` loads at 390×844, SwiftShader: idle p50 1,288.30 ms, p95 3,307.01 ms, max 3,307.01 ms, zoom 2.376, 15 rendered cluster features, deposit tile payload 363 B. Raw idle / last-tile ms: `3307.01 / 3105.70`, `1760.51 / 1556.84`, `1288.30 / 776.58`, `1127.68 / 654.69`, `1123.71 / 960.04`. #33 p50 was 1,070.62 ms with 20,000 rendered points and a 1.25 MB tile.

A direct `curl` of `2/3/2.pbf` returned 363 B identity and 281 B gzip. The same gzip body, ETag and `Content-Encoding` survived the Next.js rewrite at `http://127.0.0.1:13000/tiles/deposits/2/3/2.pbf`.

### Limits

- Before numbers are the #33 measurements on container `ozx-bench` port 55433; after numbers are this run on `ozx-16` port 55434.
- Database still ran in Docker Desktop's Linux arm64 VM.
- `/national` timings used SwiftShader and the live OpenFreeMap basemap, not a physical phone.
