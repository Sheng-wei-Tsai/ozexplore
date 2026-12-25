package ingest

import (
	"encoding/json"
	"fmt"
	"io"
	"regexp"
	"strings"
)

// sourceKey is the allowed form of Mapping.Source (for example "ga-ozmin").
var sourceKey = regexp.MustCompile(`^[a-z0-9-]+$`)

// LoadMapping decodes one mapping object and rejects unknown fields, trailing
// JSON, a blank source/name/state, and a source that is not a short key.
func LoadMapping(r io.Reader) (Mapping, error) {
	dec := json.NewDecoder(r)
	dec.DisallowUnknownFields()
	var m Mapping
	if err := dec.Decode(&m); err != nil {
		return Mapping{}, fmt.Errorf("mapping: %w", err)
	}
	var extra json.RawMessage
	if err := dec.Decode(&extra); err != io.EOF {
		if err == nil {
			return Mapping{}, fmt.Errorf("mapping: trailing data after object")
		}
		return Mapping{}, fmt.Errorf("mapping: trailing data after object: %w", err)
	}
	if strings.TrimSpace(m.Source) == "" {
		return Mapping{}, fmt.Errorf("mapping: field %q is blank", "source")
	}
	if !sourceKey.MatchString(m.Source) {
		return Mapping{}, fmt.Errorf("mapping: field %q must match %s", "source", sourceKey.String())
	}
	if strings.TrimSpace(m.Name) == "" {
		return Mapping{}, fmt.Errorf("mapping: field %q is blank", "name")
	}
	if strings.TrimSpace(m.State) == "" {
		return Mapping{}, fmt.Errorf("mapping: field %q is blank", "state")
	}
	return m, nil
}
