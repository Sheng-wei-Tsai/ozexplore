# 2. Go for the API

**Status:** accepted (December 2026)

## Context

The heavy work (spatial selection, simplification, MVT encoding) happens in
PostGIS, so the API language mostly affects concurrency, memory, latency under load
and deployment. Python (FastAPI), Go and Rust (Axum, or the Martin tile server) were
considered.

## Decision

Go, using the standard library router (`net/http` method + path patterns), `pgx`
with a connection pool, and an in-process LRU tile cache.

## Consequences

- One static binary, small container, cheap to run; goroutines handle many
  concurrent tile requests without a worker model.
- Fewer Brisbane job ads name Go than Python, but it complements a Python project
  elsewhere in the portfolio.
- If tile throughput ever needs more, Martin (Rust) can serve the same tables
  without changing the schema.
