@./AGENTS.md

## Review focus (Gemini)

When reviewing a PR, check in this order:
1. Correctness: tile coordinates and bounds, SQL results, error handling, context cancellation, data races.
2. Security: SQL uses bound parameters; every query and path parameter is validated; CORS stays an allowlist.
3. Hot-path performance: tile SQL (`ST_TileEnvelope`, `ST_AsMVTGeom`, `ST_AsMVT`), the LRU tile cache and ETags, search indexes.
4. Tests: new or changed behaviour has a test; SQL changes have an integration test.
5. Scope: the PR changes only what its ticket asks for.

Skip anything `gofmt` or `go vet` already enforce. Performance claims need numbers from `cmd/bench`.

## Submitting a PR review (GitHub MCP tool names)

The review command mentions `create_pending_pull_request_review` and `submit_pending_pull_request_review`. Those tools don't exist in the GitHub MCP server used here. Use instead:
1. `pull_request_review_write` with `method: "create"` (no `event`) to open a pending review.
2. `add_comment_to_pending_review` for each inline comment.
3. `pull_request_review_write` with `method: "submit_pending"`, `event: "COMMENT"` and the summary as `body`.

Always submit the review, even when there are no findings. In that case the summary says so.
