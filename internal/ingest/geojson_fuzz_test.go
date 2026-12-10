package ingest

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"
)

func FuzzGeoJSONParse(f *testing.F) {
	data, err := os.ReadFile("../../mappings/sample.json")
	if err != nil {
		f.Fatal(err)
	}
	var mapping Mapping
	if err := json.Unmarshal(data, &mapping); err != nil {
		f.Fatal(err)
	}
	sample, err := os.ReadFile("../../testdata/deposits_sample.geojson")
	if err != nil {
		f.Fatal(err)
	}
	// Confirm the fixture and mapping exercise the successful ingest path.
	deposits, _, err := Parse(bytes.NewReader(sample), mapping)
	if err != nil || len(deposits) == 0 {
		f.Fatalf("sample yielded %d deposits, error: %v", len(deposits), err)
	}
	f.Add(sample)
	f.Add([]byte(`{"features":[]}`))
	f.Add([]byte{})

	f.Fuzz(func(t *testing.T, input []byte) {
		// Invalid input may return an error. A panic fails the fuzz test.
		_, _, _ = Parse(bytes.NewReader(input), mapping)
	})
}
