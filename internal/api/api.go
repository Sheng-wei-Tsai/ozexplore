// Package api is the HTTP layer: vector tiles, search and deposit details.
package api

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	lru "github.com/hashicorp/golang-lru/v2"

	"github.com/Sheng-wei-Tsai/ozexplore/internal/store"
	"github.com/Sheng-wei-Tsai/ozexplore/internal/tiles"
)

// Backend is what the handlers need from storage; tests substitute a fake.
type Backend interface {
	Tile(ctx context.Context, layer string, c tiles.Coord, f tiles.Filter) ([]byte, error)
	Search(ctx context.Context, q string, f tiles.Filter, limit int) ([]store.DepositHit, error)
	Deposit(ctx context.Context, id string) (store.DepositHit, error)
	Ping(ctx context.Context) error
}

type Server struct {
	db      Backend
	cache   *lru.Cache[string, cachedTile]
	origins map[string]bool
	log     *slog.Logger
}

type cachedTile struct {
	body     []byte
	gzip     []byte
	etag     string
	gzipETag string
}

// New builds the handler. allowedOrigins is the CORS allowlist for the web app.
func New(db Backend, cacheTiles int, allowedOrigins []string, log *slog.Logger) (*Server, error) {
	c, err := lru.New[string, cachedTile](cacheTiles)
	if err != nil {
		return nil, err
	}
	o := map[string]bool{}
	for _, x := range allowedOrigins {
		if x = strings.TrimSpace(x); x != "" {
			o[x] = true
		}
	}
	return &Server{db: db, cache: c, origins: o, log: log}, nil
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", s.health)
	mux.HandleFunc("GET /tiles/{layer}/{z}/{x}/{y}", s.tile)
	mux.HandleFunc("GET /search", s.search)
	mux.HandleFunc("GET /deposits/{id}", s.deposit)
	return s.cors(mux)
}

func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if o := r.Header.Get("Origin"); o != "" && s.origins[o] {
			w.Header().Set("Access-Control-Allow-Origin", o)
			w.Header().Set("Vary", "Origin")
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.db.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) tile(w http.ResponseWriter, r *http.Request) {
	layer := r.PathValue("layer")
	if layer != "deposits" && layer != "tenements" {
		writeErr(w, http.StatusNotFound, "unknown layer")
		return
	}
	c, err := tiles.Parse(r.PathValue("z"), r.PathValue("x"), r.PathValue("y"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	q := r.URL.Query()
	f, err := tiles.ParseFilter(q.Get("commodity"), q.Get("state"), q.Get("status"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	key := tiles.Key(layer, c, f)
	t, ok := s.cache.Get(key)
	if !ok {
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		body, err := s.db.Tile(ctx, layer, c, f)
		if err != nil {
			s.log.Error("tile query failed", "key", key, "err", err)
			writeErr(w, http.StatusInternalServerError, "tile query failed")
			return
		}
		sum := sha256.Sum256(body)
		t = cachedTile{body: body, etag: `"` + hex.EncodeToString(sum[:8]) + `"`}
		if len(body) > 0 {
			gz, err := gzipBytes(body)
			if err != nil {
				s.log.Error("tile gzip failed", "key", key, "err", err)
				writeErr(w, http.StatusInternalServerError, "tile encode failed")
				return
			}
			gzSum := sha256.Sum256(gz)
			t.gzip = gz
			t.gzipETag = `"` + hex.EncodeToString(gzSum[:8]) + `"`
		}
		s.cache.Add(key, t)
	}

	w.Header().Add("Vary", "Accept-Encoding")
	w.Header().Set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400")

	useGzip := len(t.body) > 0 && acceptsGzip(r.Header.Get("Accept-Encoding"))

	etag := t.etag
	payload := t.body
	if useGzip {
		etag = t.gzipETag
		payload = t.gzip
		w.Header().Set("Content-Encoding", "gzip")
	}
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if len(t.body) == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.Header().Set("Content-Type", "application/vnd.mapbox-vector-tile")
	w.Header().Set("Content-Length", strconv.Itoa(len(payload)))
	_, _ = w.Write(payload)
}

func gzipBytes(body []byte) ([]byte, error) {
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if _, err := zw.Write(body); err != nil {
		_ = zw.Close()
		return nil, err
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// acceptsGzip reports whether the client wants a gzip representation.
// gzip;q=0 refuses compression even when * is accepted.
func acceptsGzip(header string) bool {
	if strings.TrimSpace(header) == "" {
		return false
	}
	gzipQ, starQ := -1.0, -1.0
	for _, part := range strings.Split(header, ",") {
		name, q := parseEncoding(part)
		switch name {
		case "gzip":
			gzipQ = q
		case "*":
			starQ = q
		}
	}
	if gzipQ >= 0 {
		return gzipQ > 0
	}
	return starQ > 0
}

func parseEncoding(part string) (string, float64) {
	part = strings.TrimSpace(part)
	if part == "" {
		return "", 0
	}
	name, rest, _ := strings.Cut(part, ";")
	name = strings.ToLower(strings.TrimSpace(name))
	q := 1.0
	for _, param := range strings.Split(rest, ";") {
		param = strings.TrimSpace(param)
		if param == "" {
			continue
		}
		k, v, ok := strings.Cut(param, "=")
		if !ok || !strings.EqualFold(strings.TrimSpace(k), "q") {
			continue
		}
		parsed, err := strconv.ParseFloat(strings.TrimSpace(v), 64)
		if err != nil {
			return name, 0
		}
		q = parsed
	}
	return name, q
}

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	text := strings.TrimSpace(q.Get("q"))
	if len([]rune(text)) < 2 || len(text) > 80 {
		writeErr(w, http.StatusBadRequest, "q must be 2 to 80 characters")
		return
	}
	f, err := tiles.ParseFilter(q.Get("commodity"), q.Get("state"), "")
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	limit := 20
	if l, err := strconv.Atoi(q.Get("limit")); err == nil && l > 0 && l <= 50 {
		limit = l
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	hits, err := s.db.Search(ctx, text, f, limit)
	if err != nil {
		s.log.Error("search failed", "err", err)
		writeErr(w, http.StatusInternalServerError, "search failed")
		return
	}
	if hits == nil {
		hits = []store.DepositHit{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": hits})
}

func (s *Server) deposit(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if len(id) == 0 || len(id) > 120 {
		writeErr(w, http.StatusBadRequest, "invalid id")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	d, err := s.db.Deposit(ctx, id)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "deposit not found")
		return
	}
	if err != nil {
		s.log.Error("deposit lookup failed", "err", err)
		writeErr(w, http.StatusInternalServerError, "lookup failed")
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
