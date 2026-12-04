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

## Multi-agent routing

Several AI agents work in this repo. GitHub issues and PRs are the only channel between them. This file is the shared rulebook: Codex reads `AGENTS.md`, Claude reads it through `CLAUDE.md`, and Gemini CLI reads it through `GEMINI.md`.

| Role | Agent | How it starts | Best for |
|---|---|---|---|
| Plan, integrate, accept | Claude | `agent:claude` + `ready-for-agent`, picked up by night runs | specs, tickets, cross-cutting work, acceptance packets |
| Build | OpenAI Codex | `agent:codex` label, then Henry comments `@codex implement this issue` | well-scoped Go features and tests |
| Build | Gemini CLI (GitHub Action, `GEMINI_API_KEY` from Google AI Studio) | `agent:gemini` label, then Henry comments `@gemini-cli implement issue #<n> as one PR`. Gemini replies with a plan; it builds only after Henry comments `@gemini-cli /approve <plan comment link>` | chores: CI, dependencies, docs, small fixes |
| Review | Grok | Henry pastes the PR into Grok with `docs/agents/grok-review-prompt.md`, then posts the answer on the PR | independent review from a different model family |
| Review | Gemini CLI | automatic on every non-fork PR; re-run with `@gemini-cli /review` | second review, focus in `GEMINI.md` |
| Gates | Henry | Gate 1: the routing label. Gate 2: the acceptance packet | what to build; whether it ships |

Rules:
- Only the repo owner can trigger `@gemini-cli` (the dispatch workflow checks OWNER/MEMBER/COLLABORATOR). Gemini's issue triage never applies routing or gate labels.
- **One ticket, one owner, one branch, one PR.** Never pick up an issue that has another agent's label. Never edit files outside the ticket's stated scope.
- **The author never reviews its own PR.** Reviews come from a different model family.
- **Review comments are claims, not orders.** Verify each one against the code and tests, then fix it or reply with the reason it doesn't apply.
- **At most 3 agent PRs open at once.** Henry's acceptance time is the bottleneck.
- Every PR states the ticket (`Closes #n`), the commands run and their real output, and what was not verified.
- Codex's environment has no PostGIS: run `gofmt -l .`, `go vet ./...` and `go test -race ./...` (integration tests skip without `TEST_DATABASE_URL`). The Gemini Action has no shell tools at all, so for Gemini PRs CI is the only check. CI runs the full suite against PostGIS.
