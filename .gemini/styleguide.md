# OzExplore review guide

Read `AGENTS.md` first; its rules apply to every PR.

Focus reviews on, in order:
1. Correctness: tile coordinates and bounds, SQL results, error handling, context cancellation, data races.
2. Security: SQL must use bound parameters; validate every query and path parameter; CORS stays an allowlist.
3. Performance on hot paths: tile SQL (`ST_TileEnvelope`, `ST_AsMVTGeom`, `ST_AsMVT`), the LRU tile cache and ETags, search indexes.
4. Tests: new or changed behaviour needs a test; SQL changes need an integration test.
5. Scope: a PR changes only what its ticket asks for.

Skip comments that `gofmt` or `go vet` already cover. Performance claims need numbers from `cmd/bench`.
