package ingest

import (
	"os"
	"reflect"
	"strings"
	"testing"
)

var sampleMapping = Mapping{Source: "sample", ID: "uid", Name: "label", Commodities: "commods", State: "jurisdiction", Status: "stage"}

func TestParseSample(t *testing.T) {
	f, err := os.Open("../../testdata/deposits_sample.geojson")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	got, skipped, err := Parse(f, sampleMapping)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("want 2 deposits, got %d: %+v", len(got), got)
	}
	if got[0].SourceID != "1001" || got[0].State != "WA" || !reflect.DeepEqual(got[0].Commodities, []string{"AU", "AG"}) || *got[0].Status != "Operating mine" {
		t.Errorf("first deposit wrong: %+v", got[0])
	}
	if got[1].SourceID != "1002" || !reflect.DeepEqual(got[1].Commodities, []string{"CU", "PB", "ZN"}) || got[1].Status != nil {
		t.Errorf("numeric id, mixed commodity list or empty status handled wrong: %+v", got[1])
	}
	reasons := map[string]bool{}
	for _, s := range skipped {
		reasons[strings.SplitN(s.Reason, " ", 2)[0]] = true
	}
	for _, want := range []string{"outside", "not", "unknown", "missing"} {
		if !reasons[want] {
			t.Errorf("expected a skip reason starting %q, got %+v", want, skipped)
		}
	}
}

func TestParseRejectsIncompleteMapping(t *testing.T) {
	if _, _, err := Parse(strings.NewReader(`{"features":[]}`), Mapping{Source: "x"}); err == nil {
		t.Fatal("mapping without name/state accepted")
	}
}

func TestNormalizeState(t *testing.T) {
	for in, want := range map[string]string{"Western Australia": "WA", "w.a.": "WA", " qld ": "QLD", "Tasmania": "TAS"} {
		if got, ok := NormalizeState(in); !ok || got != want {
			t.Errorf("NormalizeState(%q) = %q, %v", in, got, ok)
		}
	}
	if _, ok := NormalizeState("Atlantis"); ok {
		t.Error("unknown state accepted")
	}
}
