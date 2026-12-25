package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/Sheng-wei-Tsai/ozexplore/internal/store"
)

const syntheticSource = "test-synthetic"

func TestRun(t *testing.T) {
	raw := os.Getenv("TEST_DATABASE_URL")
	if raw == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	raw = createOwnDatabase(t, raw)
	schema := fmt.Sprintf("oz_ingest_%d", time.Now().UnixNano())
	if err := createSchema(raw, schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { deleteSynthetic(t, raw, schema) })

	isolated, err := databaseURLWithSchema(raw, schema)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("DATABASE_URL", isolated)

	dir := t.TempDir()
	features := filepath.Join(dir, "deposits.geojson")
	if err := os.WriteFile(features, []byte(syntheticFeatures), 0o644); err != nil {
		t.Fatal(err)
	}

	misspelled := filepath.Join(dir, "misspelled.json")
	if err := os.WriteFile(misspelled, []byte(`{"source":"test-synthetic","name":"label","state":"jurisdiction","comodities":"x"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run(misspelled, features, 1); err == nil {
		t.Fatal("misspelled mapping field succeeded")
	}
	badSource := filepath.Join(dir, "bad-source.json")
	if err := os.WriteFile(badSource, []byte(`{"source":"Bad Source","name":"label","state":"jurisdiction"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run(badSource, features, 1); err == nil {
		t.Fatal("invalid source succeeded")
	}
	if depositsExist(t, raw, schema) {
		t.Fatal("validation failure wrote deposits")
	}

	mapping := filepath.Join(dir, "mapping.json")
	if err := os.WriteFile(mapping, []byte(syntheticMapping), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := run(mapping, features, 1); err != nil {
		t.Fatal(err)
	}
	if err := run(mapping, features, 1); err != nil {
		t.Fatal(err)
	}
	assertSynthetic(t, isolated)
}

func databaseURLWithSchema(raw, schema string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", err
	}
	q := u.Query()
	q.Set("search_path", schema+",public")
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func TestDatabaseURLWithSchemaSearchPath(t *testing.T) {
	raw := "postgres://postgres:postgres@127.0.0.1:5432/ozexplore?sslmode=disable"
	schema := "oz_ingest_1"
	got, err := databaseURLWithSchema(raw, schema)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(got, "options=") || strings.Contains(got, "+search_path") || strings.Contains(got, "-c") {
		t.Fatalf("url = %s, want search_path without -c options", got)
	}
	cfg, err := pgx.ParseConfig(got)
	if err != nil {
		t.Fatal(err)
	}
	want := schema + ",public"
	if cfg.RuntimeParams["search_path"] != want {
		t.Fatalf("RuntimeParams[search_path] = %q, want %q", cfg.RuntimeParams["search_path"], want)
	}
	if cfg.RuntimeParams["options"] != "" {
		t.Fatalf("RuntimeParams[options] = %q", cfg.RuntimeParams["options"])
	}
}

// createOwnDatabase returns the URL of a new database that is dropped when the
// test ends. A separate schema is not enough: Migrate would install pg_trgm
// into it, and extensions are shared by the whole database, so internal/store
// tests running at the same time would fail to find gin_trgm_ops.
func createOwnDatabase(t *testing.T, raw string) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	admin, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close(ctx)
	name := fmt.Sprintf("ozexplore_ingest_test_%d_%d", os.Getpid(), time.Now().UnixNano())
	ident := pgx.Identifier{name}.Sanitize()
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+ident); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		conn, err := pgx.Connect(ctx, raw)
		if err != nil {
			t.Errorf("cleanup connect: %v", err)
			return
		}
		defer conn.Close(ctx)
		if _, err := conn.Exec(ctx, "DROP DATABASE IF EXISTS "+ident+" WITH (FORCE)"); err != nil {
			t.Errorf("cleanup database: %v", err)
		}
	})
	u.Path = "/" + name
	return u.String()
}

func createSchema(dbURL, schema string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, dbURL)
	if err != nil {
		return err
	}
	defer conn.Close(ctx)
	_, err = conn.Exec(ctx, "CREATE SCHEMA "+pgx.Identifier{schema}.Sanitize())
	return err
}

func deleteSynthetic(t *testing.T, dbURL, schema string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, dbURL)
	if err != nil {
		t.Errorf("cleanup connect: %v", err)
		return
	}
	defer conn.Close(ctx)
	ident := pgx.Identifier{schema}.Sanitize()
	_, _ = conn.Exec(ctx, fmt.Sprintf(`DELETE FROM %s.deposits WHERE source = '%s'`, ident, syntheticSource))
	if _, err := conn.Exec(ctx, "DROP SCHEMA IF EXISTS "+ident+" CASCADE"); err != nil {
		t.Errorf("cleanup schema: %v", err)
	}
}

func depositsExist(t *testing.T, dbURL, schema string) bool {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, dbURL)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	var exists bool
	err = conn.QueryRow(ctx, `
SELECT EXISTS (
  SELECT 1 FROM information_schema.tables
  WHERE table_schema = $1 AND table_name = 'deposits')`, schema).Scan(&exists)
	if err != nil {
		t.Fatal(err)
	}
	return exists
}

func assertSynthetic(t *testing.T, dbURL string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	db, err := store.Open(ctx, dbURL)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	rows, err := db.Pool().Query(ctx, `
SELECT id, name, commodities, state, status, ST_X(geom), ST_Y(geom)
FROM deposits WHERE source = $1 ORDER BY id`, syntheticSource)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	type gotRow struct {
		id, name, state, status string
		commodities             []string
		lon, lat                float64
	}
	var got []gotRow
	for rows.Next() {
		var r gotRow
		var status *string
		if err := rows.Scan(&r.id, &r.name, &r.commodities, &r.state, &status, &r.lon, &r.lat); err != nil {
			t.Fatal(err)
		}
		if status != nil {
			r.status = *status
		}
		got = append(got, r)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	want := []gotRow{
		{id: "test-synthetic:1", name: "Alpha", commodities: []string{"AU", "CU"}, state: "WA", status: "operating", lon: 121.47, lat: -30.75},
		{id: "test-synthetic:2", name: "Beta", commodities: []string{"PB", "ZN"}, state: "QLD", status: "historic", lon: 139.49, lat: -20.73},
	}
	if len(got) != len(want) {
		t.Fatalf("rows = %d, want %d (repeat import must stay idempotent)", len(got), len(want))
	}
	for i := range want {
		g, w := got[i], want[i]
		if g.id != w.id || g.name != w.name || g.state != w.state || g.status != w.status || g.lon != w.lon || g.lat != w.lat || len(g.commodities) != len(w.commodities) {
			t.Fatalf("row %d = %+v, want %+v", i, g, w)
		}
		for j := range w.commodities {
			if g.commodities[j] != w.commodities[j] {
				t.Fatalf("row %d commodities = %v, want %v", i, g.commodities, w.commodities)
			}
		}
	}
}

const syntheticMapping = `{"source":"test-synthetic","id":"uid","name":"label","commodities":"commods","state":"jurisdiction","status":"stage"}`

const syntheticFeatures = `{
  "type": "FeatureCollection",
  "features": [
    {"type":"Feature","properties":{"uid":"1","label":"Alpha","commods":"au, cu","jurisdiction":"Western Australia","stage":"operating"},"geometry":{"type":"Point","coordinates":[121.47,-30.75]}},
    {"type":"Feature","properties":{"uid":"2","label":"Beta","commods":["PB","ZN"],"jurisdiction":"QLD","stage":"historic"},"geometry":{"type":"Point","coordinates":[139.49,-20.73]}}
  ]
}`
