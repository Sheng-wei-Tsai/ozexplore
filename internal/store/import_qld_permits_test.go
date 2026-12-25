package store

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

type permitRow struct {
	ID     string
	Source string
	State  string
	Label  string
	Kind   string
	Status string
	Lon    float64
	Lat    float64
}

func withDatabaseName(rawURL, dbName string) (string, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return "", err
	}
	u.Path = "/" + dbName
	return u.String(), nil
}

func createIsolatedDatabase(t *testing.T, baseURL string) (*Store, string) {
	t.Helper()
	ctx := context.Background()

	admin, err := pgx.Connect(ctx, baseURL)
	if err != nil {
		t.Fatalf("connect admin database: %v", err)
	}

	dbName := fmt.Sprintf("ozexplore_permits_test_%d_%d", os.Getpid(), time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+pgx.Identifier{dbName}.Sanitize()); err != nil {
		admin.Close(ctx)
		t.Fatalf("create isolated database %s: %v", dbName, err)
	}

	isoURL, err := withDatabaseName(baseURL, dbName)
	if err != nil {
		_, _ = admin.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{dbName}.Sanitize()+" WITH (FORCE)")
		admin.Close(ctx)
		t.Fatalf("build isolated database url: %v", err)
	}

	s, err := Open(ctx, isoURL)
	if err != nil {
		_, _ = admin.Exec(ctx, "DROP DATABASE IF EXISTS "+pgx.Identifier{dbName}.Sanitize()+" WITH (FORCE)")
		admin.Close(ctx)
		t.Fatalf("open isolated database %s: %v", dbName, err)
	}

	t.Cleanup(func() {
		s.Close()
		dropCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _ = admin.Exec(dropCtx, "DROP DATABASE IF EXISTS "+pgx.Identifier{dbName}.Sanitize()+" WITH (FORCE)")
		_ = admin.Close(dropCtx)
	})

	if err := s.Migrate(ctx); err != nil {
		t.Fatalf("migrate isolated database %s: %v", dbName, err)
	}
	return s, isoURL
}

func writePermitSnapshot(t *testing.T, dir, name string, features []map[string]any) string {
	t.Helper()
	payload, err := json.Marshal(map[string]any{
		"type":     "FeatureCollection",
		"features": features,
	})
	if err != nil {
		t.Fatalf("marshal snapshot %s: %v", name, err)
	}
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, payload, 0o600); err != nil {
		t.Fatalf("write snapshot %s: %v", name, err)
	}
	return p
}

func permitFeature(id, label, kind, status string, minLon, minLat, maxLon, maxLat float64) map[string]any {
	return map[string]any{
		"type": "Feature",
		"properties": map[string]any{
			"id":     id,
			"label":  label,
			"kind":   kind,
			"status": status,
		},
		"geometry": map[string]any{
			"type": "Polygon",
			"coordinates": [][][]float64{{
				{minLon, minLat},
				{maxLon, minLat},
				{maxLon, maxLat},
				{minLon, maxLat},
				{minLon, minLat},
			}},
		},
	}
}

func runPermitImport(ctx context.Context, dbURL, snapshotPath string) ([]byte, error) {
	scriptPath := filepath.Join("..", "..", "scripts", "import_qld_permits.py")
	cmd := exec.CommandContext(ctx, "python3", scriptPath, snapshotPath)
	env := make([]string, 0, len(os.Environ())+1)
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "DATABASE_URL=") {
			env = append(env, kv)
		}
	}
	cmd.Env = append(env, "DATABASE_URL="+dbURL)
	return cmd.CombinedOutput()
}

func fetchTenements(t *testing.T, s *Store) map[string]permitRow {
	t.Helper()
	rows, err := s.pool.Query(context.Background(), `
SELECT id, source, state, label, coalesce(kind, ''), coalesce(status, ''),
       round(ST_X(ST_Centroid(geom))::numeric, 4)::float8,
       round(ST_Y(ST_Centroid(geom))::numeric, 4)::float8
FROM tenements
ORDER BY id`)
	if err != nil {
		t.Fatalf("query tenements: %v", err)
	}
	defer rows.Close()

	out := make(map[string]permitRow)
	for rows.Next() {
		var r permitRow
		if err := rows.Scan(&r.ID, &r.Source, &r.State, &r.Label, &r.Kind, &r.Status, &r.Lon, &r.Lat); err != nil {
			t.Fatalf("scan tenement: %v", err)
		}
		out[r.ID] = r
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate tenements: %v", err)
	}
	return out
}

func TestImportQLDPermitsReplacesStaleRows(t *testing.T) {
	baseURL := os.Getenv("TEST_DATABASE_URL")
	if baseURL == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}

	s, isoURL := createIsolatedDatabase(t, baseURL)
	ctx := context.Background()

	// Seed rows from other sources (both another state and QLD) that must never be deleted.
	_, err := s.pool.Exec(ctx, `
INSERT INTO tenements (id, source, state, label, kind, status, geom, geom_3857)
VALUES
  ('WA:E 45/1', 'wa-dmirs', 'WA', 'E 45/1', 'Exploration licence', 'Granted',
   ST_Multi(ST_MakeEnvelope(120.0, -22.0, 120.1, -21.9, 4326)),
   ST_Transform(ST_Multi(ST_MakeEnvelope(120.0, -22.0, 120.1, -21.9, 4326)), 3857)),
  ('QLD:HIST-1', 'qld-historic', 'QLD', 'HIST 1', 'Historic permit', 'Expired',
   ST_Multi(ST_MakeEnvelope(140.0, -20.5, 140.1, -20.4, 4326)),
   ST_Transform(ST_Multi(ST_MakeEnvelope(140.0, -20.5, 140.1, -20.4, 4326)), 3857))`)
	if err != nil {
		t.Fatalf("seed non-qld-current tenements: %v", err)
	}

	tmpDir := t.TempDir()
	firstSnapshot := writePermitSnapshot(t, tmpDir, "snapshot-1.geojson", []map[string]any{
		permitFeature("EPM-1", "EPM 1", "Exploration Permit Mineral", "Granted", 140.6, -20.5, 140.7, -20.4),
		permitFeature("EPM-2", "EPM 2", "Exploration Permit Mineral", "Application", 140.8, -20.5, 140.9, -20.4),
		permitFeature("EPM-3", "EPM 3", "Mining Lease", "Granted", 141.0, -20.5, 141.1, -20.4),
	})

	if out, err := runPermitImport(ctx, isoURL, firstSnapshot); err != nil {
		t.Fatalf("first import failed: %v\n%s", err, out)
	}

	afterFirst := fetchTenements(t, s)
	if len(afterFirst) != 5 {
		t.Fatalf("expected 5 tenements after first import, got %d: %+v", len(afterFirst), afterFirst)
	}

	// Second snapshot: EPM-1 unchanged, EPM-2 updated (status + geometry), EPM-3 removed.
	secondSnapshot := writePermitSnapshot(t, tmpDir, "snapshot-2.geojson", []map[string]any{
		permitFeature("EPM-1", "EPM 1", "Exploration Permit Mineral", "Granted", 140.6, -20.5, 140.7, -20.4),
		permitFeature("EPM-2", "EPM 2", "Exploration Permit Mineral", "Granted", 140.85, -20.55, 140.95, -20.45),
	})

	if out, err := runPermitImport(ctx, isoURL, secondSnapshot); err != nil {
		t.Fatalf("second import failed: %v\n%s", err, out)
	}

	afterSecond := fetchTenements(t, s)
	if len(afterSecond) != 4 {
		t.Fatalf("expected 4 tenements after second import, got %d: %+v", len(afterSecond), afterSecond)
	}
	if _, exists := afterSecond["QLD:EPM-3"]; exists {
		t.Fatalf("expected stale permit QLD:EPM-3 to be deleted, still present: %+v", afterSecond["QLD:EPM-3"])
	}

	unchanged := afterSecond["QLD:EPM-1"]
	if unchanged.Source != "qld-current" || unchanged.Label != "EPM 1" || unchanged.Status != "Granted" ||
		math.Abs(unchanged.Lon-140.65) > 1e-4 || math.Abs(unchanged.Lat-(-20.45)) > 1e-4 {
		t.Fatalf("unchanged permit mutated: %+v", unchanged)
	}

	updated := afterSecond["QLD:EPM-2"]
	if updated.Source != "qld-current" || updated.Status != "Granted" ||
		math.Abs(updated.Lon-140.9) > 1e-4 || math.Abs(updated.Lat-(-20.5)) > 1e-4 {
		t.Fatalf("updated permit did not reflect new attributes/geometry: %+v", updated)
	}

	if other, ok := afterSecond["WA:E 45/1"]; !ok || other.Source != "wa-dmirs" {
		t.Fatalf("expected WA row from another source to survive, got %+v (ok=%v)", other, ok)
	}
	if hist, ok := afterSecond["QLD:HIST-1"]; !ok || hist.Source != "qld-historic" {
		t.Fatalf("expected QLD row from another source to survive, got %+v (ok=%v)", hist, ok)
	}

	// Empty snapshot must be refused without touching existing rows.
	emptySnapshot := writePermitSnapshot(t, tmpDir, "empty.geojson", []map[string]any{})
	if out, err := runPermitImport(ctx, isoURL, emptySnapshot); err == nil {
		t.Fatalf("expected empty snapshot import to fail, succeeded:\n%s", out)
	}
	afterEmpty := fetchTenements(t, s)
	if len(afterEmpty) != 4 {
		t.Fatalf("expected 4 tenements to survive refused empty snapshot, got %d: %+v", len(afterEmpty), afterEmpty)
	}
}
