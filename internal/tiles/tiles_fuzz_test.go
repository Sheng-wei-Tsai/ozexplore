package tiles

import (
	"strconv"
	"testing"
)

func FuzzParse(f *testing.F) {
	maxIndex := strconv.Itoa((1 << MaxZoom) - 1)
	f.Add("0", "0", "0")
	f.Add("5", "28", "18.pbf")
	f.Add(strconv.Itoa(MaxZoom), maxIndex, maxIndex+".mvt")
	f.Add("2", "4", "-1")

	f.Fuzz(func(t *testing.T, z, x, y string) {
		c, err := Parse(z, x, y)
		if err != nil {
			return
		}
		if c.Z < 0 || c.Z > MaxZoom {
			t.Fatalf("accepted zoom %d outside [0, %d]", c.Z, MaxZoom)
		}
		n := 1 << c.Z
		if c.X < 0 || c.X >= n || c.Y < 0 || c.Y >= n {
			t.Fatalf("accepted out-of-range tile %+v", c)
		}
	})
}

func FuzzParseFilter(f *testing.F) {
	f.Add("", "", "")
	f.Add(" au ", "wa", " Granted ")
	f.Add("CU", "QLD", "operating")
	f.Add("AU", "unknown", "")

	f.Fuzz(func(t *testing.T, commodity, state, status string) {
		first, err := ParseFilter(commodity, state, status)
		if err != nil {
			return
		}
		c := Coord{Z: 3, X: 1, Y: 2}
		want := Key("deposits", c, first)
		again, err := ParseFilter(commodity, state, status)
		if err != nil {
			t.Fatalf("repeating an accepted filter failed: %v", err)
		}
		if got := Key("deposits", c, again); got != want {
			t.Fatalf("repeating an accepted filter changed key from %q to %q", want, got)
		}
	})
}
