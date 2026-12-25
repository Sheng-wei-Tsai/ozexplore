package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/Sheng-wei-Tsai/ozexplore/internal/store"
	"github.com/Sheng-wei-Tsai/ozexplore/internal/tiles"
)

type fakeDB struct {
	tileCalls int
	lastF     tiles.Filter
	tile      []byte
	fail      bool
}

func (f *fakeDB) Tile(_ context.Context, _ string, _ tiles.Coord, flt tiles.Filter) ([]byte, error) {
	f.tileCalls++
	f.lastF = flt
	if f.fail {
		return nil, errors.New("boom")
	}
	return f.tile, nil
}
func (f *fakeDB) Search(_ context.Context, q string, _ tiles.Filter, limit int) ([]store.DepositHit, error) {
	if q == "nothing" {
		return nil, nil
	}
	return []store.DepositHit{{ID: "ga:1", Name: "Mount Example"}}, nil
}
func (f *fakeDB) Deposit(_ context.Context, id string) (store.DepositHit, error) {
	if id != "ga:1" {
		return store.DepositHit{}, store.ErrNotFound
	}
	return store.DepositHit{ID: "ga:1"}, nil
}
func (f *fakeDB) Ping(context.Context) error { return nil }

func newServer(t *testing.T, db *fakeDB) http.Handler {
	t.Helper()
	s, err := New(db, 100, []string{"https://app.example"}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	if err != nil {
		t.Fatal(err)
	}
	return s.Handler()
}

func get(h http.Handler, path string, hdr map[string]string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestTileServesCachesAndRevalidates(t *testing.T) {
	db := &fakeDB{tile: []byte{1, 2, 3}}
	h := newServer(t, db)

	r1 := get(h, "/tiles/deposits/5/28/18.pbf?commodity=au&state=wa", nil)
	if r1.Code != 200 || r1.Header().Get("Content-Type") != "application/vnd.mapbox-vector-tile" {
		t.Fatalf("got %d %q", r1.Code, r1.Header().Get("Content-Type"))
	}
	if db.lastF.Commodity != "AU" || db.lastF.State != "WA" {
		t.Fatalf("filter not normalised: %+v", db.lastF)
	}
	etag := r1.Header().Get("ETag")
	if etag == "" {
		t.Fatal("missing ETag")
	}

	r2 := get(h, "/tiles/deposits/5/28/18.pbf?commodity=AU&state=WA", nil)
	if r2.Code != 200 || db.tileCalls != 1 {
		t.Fatalf("second request should hit the cache: code %d, db calls %d", r2.Code, db.tileCalls)
	}
	if r3 := get(h, "/tiles/deposits/5/28/18.pbf?commodity=AU&state=WA", map[string]string{"If-None-Match": etag}); r3.Code != http.StatusNotModified {
		t.Fatalf("revalidation: got %d", r3.Code)
	}
}

func TestTileValidation(t *testing.T) {
	h := newServer(t, &fakeDB{})
	for path, want := range map[string]int{
		"/tiles/roads/1/0/0":                    404,
		"/tiles/deposits/20/0/0":                400,
		"/tiles/deposits/2/9/0":                 400,
		"/tiles/deposits/2/0/0?state=XX":        400,
		"/tiles/deposits/2/0/0?commodity=a%24b": 400,
	} {
		if got := get(h, path, nil).Code; got != want {
			t.Errorf("%s: got %d, want %d", path, got, want)
		}
	}
}

func TestEmptyTileIs204(t *testing.T) {
	if got := get(newServer(t, &fakeDB{tile: []byte{}}), "/tiles/tenements/8/0/0", nil).Code; got != 204 {
		t.Fatalf("got %d", got)
	}
}

func TestTileErrorIs500AndNotCached(t *testing.T) {
	db := &fakeDB{fail: true}
	h := newServer(t, db)
	get(h, "/tiles/deposits/1/0/0", nil)
	get(h, "/tiles/deposits/1/0/0", nil)
	if db.tileCalls != 2 {
		t.Fatalf("errors must not be cached, db calls = %d", db.tileCalls)
	}
}

func TestSearchAndDeposit(t *testing.T) {
	h := newServer(t, &fakeDB{})
	if r := get(h, "/search?q=m", nil); r.Code != 400 {
		t.Errorf("short query: %d", r.Code)
	}
	if r := get(h, "/search?q=mount", nil); r.Code != 200 {
		t.Errorf("search: %d", r.Code)
	}
	if r := get(h, "/search?q=nothing", nil); r.Body.String() != "{\"results\":[]}\n" {
		t.Errorf("empty search should return [], got %s", r.Body.String())
	}
	if r := get(h, "/deposits/ga:1", nil); r.Code != 200 {
		t.Errorf("deposit: %d", r.Code)
	}
	if r := get(h, "/deposits/ga:2", nil); r.Code != 404 {
		t.Errorf("missing deposit: %d", r.Code)
	}
}

func TestTileGzipAcceptedRefusedAndQZero(t *testing.T) {
	body := bytes.Repeat([]byte("mvt-tile-bytes-"), 40)
	h := newServer(t, &fakeDB{tile: body})

	plain := get(h, "/tiles/deposits/5/28/18.pbf", nil)
	if plain.Code != 200 || plain.Header().Get("Content-Encoding") != "" {
		t.Fatalf("no Accept-Encoding should stay identity: %d %q", plain.Code, plain.Header().Get("Content-Encoding"))
	}
	if got := plain.Header().Get("Content-Length"); got != strconv.Itoa(len(body)) {
		t.Fatalf("identity Content-Length = %q", got)
	}

	gz := get(h, "/tiles/deposits/5/28/18.pbf", map[string]string{"Accept-Encoding": "gzip"})
	if gz.Code != 200 || gz.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("gzip accepted: %d %q", gz.Code, gz.Header().Get("Content-Encoding"))
	}
	if !strings.Contains(gz.Header().Get("Vary"), "Accept-Encoding") {
		t.Fatalf("Vary missing Accept-Encoding: %q", gz.Header().Get("Vary"))
	}
	decoded := gunzip(t, gz.Body.Bytes())
	if !bytes.Equal(decoded, body) {
		t.Fatal("gzip body did not round-trip")
	}
	if gz.Header().Get("Content-Length") != strconv.Itoa(gz.Body.Len()) {
		t.Fatalf("gzip Content-Length = %q, body %d", gz.Header().Get("Content-Length"), gz.Body.Len())
	}
	if gz.Header().Get("ETag") == "" || gz.Header().Get("ETag") == plain.Header().Get("ETag") {
		t.Fatalf("gzip ETag should identify the compressed representation: plain %q gzip %q", plain.Header().Get("ETag"), gz.Header().Get("ETag"))
	}

	refused := get(h, "/tiles/deposits/5/28/18.pbf", map[string]string{"Accept-Encoding": "identity"})
	if refused.Header().Get("Content-Encoding") != "" || !bytes.Equal(refused.Body.Bytes(), body) {
		t.Fatal("gzip refused should return identity bytes")
	}
	q0 := get(h, "/tiles/deposits/5/28/18.pbf", map[string]string{"Accept-Encoding": "gzip;q=0"})
	if q0.Header().Get("Content-Encoding") != "" || !bytes.Equal(q0.Body.Bytes(), body) {
		t.Fatal("gzip;q=0 must not compress")
	}

	etag := gz.Header().Get("ETag")
	reval := get(h, "/tiles/deposits/5/28/18.pbf", map[string]string{"Accept-Encoding": "gzip", "If-None-Match": etag})
	if reval.Code != http.StatusNotModified {
		t.Fatalf("gzip 304: got %d", reval.Code)
	}
	plain304 := get(h, "/tiles/deposits/5/28/18.pbf", map[string]string{"If-None-Match": plain.Header().Get("ETag")})
	if plain304.Code != http.StatusNotModified {
		t.Fatalf("identity 304: got %d", plain304.Code)
	}
}

func TestTileGzipDoesNotOverwriteCORSVary(t *testing.T) {
	h := newServer(t, &fakeDB{tile: []byte{1, 2, 3, 4}})
	r := get(h, "/tiles/deposits/1/0/0.pbf", map[string]string{
		"Origin":          "https://app.example",
		"Accept-Encoding": "gzip",
	})
	vary := r.Header().Values("Vary")
	joined := strings.Join(vary, ",")
	if !strings.Contains(joined, "Origin") || !strings.Contains(joined, "Accept-Encoding") {
		t.Fatalf("Vary = %q, want Origin and Accept-Encoding", vary)
	}
	if r.Header().Get("Access-Control-Allow-Origin") != "https://app.example" {
		t.Fatal("CORS origin missing")
	}
}

func TestEmptyTileGzipStill204(t *testing.T) {
	r := get(newServer(t, &fakeDB{tile: []byte{}}), "/tiles/tenements/8/0/0", map[string]string{"Accept-Encoding": "gzip"})
	if r.Code != 204 {
		t.Fatalf("got %d", r.Code)
	}
	if r.Body.Len() != 0 {
		t.Fatal("204 must not write a body")
	}
}

func gunzip(t *testing.T, b []byte) []byte {
	t.Helper()
	r, err := gzip.NewReader(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	out, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestCORSAllowlist(t *testing.T) {
	h := newServer(t, &fakeDB{})
	if got := get(h, "/health", map[string]string{"Origin": "https://app.example"}).Header().Get("Access-Control-Allow-Origin"); got != "https://app.example" {
		t.Errorf("allowed origin: %q", got)
	}
	if got := get(h, "/health", map[string]string{"Origin": "https://evil.example"}).Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Errorf("unknown origin was allowed")
	}
}
