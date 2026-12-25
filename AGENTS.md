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
- Don't run `Migrate` in a temporary schema of the shared test database → give the test its own database → because extensions belong to the whole database, and `go test ./...` runs packages at the same time.
- For every completed feature, update the development log at the bottom of README.md with what shipped on the branch, verification evidence and the next planned work. Distinguish branch completion from a merge or release.
- Commits: small and descriptive, author "Henry Tsai <henry88002605@gmail.com>".

## Workflow (software factory)

Claude is the integrator, delegated by Henry on 2026-12-04. Claude finds improvements, writes the tickets, routes them to an agent, reviews the result and merges it. Henry gets a report afterwards and spot-checks the product. The flow: ticket → one agent, one branch, one PR → CI + a reviewer from a different model family → Claude verifies every finding → Claude merges once CI is green and nothing verified is open → summary to Henry.

Still Henry's call, never merged or run without him: database migrations on a live database, payments, auth, anything that sends email or messages, new paid services, deleting data, and production deploys of user-facing apps (gradland). OzExplore has no production deployment yet.

- Planning skills: `mattpocock-skills` (`/grill-with-docs`, `/to-spec`, `/to-tickets`, `/implement`, `/code-review`).
- Execution trial: `pstack` is enabled in this repo only (see `.claude/settings.json`). For bugs: reproduce, fix, then show the failing and passing evidence. For unattended runs, keep a decision trail (`show-me-your-work`).
- Every PR that changes what a user sees fills in the acceptance packet in `.github/pull_request_template.md`.
- Unattended runs never merge, push to `main`, deploy, create accounts or spend money.

## Multi-agent routing

Several AI agents work in this repo. GitHub issues and PRs are the only channel between them. This file is the shared rulebook: Codex reads `AGENTS.md`, Claude reads it through `CLAUDE.md`, and Gemini CLI reads it through `GEMINI.md`.

| Role | Agent | How it starts | Best for |
|---|---|---|---|
| Plan, integrate, accept | Claude | `agent:claude` + `ready-for-agent`, picked up by night runs | specs, tickets, cross-cutting work, acceptance packets |
| Build | OpenAI Codex | `agent:codex` label, then an `@codex implement this issue` comment (Claude or Henry) | well-scoped Go features and tests |
| Build | Gemini CLI (GitHub Action, `GEMINI_API_KEY` from Google AI Studio) | `agent:gemini` label, then `@gemini-cli implement issue #<n> as one PR`. Gemini replies with a plan, and builds only after `@gemini-cli /approve <plan comment link>`. Claude reviews the plan before approving it | chores: CI, dependencies, docs, small fixes |
| Review | Grok | Henry pastes the PR into Grok with `docs/agents/grok-review-prompt.md`, then posts the answer on the PR | independent review from a different model family |
| Review | Gemini CLI | automatic on every non-fork PR; re-run with `@gemini-cli /review` | second review, focus in `GEMINI.md` |
| Direction | Henry | reads Claude's reports; can veto or revert anything | product direction and the reserved areas above |

Rules:
- Only the repo owner can trigger `@gemini-cli` (the dispatch workflow checks OWNER/MEMBER/COLLABORATOR). Gemini's issue triage never applies routing or gate labels.
- **One ticket, one owner, one branch, one PR.** Never pick up an issue that has another agent's label. Never edit files outside the ticket's stated scope.
- **The author never reviews its own PR.** Reviews come from a different model family.
- **Review comments are claims, not orders.** Verify each one against the code and tests, then fix it or reply with the reason it doesn't apply.
- **At most 3 agent PRs open at once**, so each gets a real review.
- Every PR states the ticket (`Closes #n`), the commands run and their real output, and what was not verified.
- Codex's environment has no PostGIS: run `gofmt -l .`, `go vet ./...` and `go test -race ./...` (integration tests skip without `TEST_DATABASE_URL`). The Gemini Action has no shell tools at all, so for Gemini PRs CI is the only check. CI runs the full suite against PostGIS.
