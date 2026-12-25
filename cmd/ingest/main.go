// Command ingest loads a GeoJSON file of deposits into PostGIS.
//
//	ingest -mapping mappings/ga-ozmin.json -file deposits.geojson
//
// Download the GeoJSON from the source first (for a WFS: GetFeature with
// outputFormat=application/json and srsName=EPSG:4326), keep it out of git,
// and record the source and licence in docs/data-sources.md.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"

	"github.com/Sheng-wei-Tsai/ozexplore/internal/ingest"
	"github.com/Sheng-wei-Tsai/ozexplore/internal/store"
)

func main() {
	mappingPath := flag.String("mapping", "", "JSON file describing the source's field names")
	file := flag.String("file", "", "GeoJSON FeatureCollection to load")
	batch := flag.Int("batch", 1000, "rows per database round trip")
	flag.Parse()
	if *mappingPath == "" || *file == "" {
		flag.Usage()
		os.Exit(2)
	}
	if err := run(*mappingPath, *file, *batch); err != nil {
		fmt.Fprintln(os.Stderr, "ingest:", err)
		os.Exit(1)
	}
}

func run(mappingPath, file string, batch int) error {
	mf, err := os.Open(mappingPath)
	if err != nil {
		return err
	}
	defer mf.Close()
	m, err := ingest.LoadMapping(mf)
	if err != nil {
		return err
	}
	f, err := os.Open(file)
	if err != nil {
		return err
	}
	defer f.Close()
	deposits, skipped, err := ingest.Parse(f, m)
	if err != nil {
		return err
	}

	url := os.Getenv("DATABASE_URL")
	if url == "" {
		url = "postgres://postgres:postgres@localhost:5432/ozexplore"
	}
	ctx := context.Background()
	db, err := store.Open(ctx, url)
	if err != nil {
		return err
	}
	defer db.Close()
	if err := db.Migrate(ctx); err != nil {
		return err
	}
	loaded := 0
	for start := 0; start < len(deposits); start += batch {
		end := min(start+batch, len(deposits))
		n, err := db.UpsertDeposits(ctx, deposits[start:end])
		if err != nil {
			return fmt.Errorf("batch at %d: %w", start, err)
		}
		loaded += n
	}
	fmt.Printf("loaded %d deposits from %s, skipped %d\n", loaded, m.Source, len(skipped))
	for i, s := range skipped {
		if i == 20 {
			fmt.Printf("  … %d more\n", len(skipped)-20)
			break
		}
		fmt.Printf("  feature %d: %s\n", s.Index, s.Reason)
	}
	if _, err := db.Pool().Exec(ctx, "VACUUM (ANALYZE) deposits"); err != nil {
		fmt.Fprintf(os.Stderr, "ingest: warning: vacuum analyze deposits: %v\n", err)
	}
	return nil
}
