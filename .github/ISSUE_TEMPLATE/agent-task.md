---
name: Agent task
about: A ticket small enough for one AI agent to finish in one PR
labels: []
---

## Goal
<!-- One or two sentences: what changes and why. -->

## Scope
- Files you may change:
- Files you must not change:

## Acceptance criteria
- [ ] 
- [ ] `gofmt -l .` prints nothing, `go vet ./...` and `go test -race ./...` pass

## Out of scope
- 

## Routing
<!-- Henry picks one owner: `agent:claude` + `ready-for-agent`, `agent:codex` + an "@codex implement this issue" comment, or `agent:gemini` + an "@gemini-cli implement issue #<n> as one PR" comment (then approve its plan with `@gemini-cli /approve <plan comment link>`). -->
