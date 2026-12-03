// Package ingest turns GeoJSON point features (e.g. a WFS GetFeature response
// with outputFormat=application/json) into deposits.
//
// Field names differ between sources, so they come from a Mapping rather than
// being hard-coded. Verify a source's real field names (DescribeFeatureType or
// one sample feature) before writing its Mapping.
package ingest

import (
	"encoding/json"
	"fmt"
	"io"
	"regexp"
	"strings"

	"github.com/Sheng-wei-Tsai/ozexplore/internal/store"
)

// Mapping names the properties to read. Empty Status means "not available".
type Mapping struct {
	Source      string `json:"source"` // short source key, e.g. "ga-ozmin"
	ID          string `json:"id"`     // property holding a stable id; "" uses the feature id
	Name        string `json:"name"`
	Commodities string `json:"commodities"` // a list, or a string separated by , ; / or |
	State       string `json:"state"`       // full name or abbreviation
	Status      string `json:"status"`
}

type featureCollection struct {
	Features []struct {
		ID         any            `json:"id"`
		Properties map[string]any `json:"properties"`
		Geometry   *struct {
			Type        string          `json:"type"`
			Coordinates json.RawMessage `json:"coordinates"`
		} `json:"geometry"`
	} `json:"features"`
}

// Skipped explains why a feature was not imported, for the ingest report.
type Skipped struct {
	Index  int
	Reason string
}

var stateNames = map[string]string{
	"ACT": "ACT", "AUSTRALIAN CAPITAL TERRITORY": "ACT",
	"NSW": "NSW", "NEW SOUTH WALES": "NSW",
	"NT": "NT", "NORTHERN TERRITORY": "NT",
	"QLD": "QLD", "QUEENSLAND": "QLD",
	"SA": "SA", "SOUTH AUSTRALIA": "SA",
	"TAS": "TAS", "TASMANIA": "TAS",
	"VIC": "VIC", "VICTORIA": "VIC",
	"WA": "WA", "WESTERN AUSTRALIA": "WA",
	"OFFSHORE": "OFFSHORE",
}

// NormalizeState maps "Western Australia", "wa" or "W.A." to "WA".
func NormalizeState(s string) (string, bool) {
	k := strings.ToUpper(strings.TrimSpace(strings.ReplaceAll(s, ".", "")))
	v, ok := stateNames[k]
	return v, ok
}

var commoditySplit = regexp.MustCompile(`[,;/|]+`)

// NormalizeCommodities upper-cases, trims, splits and de-duplicates commodity values.
func NormalizeCommodities(v any) []string {
	var parts []string
	switch t := v.(type) {
	case string:
		parts = commoditySplit.Split(t, -1)
	case []any:
		for _, x := range t {
			if s, ok := x.(string); ok {
				parts = append(parts, commoditySplit.Split(s, -1)...)
			}
		}
	}
	seen := map[string]bool{}
	out := []string{}
	for _, p := range parts {
		p = strings.ToUpper(strings.TrimSpace(p))
		if p != "" && len(p) <= 30 && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	return out
}

func str(v any) string {
	switch t := v.(type) {
	case string:
		return strings.TrimSpace(t)
	case float64:
		return strings.TrimSuffix(strings.TrimRight(fmt.Sprintf("%f", t), "0"), ".")
	}
	return ""
}

// Parse reads a FeatureCollection and returns deposits plus the features it skipped.
func Parse(r io.Reader, m Mapping) ([]store.DepositIn, []Skipped, error) {
	if m.Source == "" || m.Name == "" || m.State == "" {
		return nil, nil, fmt.Errorf("mapping needs source, name and state")
	}
	var fc featureCollection
	if err := json.NewDecoder(r).Decode(&fc); err != nil {
		return nil, nil, fmt.Errorf("decode GeoJSON: %w", err)
	}
	var out []store.DepositIn
	var skipped []Skipped
	for i, f := range fc.Features {
		skip := func(reason string) { skipped = append(skipped, Skipped{i, reason}) }
		if f.Geometry == nil || f.Geometry.Type != "Point" {
			skip("not a point geometry")
			continue
		}
		var xy []float64
		if err := json.Unmarshal(f.Geometry.Coordinates, &xy); err != nil || len(xy) < 2 {
			skip("bad coordinates")
			continue
		}
		lon, lat := xy[0], xy[1]
		if lon < 96 || lon > 168 || lat < -55 || lat > -8 {
			skip("outside Australia (check the CRS is EPSG:4326 lon/lat)")
			continue
		}
		p := f.Properties
		id := str(f.ID)
		if m.ID != "" {
			id = str(p[m.ID])
		}
		name := str(p[m.Name])
		state, ok := NormalizeState(str(p[m.State]))
		switch {
		case id == "":
			skip("missing id")
			continue
		case name == "":
			skip("missing name")
			continue
		case !ok:
			skip("unknown state " + str(p[m.State]))
			continue
		}
		d := store.DepositIn{
			Source: m.Source, SourceID: id, Name: name, State: state,
			Commodities: NormalizeCommodities(p[m.Commodities]), Lon: lon, Lat: lat,
		}
		if m.Status != "" {
			if s := str(p[m.Status]); s != "" {
				d.Status = &s
			}
		}
		out = append(out, d)
	}
	return out, skipped, nil
}
