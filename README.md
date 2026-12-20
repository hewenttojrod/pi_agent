# pi_agent

Web GUI for the pi agent harness. It exposes the full interaction surface
(sessions, prompting, models, compaction, approvals) and full visibility into
harness state (background tasks, LM Studio, loop police, sync, comparisons).
It also hosts the **idea pipeline**: capture an idea, clarify it, plan it, and
run it to completion.

**Documentation:** [`docs/pi-agent-overview.md`](docs/pi-agent-overview.md) is the
index — `schema/` (one doc per table) · `features/` (how each behavior works) ·
`api/` (the two API surfaces) · `how-tos/` (recipes) · `reference/` ·
`decisions/` (ADRs). The framework's Obsidian vault exposes this folder at
`docs/modules/pi_agent` via a symlink (one file, two names).

**Run:** part of the framework Docker stack — `docker compose up api` (Django
proxy) + the `pi-bridge` service (Node, host loopback :8080). Client dev:
`docker compose up ui`.

**Test:** `bash modules/pi_agent/test.sh` (client typecheck + unit, bridge
acceptance, Django service tests). Docs lint: `scripts/lint_docs.sh`.

See `docs/how-tos/run-pi-agent-tests.md` for per-suite commands.
