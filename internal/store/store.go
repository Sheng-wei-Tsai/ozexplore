// Package store holds the PostGIS queries: vector tiles, search and details.
package store

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/Sheng-wei-Tsai/ozexplore/internal/tiles"
)

//go:embed schema.sql
var schemaSQL string

var ErrNotFound = errors.New("not found")

type Store struct{ pool *pgxpool.Pool }

func Open(ctx context.Context, databaseURL string) (*Store, error) {
	cfg, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		return nil, fmt.Errorf("parse database url: %w", err)
	}
	cfg.MaxConns = 16
	cfg.MaxConnIdleTime = 5 * time.Minute
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}
	return &Store{pool: pool}, nil
}

func (s *Store) Close()                         { s.pool.Close() }
func (s *Store) Pool() *pgxpool.Pool            { return s.pool }
func (s *Store) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }
func (s *Store) Migrate(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, schemaSQL)
	return err
}

// nullable turns "" into SQL NULL so `$n::text IS NULL OR ...` skips the filter.
func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

// The tile is built entirely in PostGIS: select only features intersecting the
// tile (GiST index on the pre-projected column), clip and quantise with
// ST_AsMVTGeom, encode with ST_AsMVT. Nothing is sent as GeoJSON.
const depositTileSQL = `
WITH bounds AS (SELECT ST_TileEnvelope($1, $2, $3) AS env),
mvt AS (
  SELECT ST_AsMVTGeom(d.geom_3857, b.env, 4096, 64, true) AS geom,
         d.id, d.name, array_to_string(d.commodities, ',') AS commodities, d.state, d.status
  FROM deposits d, bounds b
  WHERE d.geom_3857 && b.env
    AND ($4::text IS NULL OR $4 = ANY (d.commodities))
    AND ($5::text IS NULL OR d.state = $5)
    AND ($6::text IS NULL OR lower(d.status) LIKE '%' || $6 || '%')
  LIMIT 20000
)
SELECT ST_AsMVT(mvt, 'deposits', 4096, 'geom') FROM mvt`

// Cluster tiles assign each site to one tile and one 8×8 cell with half-open
// edges, then place the feature at the mean position of the cell's sites.
// A cell with one site keeps that site's identifying properties.
const depositClusterTileSQL = `
WITH bounds AS (
  SELECT ST_TileEnvelope($1, $2, $3) AS env,
         ST_XMin(ST_TileEnvelope($1, $2, $3)) AS xmin,
         ST_YMin(ST_TileEnvelope($1, $2, $3)) AS ymin,
         ST_XMax(ST_TileEnvelope($1, $2, $3)) AS xmax,
         ST_YMax(ST_TileEnvelope($1, $2, $3)) AS ymax,
         $2::int = ((1 << $1::int) - 1) AS last_x,
         $3::int = ((1 << $1::int) - 1) AS last_y
),
filtered AS (
  SELECT d.id, d.name, d.commodities, d.state, d.status, d.geom_3857,
         b.env, b.xmin, b.ymin, b.xmax, b.ymax
  FROM deposits d, bounds b
  WHERE d.geom_3857 && b.env
    AND ($4::text IS NULL OR $4 = ANY (d.commodities))
    AND ($5::text IS NULL OR d.state = $5)
    AND ($6::text IS NULL OR lower(d.status) LIKE '%' || $6 || '%')
    AND ST_X(d.geom_3857) >= b.xmin
    AND (ST_X(d.geom_3857) < b.xmax OR (b.last_x AND ST_X(d.geom_3857) <= b.xmax))
    AND ST_Y(d.geom_3857) <= b.ymax
    AND (ST_Y(d.geom_3857) > b.ymin OR (b.last_y AND ST_Y(d.geom_3857) >= b.ymin))
),
celled AS (
  SELECT f.*,
         LEAST($7::int - 1, GREATEST(0, floor(((ST_X(f.geom_3857) - f.xmin) / NULLIF(f.xmax - f.xmin, 0)) * $7::int)::int)) AS cx,
         LEAST($7::int - 1, GREATEST(0, floor(((f.ymax - ST_Y(f.geom_3857)) / NULLIF(f.ymax - f.ymin, 0)) * $7::int)::int)) AS cy
  FROM filtered f
),
clustered AS (
  SELECT count(*)::int AS count,
         ST_SetSRID(ST_MakePoint(avg(ST_X(geom_3857)), avg(ST_Y(geom_3857))), 3857) AS geom,
         CASE WHEN count(*) = 1 THEN min(id) END AS id,
         CASE WHEN count(*) = 1 THEN min(name) END AS name,
         CASE WHEN count(*) = 1 THEN min(array_to_string(commodities, ',')) END AS commodities,
         CASE WHEN count(*) = 1 THEN min(state) END AS state,
         CASE WHEN count(*) = 1 THEN min(status) END AS status
  FROM celled
  GROUP BY cx, cy
),
mvt AS (
  SELECT ST_AsMVTGeom(c.geom, b.env, 4096, 64, true) AS geom,
         c.count, c.id, c.name, c.commodities, c.state, c.status
  FROM clustered c, bounds b
)
SELECT ST_AsMVT(mvt, 'deposits', 4096, 'geom') FROM mvt WHERE geom IS NOT NULL`

const tenementTileSQL = `
WITH bounds AS (SELECT ST_TileEnvelope($1, $2, $3) AS env),
mvt AS (
  SELECT ST_AsMVTGeom(ST_SimplifyPreserveTopology(t.geom_3857, $6), b.env, 4096, 64, true) AS geom,
         t.id, t.label, t.kind, t.status, t.state
  FROM tenements t, bounds b
  WHERE t.geom_3857 && b.env
    AND ($4::text IS NULL OR t.state = $4)
    AND ($5::text IS NULL OR lower(t.status) LIKE '%' || $5 || '%')
  LIMIT 20000
)
SELECT ST_AsMVT(mvt, 'tenements', 4096, 'geom') FROM mvt WHERE geom IS NOT NULL`

// Tile returns an encoded Mapbox Vector Tile for layer "deposits" or "tenements".
// An empty slice means an empty tile.
func (s *Store) Tile(ctx context.Context, layer string, c tiles.Coord, f tiles.Filter) ([]byte, error) {
	var sql string
	var args []any
	switch layer {
	case "deposits":
		if c.Z <= tiles.MaxDepositClusterZoom {
			sql = depositClusterTileSQL
			args = []any{c.Z, c.X, c.Y, nullable(f.Commodity), nullable(f.State), nullable(f.Status), tiles.DepositClusterGrid}
		} else {
			sql = depositTileSQL
			args = []any{c.Z, c.X, c.Y, nullable(f.Commodity), nullable(f.State), nullable(f.Status)}
		}
	case "tenements":
		if c.Z < tiles.MinTenementZoom {
			return []byte{}, nil
		}
		sql = tenementTileSQL
		args = []any{c.Z, c.X, c.Y, nullable(f.State), nullable(f.Status), tiles.SimplifyTolerance(c.Z)}
	default:
		return nil, ErrNotFound
	}
	var mvt []byte
	if err := s.pool.QueryRow(ctx, sql, args...).Scan(&mvt); err != nil {
		return nil, err
	}
	return mvt, nil
}

type DepositHit struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Commodities []string `json:"commodities"`
	State       string   `json:"state"`
	Status      *string  `json:"status"`
	Lon         float64  `json:"lon"`
	Lat         float64  `json:"lat"`
}

// Search finds deposits by name (prefix or fuzzy trigram match), best first.
func (s *Store) Search(ctx context.Context, q string, f tiles.Filter, limit int) ([]DepositHit, error) {
	rows, err := s.pool.Query(ctx, `
SELECT id, name, commodities, state, status, ST_X(geom), ST_Y(geom)
FROM deposits
WHERE (name ILIKE $1 || '%' OR name % $1)
  AND ($2::text IS NULL OR $2 = ANY (commodities))
  AND ($3::text IS NULL OR state = $3)
ORDER BY (name ILIKE $1 || '%') DESC, similarity(name, $1) DESC, name
LIMIT $4`, q, nullable(f.Commodity), nullable(f.State), limit)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[DepositHit])
}

// Deposit returns one deposit by id.
func (s *Store) Deposit(ctx context.Context, id string) (DepositHit, error) {
	rows, err := s.pool.Query(ctx, `
SELECT id, name, commodities, state, status, ST_X(geom), ST_Y(geom) FROM deposits WHERE id = $1`, id)
	if err != nil {
		return DepositHit{}, err
	}
	hit, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[DepositHit])
	if errors.Is(err, pgx.ErrNoRows) {
		return DepositHit{}, ErrNotFound
	}
	return hit, err
}

// Deposit input for ingestion.
type DepositIn struct {
	Source, SourceID, Name, State string
	Status                        *string
	Commodities                   []string
	Lon, Lat                      float64
}

// UpsertDeposits writes a batch in one round trip and returns how many rows it touched.
func (s *Store) UpsertDeposits(ctx context.Context, in []DepositIn) (int, error) {
	batch := &pgx.Batch{}
	for _, d := range in {
		batch.Queue(`
INSERT INTO deposits (id, source, name, commodities, state, status, geom, geom_3857, updated_at)
VALUES ($1, $2, $3, $4, $5, $6, ST_SetSRID(ST_MakePoint($7, $8), 4326),
        ST_Transform(ST_SetSRID(ST_MakePoint($7, $8), 4326), 3857), now())
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name, commodities = EXCLUDED.commodities, state = EXCLUDED.state,
  status = EXCLUDED.status, geom = EXCLUDED.geom, geom_3857 = EXCLUDED.geom_3857, updated_at = now()`,
			d.Source+":"+d.SourceID, d.Source, d.Name, d.Commodities, d.State, d.Status, d.Lon, d.Lat)
	}
	br := s.pool.SendBatch(ctx, batch)
	defer br.Close()
	for range in {
		if _, err := br.Exec(); err != nil {
			return 0, err
		}
	}
	return len(in), nil
}
