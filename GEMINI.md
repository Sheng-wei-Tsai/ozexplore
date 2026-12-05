@./AGENTS.md

## Review focus (Gemini)

When reviewing a PR, check in this order:
1. Correctness: tile coordinates and bounds, SQL results, error handling, context cancellation, data races.
2. Security: SQL uses bound parameters; every query and path parameter is validated; CORS stays an allowlist.
3. Hot-path performance: tile SQL (`ST_TileEnvelope`, `ST_AsMVTGeom`, `ST_AsMVT`), the LRU tile cache and ETags, search indexes.
4. Tests: new or changed behaviour has a test; SQL changes have an integration test.
5. Scope: the PR changes only what its ticket asks for.

Skip anything `gofmt` or `go vet` already enforce. Performance claims need numbers from `cmd/bench`.

## GitHub tools in the review workflow (exact names)

The review command names tools such as `pull_request_read.get` and `create_pending_pull_request_review`. Tools with those names don't exist here. The GitHub MCP tools are named:
- `mcp_github_pull_request_read`: set `method: "get"` for title and body, `method: "get_diff"` for the diff. Pass `owner`, `repo` and `pullNumber`.
- `mcp_github_pull_request_review_write`: `method: "create"` (no `event`) opens a pending review. `method: "submit_pending"`, `event: "COMMENT"` and `body` submits it.
- `mcp_github_add_comment_to_pending_review`: one call per inline comment.

Get the diff from these tools, not from `.git` (it's outside the workspace). Always submit the review, even when there are no findings. In that case the summary says so.

## API quota

GitHub Actions calls Gemini with `secrets.GEMINI_API_KEY`. A free-tier per-minute 429 is what failed the review on 2026-12-05; the API asked for about a minute. `.github/workflows/gemini-review.yml` waits 75 seconds and tries once more. It does not hold a runner for a daily cap or for the Gemini app's 5-hour window.

A Google AI Pro subscription refreshes Gemini app and AI Studio interactive usage. It is not attached to this API key. Higher API limits need a billed AI Studio key in `GEMINI_API_KEY`, or Vertex / Gemini Code Assist through the repository variables this workflow already reads (`GOOGLE_GENAI_USE_VERTEXAI`, `GOOGLE_GENAI_USE_GCA`, and the GCP workload-identity variables). Antigravity is the CLI that uses a Google-account quota. This action does not call it.
