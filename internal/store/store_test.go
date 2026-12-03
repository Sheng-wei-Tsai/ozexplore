package store

import (
	"context"
	"errors"
	"os"
	"testing"

	"github.com/Sheng-wei-Tsai/ozexplore/internal/tiles"
)

// Integration tests against PostGIS. Set TEST_DATABASE_URL to a throwaway database.
func openTest(t *testing.T) *Store {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()
	s, err := Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	if err := s.Migrate(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := s.pool.Exec(ctx, "TRUNCATE deposits, tenements"); err != nil {
		t.Fatal(err)
	}
	return s
}

func strp(s string) *string { return &s }

func seed(t *testing.T, s *Store) {
	t.Helper()
	ctx := context.Background()
	_, err := s.UpsertDeposits(ctx, []DepositIn{
		{Source: "test", SourceID: "1", Name: "Kalgoorlie Example", State: "WA", Status: strp("Operating mine"), Commodities: []string{"AU"}, Lon: 121.47, Lat: -30.75},
		{Source: "test", SourceID: "2", Name: "Mount Isa Example", State: "QLD", Status: strp("Operating mine"), Commodities: []string{"CU", "PB", "ZN"}, Lon: 139.49, Lat: -20.73},
		{Source: "test", SourceID: "3", Name: "Broken Hill Example", State: "NSW", Status: strp("Historic"), Commodities: []string{"PB", "ZN", "AG"}, Lon: 141.47, Lat: -31.95},
	})
	if err != nil {
		t.Fatal(err)
	}
	// A 10 km square tenement around the Mount Isa point.
	_, err = s.pool.Exec(ctx, `
INSERT INTO tenements (id, source, state, label, kind, status, geom, geom_3857)
SELECT 'QLD:EPM 1', 'test', 'QLD', 'EPM 1', 'Exploration permit', 'Granted', g, ST_Transform(g, 3857)
FROM (SELECT ST_Multi(ST_MakeEnvelope(139.44, -20.78, 139.54, -20.68, 4326)) AS g) x`)
	if err != nil {
		t.Fatal(err)
	}
}

// Tile x/y containing a lon/lat at zoom z.
func tileFor(t *testing.T, s *Store, z int, lon, lat float64) tiles.Coord {
	t.Helper()
	var x, y int
	err := s.pool.QueryRow(context.Background(), `
SELECT floor((($1::float8 + 180) / 360) * 2^$3::int)::int,
       floor((1 - ln(tan(radians($2::float8)) + 1 / cos(radians($2::float8))) / pi()) / 2 * 2^$3::int)::int`, lon, lat, z).Scan(&x, &y)
	if err != nil {
		t.Fatal(err)
	}
	return tiles.Coord{Z: z, X: x, Y: y}
}

func TestDepositTileAndFilters(t *testing.T) {
	s := openTest(t)
	seed(t, s)
	ctx := context.Background()
	c := tileFor(t, s, 5, 139.49, -20.73)

	all, err := s.Tile(ctx, "deposits", c, tiles.Filter{})
	if err != nil || len(all) == 0 {
		t.Fatalf("expected a non-empty tile, got %d bytes, %v", len(all), err)
	}
	gold, err := s.Tile(ctx, "deposits", c, tiles.Filter{Commodity: "AU"})
	if err != nil {
		t.Fatal(err)
	}
	if len(gold) != 0 {
		t.Fatalf("Mount Isa tile has no gold deposits, got %d bytes", len(gold))
	}
	copperQLD, _ := s.Tile(ctx, "deposits", c, tiles.Filter{Commodity: "CU", State: "QLD", Status: "operating"})
	if len(copperQLD) == 0 {
		t.Fatal("copper + QLD + operating filter should match")
	}
}

func TestTenementTileRespectsMinZoom(t *testing.T) {
	s := openTest(t)
	seed(t, s)
	ctx := context.Background()
	low, _ := s.Tile(ctx, "tenements", tileFor(t, s, tiles.MinTenementZoom-1, 139.49, -20.73), tiles.Filter{})
	if len(low) != 0 {
		t.Fatal("tenements must be empty below the minimum zoom")
	}
	high, err := s.Tile(ctx, "tenements", tileFor(t, s, 10, 139.49, -20.73), tiles.Filter{State: "QLD"})
	if err != nil || len(high) == 0 {
		t.Fatalf("expected tenement tile, got %d bytes, %v", len(high), err)
	}
}

func TestSearchIsFuzzyAndFiltered(t *testing.T) {
	s := openTest(t)
	seed(t, s)
	ctx := context.Background()
	hits, err := s.Search(ctx, "mount isa", tiles.Filter{}, 10)
	if err != nil || len(hits) == 0 || hits[0].Name != "Mount Isa Example" {
		t.Fatalf("prefix search: %+v, %v", hits, err)
	}
	typo, _ := s.Search(ctx, "Brokn Hill", tiles.Filter{}, 10)
	if len(typo) == 0 || typo[0].Name != "Broken Hill Example" {
		t.Fatalf("fuzzy search should tolerate a typo: %+v", typo)
	}
	none, _ := s.Search(ctx, "mount isa", tiles.Filter{State: "WA"}, 10)
	if len(none) != 0 {
		t.Fatalf("state filter ignored: %+v", none)
	}
}

func TestUpsertIsIdempotentAndDepositLookup(t *testing.T) {
	s := openTest(t)
	seed(t, s)
	ctx := context.Background()
	// Re-ingesting the same source ids must update rows, not duplicate them.
	if _, err := s.UpsertDeposits(ctx, []DepositIn{{Source: "test", SourceID: "2", Name: "Mount Isa Example", State: "QLD", Commodities: []string{"CU", "PB", "ZN"}, Lon: 139.49, Lat: -20.73}}); err != nil {
		t.Fatal(err)
	}
	var n int
	_ = s.pool.QueryRow(ctx, "SELECT count(*) FROM deposits").Scan(&n)
	if n != 3 {
		t.Fatalf("expected 3 deposits after re-ingest, got %d", n)
	}
	d, err := s.Deposit(ctx, "test:2")
	if err != nil || d.State != "QLD" || len(d.Commodities) != 3 {
		t.Fatalf("lookup: %+v, %v", d, err)
	}
	if _, err := s.Deposit(ctx, "test:missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing id: %v", err)
	}
}
