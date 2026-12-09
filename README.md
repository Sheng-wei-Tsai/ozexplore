# OzExplore

A fast, offline-capable map of Australia's mineral deposits and mining tenements,
built on public government data.

> **Status:** backend milestone 1. Go API serving vector tiles, search and details from
> PostGIS, with a GeoJSON ingest. The Next.js + MapLibre frontend and offline mode are next.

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
| No signal in the field | **Offline packs**: a region's tiles as a single PMTiles file the PWA stores on the device (planned) |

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
  C --> W[Next.js + MapLibre GL<br/>planned]
  DB -.-> P[PMTiles offline packs<br/>planned]
  P -.-> W
```

Design decisions are recorded in [`docs/adr/`](docs/adr).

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

Entries describe work on the linked feature branches. Check the linked pull requests for merge status.

| Completed | Evidence | Next |
| --- | --- | --- |
| 2026-12-09 · Regional map and search now match commodity symbols regardless of case, including previously downloaded Queensland packs. | On the 21,380-site QLD snapshot the filter matches 10,058 gold sites and 5,487 copper sites. [Atlas PR #17](https://github.com/Sheng-wei-Tsai/ozexplore/pull/17) | Resolve remaining atlas review findings, including permit repeat-import coverage and national overview evidence. |
