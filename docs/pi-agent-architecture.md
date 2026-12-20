---
type: module-doc
module: pi_agent
status: stable
location: the whole module (client/ + server/ + bridge/)
last-verified: 2026-11-06
---

# pi_agent: architecture

**Purpose:** how the pieces fit, in one place: components, request path, the
concurrency kernel, auth, and what is retained.

**Summary:** a React client talks to Django; Django proxies to a Node bridge on
loopback; the bridge owns the pi RPC child processes; one LM Studio lock is the
arbiter of everything that generates.

## Components

| Component       Location                                             Owns                                                                  Persists                                                 |
| ----------------  -----------------------------------------------------  ----------------------------------------------------------------------  ---------------------------------------------------------- |
| Client (React)  `client/`                                            routes, panels, approvals inbox, workflow editor                      the theme preference (localStorage) only                 |
| Django routers  `server/api/` (3 routers)                            the auth-consistent API at `/api/pi_agent/*`                          8 tables (`pi_agent_*`, see [[idea]] and friends)        |
| Services        `server/autopilot.py` · `server/workflow_engine.py`  the two idea-execution loops                                          `autopilot_run` rows · queue items                       |
| Bridge (Node)   `bridge/`                                            pi process lifecycle, LM-lock arbitration, the capabilities manifest  pi's own session JSONL files                             |
| pi sessions     `~/.pi/agent/sessions/`                              the actual work (one `pi --mode rpc` child per session)               the conversation (JSONL)                                 |

The harness itself (`~/.pi/agent/`: extensions, skills, logs, comparisons) is
**outside** the module. The module only _talks to_ it through the bridge.

## Request path

```mermaid
flowchart LR
  B[Browser :5173] -->|/api/pi_agent/*| D[Django :8000\nauth gate]
  D -->|loopback :8080| BR[Bridge Node\nserver.mjs]
  BR <-->|LF-framed JSON RPC\n+ SSE events| PI[pi --mode rpc\none child per session]
  PI -->|HTTP /v1| LM[LM Studio\nlocalhost:1234]
  D --> PG[(Postgres\npi_agent_* tables)]
```

- **Down (requests):** browser → Django router → bridge HTTP → pi RPC call.
  Django forwards and surfaces the bridge's own status codes
  (423 = generation refused, the LM lock is held; see [[django-routers]]).
- **Up (events):** pi → bridge SSE → Django pass-through → client
  (`sessions/{id}/events` with `since` resumption).
- **The bridge never sees the browser directly.** It binds host loopback and is
  never exposed beyond the docker network.

## The concurrency kernel

LM Studio serves **one active model at a time**, and a model switch kills
in-flight requests. So every path that generates must serialize on one lock:
the **LM Studio run lock** (`lmlock`, the same lock the host `lm-lock` CLI uses):

| Who                     How it acquires                                                               What refusal looks like            |
| ------------------------  ------------------------------------------------------------------------------  ------------------------------------ |
| A bridged prompt        `promptGated`: acquire, send, hold until `agent_settled` (+ safety timeout)   the bridge refuses while held      |
| An autopilot iteration  one blocking bridge run per iteration (same gate)                             the run stalls/records the refusal |
| A workflow item         the worker drains the queue through the same gate                             the item stays queued              |

Same-model concurrency is safe (no switch); a switch is the dangerous event the
lock prevents. This is the reason for the "run and wait" policy in
[[autopilot]] and the queue in [[idea-workflow-engine]].

## Auth & session model

- **The bridge has no auth**: by design it is loopback/docker-network only
  (`bridge/server.mjs` states this at the top).
- **Django is the single auth-consistent surface.** The browser authenticates to
  Django (the framework's pvrd auth) and reaches everything through
  `/api/pi_agent/*`, including the bridge, which is proxied, not exposed.
- **Production path:** `5173 (ui) → 8000 (api, auth) → 127.0.0.1:8080 (bridge)`.
  Dev can point the client at the bridge, but the auth-gated path is the
  supported one (P2, shipped 2026-10-20).
- The harness's `ideas` tool calls the same Django ideas API with
  `source: "pi_harness"`, one API, three clients (browser, services, harness).

## Runtime topology (docker)

| Service         Image/role                  Notes                                                                                          |
| ----------------  ----------------------------  ------------------------------------------------------------------------------------------------ |
| `api`           Django (Ninja)              hosts the three routers; proxies the bridge                                                    |
| `pi-bridge`     Node (`bridge/Dockerfile`)  **host network** so it reaches LM Studio on host loopback and is reachable at `127.0.0.1:8080` |
| `ui`            Vite/React                  the client, :5173                                                                              |
| `db` / `redis`  Postgres / Redis            the 8 tables live in `db`                                                                      |

## Retention

**As of now there is no data purging**: nothing in this module is scheduled
for deletion. What exists, and where:

| Data                                                 Where                                       Character                                                                 |
| -----------------------------------------------------  --------------------------------------------  --------------------------------------------------------------------------- |
| Ideas, workflow runs, queue items, autopilot runs    Postgres (`pi_agent_*`)                     durable (written and kept)                                                |
| Session transcripts                                  pi session JSONL (`~/.pi/agent/sessions/`)  durable: the source of truth for history/resume                           |
| Harness artifacts (comparisons, tool-results, logs)  `~/.pi/agent/`                              kept until cleaned manually (harness-owned, not the module's)             |
| Deleted files                                        the OS trash                                recoverable: deletion goes through the `trash` tool; `rm` is hard-blocked |

A retention _policy_ (time-boxing run logs, purging transcripts) is an open
decision, not a built behavior.

## Related

[[pi-agent-overview]] · [[django-routers]] · [[bridge-api]] · [[bridge-session-lifecycle]]
· [[idea-workflow-engine]] · [[autopilot]]
