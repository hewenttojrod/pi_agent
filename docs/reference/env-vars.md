---
type: reference
module: pi_agent
status: stable
location: server/bridge_client.py, server/autopilot.py, server/workflow_engine.py, server/workflow_db.py
last-verified: 2026-11-06
---

# pi_agent: environment variables

Every environment variable the module reads, with its default, where it is
read, and what it does. All are **optional**: the code falls back to the
default. A ready-to-copy set lives in the module's `.env.example`.

## Module variables (Django side)

| Variable                      | Default                 | Read by                                                     | Purpose                                                |
| ----------------------------- | ----------------------- | ----------------------------------------------------------- | ------------------------------------------------------ |
| `PI_BRIDGE_URL`               | `http://127.0.0.1:8080` | `server/bridge_client.py` (proxy) · `server/autopilot.py`   | where the bridge listens; trailing slash is stripped   |
| `PI_BRIDGE_READ_TIMEOUT`      | `60` (s)                | `server/bridge_client.py`                                   | HTTP read timeout for proxied bridge calls             |
| `PI_AUTOPILOT_PROMPT_TIMEOUT` | `900` (s)               | `server/autopilot.py`                                       | per-iteration prompt budget for the autopilot run loop |
| `PI_WORKFLOW_POLL_INTERVAL`   | `10` (s)                | `server/workflow_engine.py`                                 | how often the workflow worker polls the queue          |
| `PI_WORKFLOW_PROMPT_TIMEOUT`  | `900` (s)               | `server/workflow_db.py`                                     | per-step prompt budget for workflow runs               |
| `PI_WORKFLOW_MAX_RETRIES`     | `5`                     | `server/workflow_engine.py` (as `MAX_CONSECUTIVE_FAILURES`) | consecutive step failures before an item is parked     |

## Harness-side variables (referenced, set in `~/.pi/agent/.env`)

These are not read by module code; they configure the harness and the
bridge, and are listed here because they appear in module docs and the
bridge:

| Variable        | Default                                   | Read by                                                | Purpose                                                                     |
| --------------- | ----------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------- |
| `LM_STUDIO_URL` | `http://localhost:1234` (bridge fallback) | bridge (`server.mjs` · `idle.mjs`) · the harness       | this machine's LM Studio base URL (no trailing slash, no `/v1`)             |
| `PI_IDEAS_BASE` | `http://localhost:8000/api/pi_agent`      | the harness `ideas` tool (`improvements/ideas-pad.ts`) | base URL of the ideas-pad API; only needed if it is not on `localhost:8000` |

The full per-machine `.env` contract lives in the harness `AGENTS.md`
("Per-machine environment values").

## Related

[[pi-agent-overview]] · [[pi-agent-architecture]] · [[autopilot]] ·
[[idea-workflow-engine]]
