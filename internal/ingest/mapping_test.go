package ingest

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLoadMapping(t *testing.T) {
	valid := `{"source":"sample","id":"uid","name":"label","commodities":"commods","state":"jurisdiction","status":"stage"}`
	tests := []struct {
		name    string
		in      string
		wantErr string
	}{
		{name: "valid", in: valid},
		{name: "unknown key", in: `{"source":"sample","name":"label","state":"jurisdiction","comodities":"x"}`, wantErr: "comodities"},
		{name: "missing name", in: `{"source":"sample","state":"jurisdiction"}`, wantErr: "name"},
		{name: "blank name", in: `{"source":"sample","name":"  ","state":"jurisdiction"}`, wantErr: "name"},
		{name: "missing state", in: `{"source":"sample","name":"label"}`, wantErr: "state"},
		{name: "blank state", in: `{"source":"sample","name":"label","state":""}`, wantErr: "state"},
		{name: "bad source", in: `{"source":"Bad Source","name":"label","state":"jurisdiction"}`, wantErr: "source"},
		{name: "trailing data", in: valid + `{"extra":true}`, wantErr: "trailing"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := LoadMapping(strings.NewReader(tt.in))
			if tt.wantErr == "" {
				if err != nil {
					t.Fatal(err)
				}
				if got.Source != "sample" || got.ID != "uid" || got.Name != "label" || got.Commodities != "commods" || got.State != "jurisdiction" || got.Status != "stage" {
					t.Fatalf("loaded mapping = %+v", got)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
				t.Fatalf("error %v, want it to mention %q", err, tt.wantErr)
			}
		})
	}
}

func TestLoadCommittedMappings(t *testing.T) {
	paths, err := filepath.Glob("../../mappings/*.json")
	if err != nil {
		t.Fatal(err)
	}
	if len(paths) != 6 {
		t.Fatalf("want 6 mapping files, got %d: %v", len(paths), paths)
	}
	for _, p := range paths {
		f, err := os.Open(p)
		if err != nil {
			t.Fatal(err)
		}
		_, err = LoadMapping(f)
		f.Close()
		if err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
}
