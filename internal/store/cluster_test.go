package store

import (
	"context"
	"encoding/binary"
	"fmt"
	"math"
	"testing"

	"github.com/Sheng-wei-Tsai/ozexplore/internal/tiles"
)

// TestDepositClusterCountsMatchRows checks that deposit tiles at zooms 0-6
// account for every matching row exactly once. Counts are summed from each
// feature's count property (missing count is treated as 1 so the current
// point tiles can be measured). The fixture includes tile-edge points,
// cell-edge points and more than 20,000 sites in one tile.
func TestDepositClusterCountsMatchRows(t *testing.T) {
	s := openTest(t)
	seedClusterFixture(t, s)
	ctx := context.Background()

	var total, gold, wa, operating int
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM deposits`).Scan(&total); err != nil {
		t.Fatal(err)
	}
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM deposits WHERE 'AU' = ANY (commodities)`).Scan(&gold); err != nil {
		t.Fatal(err)
	}
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM deposits WHERE state = 'WA'`).Scan(&wa); err != nil {
		t.Fatal(err)
	}
	if err := s.pool.QueryRow(ctx, `SELECT count(*) FROM deposits WHERE lower(status) LIKE '%operating%'`).Scan(&operating); err != nil {
		t.Fatal(err)
	}
	if total <= 20000 {
		t.Fatalf("fixture must exceed the old 20,000 tile cap, got %d rows", total)
	}

	filters := []struct {
		name string
		f    tiles.Filter
		want int
	}{
		{"unfiltered", tiles.Filter{}, total},
		{"commodity AU", tiles.Filter{Commodity: "AU"}, gold},
		{"state WA", tiles.Filter{State: "WA"}, wa},
		{"status operating", tiles.Filter{Status: "operating"}, operating},
		{"AU+WA+operating", tiles.Filter{Commodity: "AU", State: "WA", Status: "operating"}, 0},
	}
	if err := s.pool.QueryRow(ctx, `
SELECT count(*) FROM deposits
WHERE 'AU' = ANY (commodities) AND state = 'WA' AND lower(status) LIKE '%operating%'`).Scan(&filters[4].want); err != nil {
		t.Fatal(err)
	}

	for z := 0; z <= 6; z++ {
		n := 1 << z
		for _, tc := range filters {
			sum := 0
			for x := 0; x < n; x++ {
				for y := 0; y < n; y++ {
					body, err := s.Tile(ctx, "deposits", tiles.Coord{Z: z, X: x, Y: y}, tc.f)
					if err != nil {
						t.Fatalf("z=%d %s tile %d/%d/%d: %v", z, tc.name, z, x, y, err)
					}
					feats, err := decodeDepositFeatures(body)
					if err != nil {
						t.Fatalf("z=%d %s decode %d/%d/%d: %v", z, tc.name, z, x, y, err)
					}
					for _, f := range feats {
						sum += featureCount(f)
					}
				}
			}
			if sum != tc.want {
				t.Errorf("z=%d %s: cluster counts sum to %d, want %d rows", z, tc.name, sum, tc.want)
			}
		}
	}
}

func TestDepositClusterSingletonKeepsSiteProperties(t *testing.T) {
	s := openTest(t)
	seed(t, s)
	ctx := context.Background()
	c := tileFor(t, s, 5, 139.49, -20.73)
	body, err := s.Tile(ctx, "deposits", c, tiles.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	feats, err := decodeDepositFeatures(body)
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, f := range feats {
		if f["id"] == "test:2" {
			found = true
			if f["name"] != "Mount Isa Example" {
				t.Fatalf("singleton name = %v", f["name"])
			}
			if featureCount(f) != 1 {
				t.Fatalf("singleton count = %v", f["count"])
			}
			if f["state"] != "QLD" {
				t.Fatalf("singleton state = %v", f["state"])
			}
		}
		if featureCount(f) > 1 {
			if _, ok := f["id"]; ok {
				t.Fatalf("multi-site cluster should not keep a site id: %+v", f)
			}
		}
	}
	if !found {
		t.Fatalf("Mount Isa singleton missing from cluster tile: %+v", feats)
	}

	high, err := s.Tile(ctx, "deposits", tileFor(t, s, 7, 139.49, -20.73), tiles.Filter{})
	if err != nil {
		t.Fatal(err)
	}
	highFeats, err := decodeDepositFeatures(high)
	if err != nil {
		t.Fatal(err)
	}
	if len(highFeats) == 0 || highFeats[0]["id"] != "test:2" {
		t.Fatalf("z=7 should still emit the raw site, got %+v", highFeats)
	}
}

func seedClusterFixture(t *testing.T, s *Store) {
	t.Helper()
	ctx := context.Background()
	seed(t, s)

	// More than 20,000 sites packed into one z=6 tile so a raw LIMIT drops rows.
	_, err := s.pool.Exec(ctx, `
INSERT INTO deposits (id, source, name, commodities, state, status, geom, geom_3857)
SELECT
  'bulk:' || g,
  'test',
  'Bulk ' || g,
  CASE WHEN g % 2 = 0 THEN ARRAY['AU'] ELSE ARRAY['CU'] END,
  CASE WHEN g % 3 = 0 THEN 'WA' ELSE 'QLD' END,
  CASE WHEN g % 5 = 0 THEN 'Operating mine' ELSE 'Historic' END,
  ST_SetSRID(ST_MakePoint(121.47 + (g % 40) * 0.0001, -30.75 + (g % 37) * 0.0001), 4326),
  ST_Transform(ST_SetSRID(ST_MakePoint(121.47 + (g % 40) * 0.0001, -30.75 + (g % 37) * 0.0001), 4326), 3857)
FROM generate_series(1, 20050) AS g`)
	if err != nil {
		t.Fatal(err)
	}

	insertEdgePoint := func(id, name, state, status string, commodities []string, x, y float64) {
		t.Helper()
		_, err := s.pool.Exec(ctx, `
INSERT INTO deposits (id, source, name, commodities, state, status, geom, geom_3857)
VALUES ($1, 'test', $2, $3, $4, $5,
        ST_Transform(ST_SetSRID(ST_MakePoint($6, $7), 3857), 4326),
        ST_SetSRID(ST_MakePoint($6, $7), 3857))`,
			id, name, commodities, state, status, x, y)
		if err != nil {
			t.Fatal(err)
		}
	}

	// Shared edges of neighbouring tiles at several cluster zooms.
	for _, z := range []int{1, 2, 4, 6} {
		var xmin, ymin, xmax, ymax float64
		err := s.pool.QueryRow(ctx, `
SELECT ST_XMin(e), ST_YMin(e), ST_XMax(e), ST_YMax(e)
FROM (SELECT ST_TileEnvelope($1, 1, 1) AS e) t`, z).Scan(&xmin, &ymin, &xmax, &ymax)
		if err != nil {
			t.Fatal(err)
		}
		insertEdgePoint(fmt.Sprintf("edge:z%d-west", z), "West tile edge", "WA", "Operating mine", []string{"AU"}, xmin, (ymin+ymax)/2)
		insertEdgePoint(fmt.Sprintf("edge:z%d-east", z), "East tile edge", "NSW", "Historic", []string{"CU"}, xmax, (ymin+ymax)/2)
		insertEdgePoint(fmt.Sprintf("edge:z%d-north", z), "North tile edge", "QLD", "Operating mine", []string{"AU"}, (xmin+xmax)/2, ymax)
		insertEdgePoint(fmt.Sprintf("edge:z%d-south", z), "South tile edge", "VIC", "Historic", []string{"CU"}, (xmin+xmax)/2, ymin)

		// Interior cell edges of an 8x8 grid on the same tile.
		cw := (xmax - xmin) / 8
		ch := (ymax - ymin) / 8
		insertEdgePoint(fmt.Sprintf("cell:z%d-v", z), "Vertical cell edge", "WA", "Operating mine", []string{"AU"}, xmin+3*cw, ymin+2.5*ch)
		insertEdgePoint(fmt.Sprintf("cell:z%d-h", z), "Horizontal cell edge", "QLD", "Historic", []string{"CU"}, xmin+2.5*cw, ymax-3*ch)
	}
}

func featureCount(props map[string]any) int {
	switch v := props["count"].(type) {
	case int:
		return v
	case int64:
		return int(v)
	case uint64:
		return int(v)
	case float64:
		return int(v)
	case nil:
		return 1
	default:
		return 1
	}
}

func decodeDepositFeatures(buf []byte) ([]map[string]any, error) {
	if len(buf) == 0 {
		return nil, nil
	}
	var out []map[string]any
	for len(buf) > 0 {
		key, n := binary.Uvarint(buf)
		if n <= 0 {
			return nil, fmt.Errorf("truncated tile tag")
		}
		buf = buf[n:]
		field, wire := int(key>>3), int(key&7)
		if field == 3 && wire == 2 {
			layer, rest, err := takeBytes(buf)
			if err != nil {
				return nil, err
			}
			buf = rest
			name, feats, err := decodeLayer(layer)
			if err != nil {
				return nil, err
			}
			if name == "deposits" {
				out = append(out, feats...)
			}
			continue
		}
		rest, err := skipWire(buf, wire)
		if err != nil {
			return nil, err
		}
		buf = rest
	}
	return out, nil
}

func decodeLayer(buf []byte) (string, []map[string]any, error) {
	var name string
	var keys []string
	var values []any
	var raw [][]byte
	for len(buf) > 0 {
		key, n := binary.Uvarint(buf)
		if n <= 0 {
			return "", nil, fmt.Errorf("truncated layer tag")
		}
		buf = buf[n:]
		field, wire := int(key>>3), int(key&7)
		switch {
		case field == 1 && wire == 2:
			b, rest, err := takeBytes(buf)
			if err != nil {
				return "", nil, err
			}
			name = string(b)
			buf = rest
		case field == 2 && wire == 2:
			b, rest, err := takeBytes(buf)
			if err != nil {
				return "", nil, err
			}
			raw = append(raw, b)
			buf = rest
		case field == 3 && wire == 2:
			b, rest, err := takeBytes(buf)
			if err != nil {
				return "", nil, err
			}
			keys = append(keys, string(b))
			buf = rest
		case field == 4 && wire == 2:
			b, rest, err := takeBytes(buf)
			if err != nil {
				return "", nil, err
			}
			v, err := decodeValue(b)
			if err != nil {
				return "", nil, err
			}
			values = append(values, v)
			buf = rest
		default:
			rest, err := skipWire(buf, wire)
			if err != nil {
				return "", nil, err
			}
			buf = rest
		}
	}
	feats := make([]map[string]any, 0, len(raw))
	for _, fb := range raw {
		props, err := decodeFeature(fb, keys, values)
		if err != nil {
			return "", nil, err
		}
		feats = append(feats, props)
	}
	return name, feats, nil
}

func decodeFeature(buf []byte, keys []string, values []any) (map[string]any, error) {
	props := map[string]any{}
	for len(buf) > 0 {
		key, n := binary.Uvarint(buf)
		if n <= 0 {
			return nil, fmt.Errorf("truncated feature tag")
		}
		buf = buf[n:]
		field, wire := int(key>>3), int(key&7)
		if field == 2 && wire == 2 {
			packed, rest, err := takeBytes(buf)
			if err != nil {
				return nil, err
			}
			buf = rest
			for len(packed) > 0 {
				ki, n1 := binary.Uvarint(packed)
				if n1 <= 0 {
					return nil, fmt.Errorf("truncated tag key")
				}
				packed = packed[n1:]
				vi, n2 := binary.Uvarint(packed)
				if n2 <= 0 {
					return nil, fmt.Errorf("truncated tag value")
				}
				packed = packed[n2:]
				if int(ki) >= len(keys) || int(vi) >= len(values) {
					return nil, fmt.Errorf("tag index out of range")
				}
				props[keys[ki]] = values[vi]
			}
			continue
		}
		rest, err := skipWire(buf, wire)
		if err != nil {
			return nil, err
		}
		buf = rest
	}
	return props, nil
}

func decodeValue(buf []byte) (any, error) {
	var val any
	for len(buf) > 0 {
		key, n := binary.Uvarint(buf)
		if n <= 0 {
			return nil, fmt.Errorf("truncated value tag")
		}
		buf = buf[n:]
		field, wire := int(key>>3), int(key&7)
		switch {
		case field == 1 && wire == 2:
			b, rest, err := takeBytes(buf)
			if err != nil {
				return nil, err
			}
			val = string(b)
			buf = rest
		case field == 2 && wire == 5:
			if len(buf) < 4 {
				return nil, fmt.Errorf("truncated float")
			}
			val = math.Float32frombits(binary.LittleEndian.Uint32(buf[:4]))
			buf = buf[4:]
		case field == 3 && wire == 1:
			if len(buf) < 8 {
				return nil, fmt.Errorf("truncated double")
			}
			val = math.Float64frombits(binary.LittleEndian.Uint64(buf[:8]))
			buf = buf[8:]
		case (field == 4 || field == 5) && wire == 0:
			v, n := binary.Uvarint(buf)
			if n <= 0 {
				return nil, fmt.Errorf("truncated int")
			}
			val = v
			buf = buf[n:]
		case field == 6 && wire == 0:
			v, n := binary.Uvarint(buf)
			if n <= 0 {
				return nil, fmt.Errorf("truncated sint")
			}
			val = int64((v >> 1) ^ uint64(-(int64(v & 1))))
			buf = buf[n:]
		case field == 7 && wire == 0:
			v, n := binary.Uvarint(buf)
			if n <= 0 {
				return nil, fmt.Errorf("truncated bool")
			}
			val = v != 0
			buf = buf[n:]
		default:
			rest, err := skipWire(buf, wire)
			if err != nil {
				return nil, err
			}
			buf = rest
		}
	}
	return val, nil
}

func takeBytes(buf []byte) ([]byte, []byte, error) {
	n, k := binary.Uvarint(buf)
	if k <= 0 {
		return nil, nil, fmt.Errorf("truncated length")
	}
	buf = buf[k:]
	if uint64(len(buf)) < n {
		return nil, nil, fmt.Errorf("truncated bytes")
	}
	return buf[:n], buf[n:], nil
}

func skipWire(buf []byte, wire int) ([]byte, error) {
	switch wire {
	case 0:
		_, n := binary.Uvarint(buf)
		if n <= 0 {
			return nil, fmt.Errorf("truncated varint")
		}
		return buf[n:], nil
	case 1:
		if len(buf) < 8 {
			return nil, fmt.Errorf("truncated 64-bit")
		}
		return buf[8:], nil
	case 2:
		_, rest, err := takeBytes(buf)
		return rest, err
	case 5:
		if len(buf) < 4 {
			return nil, fmt.Errorf("truncated 32-bit")
		}
		return buf[4:], nil
	default:
		return nil, fmt.Errorf("unsupported wire type %d", wire)
	}
}
