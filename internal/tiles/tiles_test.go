package tiles

import "testing"

func TestParse(t *testing.T) {
	ok := []struct {
		z, x, y string
		want    Coord
	}{
		{"0", "0", "0", Coord{0, 0, 0}},
		{"5", "28", "18.pbf", Coord{5, 28, 18}},
		{"16", "65535", "65535.mvt", Coord{16, 65535, 65535}},
	}
	for _, c := range ok {
		got, err := Parse(c.z, c.x, c.y)
		if err != nil || got != c.want {
			t.Errorf("Parse(%s,%s,%s) = %v, %v; want %v", c.z, c.x, c.y, got, err, c.want)
		}
	}
	bad := [][3]string{{"-1", "0", "0"}, {"17", "0", "0"}, {"2", "4", "0"}, {"2", "0", "-1"}, {"a", "0", "0"}, {"3", "1", "1.png"}}
	for _, b := range bad {
		if _, err := Parse(b[0], b[1], b[2]); err == nil {
			t.Errorf("Parse(%v) accepted invalid tile", b)
		}
	}
}

func TestParseFilter(t *testing.T) {
	f, err := ParseFilter(" au ", "wa", "Granted")
	if err != nil || f != (Filter{"AU", "WA", "granted"}) {
		t.Fatalf("got %+v, %v", f, err)
	}
	for _, c := range [][3]string{{"AU;DROP", "", ""}, {"", "XX", ""}, {"", "", string(make([]byte, 41))}} {
		if _, err := ParseFilter(c[0], c[1], c[2]); err == nil {
			t.Errorf("ParseFilter(%q) accepted invalid input", c)
		}
	}
}

func TestSimplifyToleranceHalvesPerZoom(t *testing.T) {
	if r := SimplifyTolerance(5) / SimplifyTolerance(6); r < 1.999 || r > 2.001 {
		t.Fatalf("ratio = %v, want 2", r)
	}
}

func TestKeyDistinguishesFilters(t *testing.T) {
	c := Coord{5, 1, 2}
	if Key("deposits", c, Filter{Commodity: "AU"}) == Key("deposits", c, Filter{Commodity: "CU"}) {
		t.Fatal("different filters share a cache key")
	}
}
