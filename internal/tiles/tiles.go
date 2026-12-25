// Package tiles validates XYZ tile coordinates and map filters.
package tiles

import (
	"errors"
	"regexp"
	"strconv"
	"strings"
)

// Zoom limits per layer. Tenement polygons below MinTenementZoom would put
// tens of thousands of shapes into one tile; the client shows deposits only.
// Deposit tiles at or below MaxDepositClusterZoom are 8×8 grid clusters.
const (
	MaxZoom               = 16
	MinTenementZoom       = 6
	MaxDepositClusterZoom = 6
	DepositClusterGrid    = 8
)

var ErrBadTile = errors.New("tile coordinates out of range")

// Coord is a validated XYZ tile address.
type Coord struct{ Z, X, Y int }

// Parse validates z/x/y strings; y may carry a ".pbf" or ".mvt" suffix.
func Parse(z, x, y string) (Coord, error) {
	y = strings.TrimSuffix(strings.TrimSuffix(y, ".pbf"), ".mvt")
	zi, err1 := strconv.Atoi(z)
	xi, err2 := strconv.Atoi(x)
	yi, err3 := strconv.Atoi(y)
	if err1 != nil || err2 != nil || err3 != nil {
		return Coord{}, ErrBadTile
	}
	if zi < 0 || zi > MaxZoom {
		return Coord{}, ErrBadTile
	}
	n := 1 << zi
	if xi < 0 || xi >= n || yi < 0 || yi >= n {
		return Coord{}, ErrBadTile
	}
	return Coord{zi, xi, yi}, nil
}

// SimplifyTolerance returns a tolerance in EPSG:3857 metres that is about a
// quarter of one tile pixel (4096 px per tile) at zoom z.
func SimplifyTolerance(z int) float64 {
	const worldMetres = 40075016.68557849
	return worldMetres / float64(int64(1)<<z) / 4096 / 4
}

var (
	states       = map[string]bool{"ACT": true, "NSW": true, "NT": true, "QLD": true, "SA": true, "TAS": true, "VIC": true, "WA": true, "OFFSHORE": true}
	commodityRE  = regexp.MustCompile(`^[A-Z][A-Z0-9 ]{0,29}$`)
	ErrBadFilter = errors.New("invalid filter")
)

// Filter narrows what a tile or search returns. Empty fields mean "any".
type Filter struct {
	Commodity string // e.g. "AU"
	State     string // e.g. "WA"
	Status    string // free text match on status, lower-cased
}

// ParseFilter validates query parameters against allowlists and patterns.
func ParseFilter(commodity, state, status string) (Filter, error) {
	f := Filter{
		Commodity: strings.ToUpper(strings.TrimSpace(commodity)),
		State:     strings.ToUpper(strings.TrimSpace(state)),
		Status:    strings.ToLower(strings.TrimSpace(status)),
	}
	if f.Commodity != "" && !commodityRE.MatchString(f.Commodity) {
		return Filter{}, ErrBadFilter
	}
	if f.State != "" && !states[f.State] {
		return Filter{}, ErrBadFilter
	}
	if len(f.Status) > 40 {
		return Filter{}, ErrBadFilter
	}
	return f, nil
}

// Key is a stable cache key for a tile request.
func Key(layer string, c Coord, f Filter) string {
	return layer + "/" + strconv.Itoa(c.Z) + "/" + strconv.Itoa(c.X) + "/" + strconv.Itoa(c.Y) +
		"?c=" + f.Commodity + "&s=" + f.State + "&st=" + f.Status
}
