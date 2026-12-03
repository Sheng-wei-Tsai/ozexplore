# AGENTS.md — OzExplore

Rules for every AI agent and developer working in this repo. Read `README.md` and `docs/adr/` before changing anything.

## What this is

A fast, offline-capable map of Australia's mineral deposits and mining tenements, built only on public government data. Go API serving PostGIS vector tiles, plus a Next.js + MapLibre frontend in `web/` (in progress).

## Commands

```bash
gofmt -l .                     # must print nothing
go vet ./...
go test -race ./...            # unit tests
TEST_DATABASE_URL=postgres://... go test -race ./...   # + PostGIS integration tests
```

Local PostGIS: `docker compose up -d db`, or on Debian/Ubuntu `apt-get install -y postgresql-16-postgis-3`.

## Rules

- **Independent build.** No code, data, names, screenshots or details from any previous employer or client project, ever. See `docs/clean-room.md`.
- **Public data only.** Record every source, licence, attribution and the date checked in `docs/data-sources.md`. Never guess a source's field names; fetch its schema or a sample first. Don't commit raw downloads.
- **Measured numbers only.** Performance claims come from `cmd/bench` runs recorded in `docs/benchmarks.md` with date and machine.
- **Schema** lives in `internal/store/schema.sql` (embedded, idempotent). Keep it re-runnable.
- **Tests first where practical**; integration tests for any SQL change.
- Commits: small and descriptive, author "Henry Tsai <henry88002605@gmail.com>".

## Workflow (software factory)

Follows the workspace standard: spec → tickets → Gate 1 (Henry labels `ready-for-agent`) → one ticket, one branch, one draft PR → CI + an independent reviewer → acceptance packet → Gate 2 (Henry tries it and approves). Only Henry merges and deploys.

- Planning skills: `mattpocock-skills` (`/grill-with-docs`, `/to-spec`, `/to-tickets`, `/implement`, `/code-review`).
- Execution trial: `pstack` is enabled in this repo only (see `.claude/settings.json`). For bugs: reproduce, fix, then show the failing and passing evidence. For unattended runs, keep a decision trail (`show-me-your-work`).
- Every PR that changes what a user sees fills in the acceptance packet in `.github/pull_request_template.md`.
- Unattended runs never merge, push to `main`, deploy, create accounts or spend money.
