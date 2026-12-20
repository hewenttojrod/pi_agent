# pi_agent bridge — pi RPC ↔ HTTP/SSE bridge (pvrd `pi_agent` module, P1)

Zero-dependency Node service (≥ 22.19) that translates a plain HTTP/SSE API into
the pi RPC protocol (`pi --mode rpc`) and owns the pi child processes. The pvrd
module (P2) talks to this API through the Django proxy; the browser never sees
stdio.

**Read first if new here:** `pvrd_framework/TASK.md` (state + next action) →
`docs/research/pi-agent-module.md` §8 (design decisions & gotchas) → this file
(API contract + runbook).

## Files

| File             | Role                                                                      |
| ---------------- | ------------------------------------------------------------------------- |
| `server.mjs`     | HTTP server, routing, SSE fan-out, JSON body parsing                      |
| `session.mjs`    | `Session`/`SessionManager`: pi child lifecycle, RPC protocol, UI tracking |
| `lmlock.mjs`     | LM Studio generation lock (same file as host `~/.pi/agent/locks/…`)       |
| `visibility.mjs` | aggregate harness-state endpoint for the GUI dashboard (P3)               |
| `spike/`         | P0 RPC spike (protocol evidence, `npm run spike`)                         |
| `test/`          | P1 acceptance test, 26 checks (drives the HTTP API; `npm test`)           |
| `Dockerfile`     | node:22-slim + python3; **build context = repo root** (compose-style)     |

## Runbook

```bash
cd modules/pi_agent/bridge   # from the pvrd_framework repo root
npm test                 # 26-check acceptance test (spawns its own bridge on :8091)
npm run spike            # P0 RPC spike (20 checks, talks stdio directly)
npm start                # run the bridge on 127.0.0.1:8080 (env: PI_BRIDGE_HOST/PORT, PI_BIN)

# Docker (canonical path is compose; standalone equivalent shown for debugging):
cd ..
docker compose up -d pi-bridge
docker compose exec -T pi-bridge node -e "fetch('http://127.0.0.1:8080/health').then(r=>r.json()).then(console.log)"
```

**Container requirements (verified 2026-10-19):**

- **`network_mode: host` is REQUIRED.** LM Studio listens on host loopback only;
  the `pi-lmstudio` extension registers models by fetching
  `$LM_STUDIO_URL/api/v1/models` (5 s timeout) at startup and **silently
  unregisters unreachable providers**. The result: 0 models → "No API key
  found for the selected model" on any prompt.
  Compose-bridge networking (even with
  `host.docker.internal:host-gateway`) cannot reach a loopback-only server.
- Mount `~/.pi` → `/root/.pi` (image default user `node` is uid 1000 = host
  user). Then `os.homedir()`-derived paths (pi binary, config, lock file)
  resolve inside the container AND the LM Studio lock file is the same inode
  as the host's — the generation gate works across both sides.
- Other compose services reaching this host-networked bridge:
  `http://host.docker.internal:8080` + `extra_hosts: ["host.docker.internal:host-gateway"]`
  on those services (this is what the P2 Django proxy needs).

## API reference

Base: `http://<host>:8080`. JSON bodies. Errors: non-2xx + `{"error": "…"}`.

| Endpoint                   | Purpose                                                          |
| -------------------------- | ---------------------------------------------------------------- |
| `GET /health`              | liveness + session count + lock state                            |
| `GET /api/lock`            | LM Studio run-lock status (`{free, holder}`)                     |
| `GET /api/sessions`        | list session infos                                               |
| `POST /api/sessions`       | create: `{name?, cwd?, model?, provider?}` → `{session}`         |
| `GET /api/sessions/:id`    | session info (see below)                                         |
| `DELETE /api/sessions/:id` | stop (SIGTERM → clean shutdown, session exported)                |
| `POST /:id/command`        | one-shot RPC command `{command, fields?}` → pi's response        |
| `POST /:id/prompt`         | **gated** prompt `{message, systemPrompt?}` (see below)          |
| `GET /:id/events?since=N`  | SSE event stream (see below)                                     |
| `POST /:id/ui`             | answer a pending dialog (see below)                              |
| `GET /api/models`          | `get_available_models` via any ready/idle session (409 if none)  |
| `GET /api/visibility`      | **aggregate harness state** (see below; alias `GET /visibility`) |

**Session info** (`GET /api/sessions/:id`): `id, name, cwd, model, provider,
status (starting|ready|idle|terminated|error), pid, seq, uiPending[],
exitInfo, stderrTail`. Status lifecycle: `starting` → `ready` (after
`get_state` succeeds); on child exit `code 0` → `idle`, non-zero →
`terminated`; spawn failure → `error`.

### Prompting (non-blocking, generation-gated) — the key contract

`POST /:id/prompt` **returns immediately**:

```json
{ "ok": true, "runId": "p-…", "disposition": "started" }
```

while acquiring the LM Studio lock (shared with the host's `lm-lock` CLI and
the multi-model-runner extension). Lock release depends on the disposition:

- **`disposition: "started"`** — an agent run began. The lock is **released
  when the agent settles** (`agent_settled` event) or after a 10-minute
  safety timeout (`PI_BRIDGE_SETTLED_MS`).
- **`disposition: "handled"`** — the message was an **extension command**
  (e.g. `/handoff`) that pi handled directly: **no agent run starts and
  `agent_settled` never fires** (pi `rpc-client.js`: _"if the disposition is
  'handled', … don't wait for agent_settled"_). The bridge releases the lock
  **immediately** (P4.3 regression, 2026-10-21: waiting for settle held the
  lock the full 600s safety timeout → every subsequent prompt 423).

- **Refusal, not queueing:** if the lock is held by a fresh run, the response
  is **HTTP 423** `{ok:false, error:"REFUSED: active multi-model run …"}`.
- **Why non-blocking:** a guard-gated prompt blocks the agent on a
  `confirm` dialog; if the HTTP call waited for settle, the client could
  never answer the dialog → deadlock. So the client must:
  1. `POST /prompt` → `disposition:"started"` (or `"handled"` for extension
     commands — no settle to wait for in that case)
  2. watch SSE for `extension_ui_request` (dialogs + fire-and-forget UI
     effects: `notify`/`setStatus`/`setTitle`/`setWidget`/`set_editor_text`)
     and `agent_settled` (done)
  3. answer dialogs out-of-band via `POST /:id/ui`

### Dialogs (`uiPending` / `POST /:id/ui`)

Only **dialog methods** are tracked in `uiPending`: `select`, `confirm`,
`input`, `editor`. Fire-and-forget extension UI (`notify`, `setStatus`,
`setWidget`) is broadcast on SSE but **not** tracked (pi never responds to
them; tracking would corrupt "pending dialogs" semantics).

```jsonc
// uiPending[] entry (as seen in GET session info)
{ "type": "extension_ui_request", "id": "uuid", "method": "confirm",
  "title": "Dangerous command: rm …", "message": "rm -rf /tmp/x" }

// answer it (confirm: `confirmed`; select: `value`; input: `value`; editor: `value`/`cancelled`)
POST /:id/ui   { "id": "uuid", "confirmed": true }   → 200 {"ok":true}
```

Unanswered dialogs block the agent indefinitely (pi RPC dialogs have no
default timeout) — always surface `uiPending` in any UI.

**Guard flow (verified in test):** agent runs guard-gated bash → guard blocks

- asks `confirm` → `uiPending` grows → bridge client sees it via SSE or
  `GET /:id` → answers decline (`confirmed:false` → tool blocked, reason quoted
  by agent) or approve (`confirmed:true` → tool runs). After a **decline**, the
  guard reason persists in session context **at pattern level** ("rm -r/-rf…
  do not retry the same operation"). The model may refuse the identical
  `rm -rf` pattern even for a different directory (observed 2026-10-19;
  made the approve test flaky). **Test the approve path in a fresh session.**
  Also: thinking models can take 60–120s+ before their first tool call —
  dialog waits need ≥300s (the P1 test uses 300s).

### Aggregate visibility (`GET /api/visibility`, P3)

One read-only endpoint that scrapes the whole harness state for the GUI
dashboard (client `dashboard.tsx` polls it). Zero extra dependencies — it
reads the mounted `~/.pi` state files + LM Studio's own HTTP API. Shape:

```jsonc
{
  "bridge":   { "ok", "node", "pid", "cwd", "sessionCount" },
  "sessions": [ /* full session infos incl. uiPending, stderrTail, sessionFile */ ],
  "lock":     { "free", "holder?" },              // LM Studio run-lock
  "lmStudio": { "reachable", "url", "activeModel", "modelCount", "loadedCount",
                "models": [ { "id", "state", "type", "arch", "quantization",
                              "maxContext", "loadedContext", "capabilities" } ] },
  "bgTasks":  { "count", "active", "tasks": [ /* pi-better-background-tasks meta */ ] },
  "sync":     { "configured", "activeSyncSetup", "storage", "branch",
                "onSwitch", "automatic", "include", "lastBackup" },
  "loopPolice": { "enabled", "thresholds", "hookLogConfigured", "note" },
  "comparisons": { "count", "recent": [ { "file", "mtime", "models" } ] }
}
```

Notes:

- **LM Studio active model** = the entry with `state: "loaded"` in
  `GET $LM_STUDIO_URL/api/v0/models` (rich per-model state: quantization,
  context, capabilities). URL resolution: `LM_STUDIO_URL` env →
  `~/.pi/agent/.env` → `http://localhost:1234`. LM Studio down →
  `reachable:false`, `httpStatus`/`error` set, rest of the payload still
  served (200).
- **bgTasks** come from the bridge container's own `tmpdir()` registry
  (`/tmp/pi-better-background-tasks/tasks/`) — NOT the host's `/tmp`, so the
  dashboard shows "none" when the host has tasks but the container doesn't.
  That is correct (it reflects this bridge's own background tasks).
- **loopPolice** has no persistent detection history (in-memory per session),
  so this reports config/enabled/thresholds, not a firing log.
- Django proxy: `GET /api/pi_agent/visibility` (view `visibility()` in
  `server/api/pi_agent_api.py`) forwards to this endpoint.

### SSE (`GET /:id/events?since=N`)

- Framing: `id: <seq>\n` + `data: <json>\n\n`; heartbeat comment every 15 s.
- Replay: events are buffered (last 500); `?since=N` replays `seq > N`.
- Events seen in transcripts: `agent_start`, `turn_start`/`turn_end`,
  `message_start`, `message_update` (streaming), `message_end` (final
  message per role), `tool_execution_start`/`update`/`end`,
  `extension_ui_request` (dialogs + fire-and-forget), `agent_end`,
  `agent_settled` (turn done — **the lock-release signal**), plus bridge-
  own `session_status` and `session_exited`.
- The bridge itself survives a session child crashing (kill -9) — the
  session reports `status:"terminated"`, lock released, other sessions
  unaffected.

### Environment

| Var                    | Default                               | Meaning                                     |
| ---------------------- | ------------------------------------- | ------------------------------------------- |
| `PI_BRIDGE_HOST`       | `127.0.0.1`                           | bind address (compose uses `0.0.0.0`)       |
| `PI_BRIDGE_PORT`       | `8080`                                | port                                        |
| `PI_BIN`               | `~/.pi/agent/bin/pi`                  | pi launcher (managed by `pi update`)        |
| `PI_BRIDGE_SETTLED_MS` | `600000` (10 min)                     | lock-release safety timeout after `started` |
| `LM_LOCK_PATH`         | `~/.pi/agent/locks/lmstudio-run.lock` | run-lock file (share with host!)            |
| `LM_LOCK_STALE_SECS`   | `1800` (30 min)                       | lock treated as free if heartbeat older     |

## Known edges (from P1 verification)

- `pi --mode rpc` treats **stdin EOF as shutdown** — never close a session's
  stdin while it should stay alive; teardown is SIGTERM/SIGINT.
- `fork` while a dialog is pending (agent blocked) times out — answer dialogs
  first.
- `export_html` needs assistant content on the active branch (forking from
  the first message leaves it empty) — export **before** forking.
- Model IDs are LM Studio's namespaced IDs (`qwen/qwen3.8-27b`); pi provider
  name is `lmstudio`.
- **Proxying the SSE (`GET /:id/events`) through Django/WSGI:** do NOT forward
  or set a `Connection` header — it is hop-by-hop and wsgiref rejects it
  (`AssertionError: Hop-by-hop header not allowed` → 500). Keep only
  `Cache-Control: no-cache` + `X-Accel-Buffering: no` on the
  `StreamingHttpResponse`. (Caught 2026-10-20 via production-path browser
  E2E; the dev-bypass `VITE_PI_AGENT_BASE` had hidden it by pointing the
  browser at the bridge directly.)
- The P1 test suite's old transcripts are in `test/out/` (gitignored).
- **Lock staleness is heartbeat-only (by design).** `lmlock` never checks holder
  PID liveness — PIDs differ across container namespaces, so the portable signal
  is the heartbeat. Consequence: if a bridge dies hard (killed, crash, OOM) while
  holding a fresh lock, every other acquirer is REFUSED for up to `STALE_SECS`
  (default 1800s). Recovery: verify the holder pid is actually dead (`ps -p
<pid>`), then `~/.pi/agent/bin/lm-lock release <runId>` (runId is in the lock
  file / `lm-lock status`). Observed 2026-10-20: a killed test bridge left a
  fresh-but-dead holder that blocked the whole P1 suite until released.
- **Orphan test bridges accumulate.** The P1/E2E suites spawn a throwaway bridge
  on :8091 (and ad-hoc probes on :8092); if their parent is killed hard they can
  outlive it and keep listening. Check with `ss -tlnp | grep '809[0-9]'` and
  `ps aux | grep 'node server.mjs'` (cwd under the bridge dir = orphan; the
  docker one runs as root, NSpid `… 1`). Kill orphans before re-running suites.
- **Container→host reachability (host firewall).** The Django proxy (api container)
  reaches this host-networked bridge at `host.docker.internal:8080`. On this host
  **ufw** is the gate: it was set to default `INPUT DROP` with no rule for the
  docker subnet, so container→host traffic **timed out** (a DROP), not refused
  (a REJECT would be a fast "connection refused"). Fix: `sudo ufw allow in from
<docker-subnet>` (e.g. `172.18.0.0/16`) — persistent, no sysctl needed.
  **rp_filter was a red herring** here: per-interface `rp_filter` was already `2`
  (loose) on all veth/br/docker0. Diagnostic order if container→host times out:
  `sudo ufw status verbose` → `sudo iptables -S | grep -iE 'DROP|REJECT'` →
  only then `sudo sysctl -a | grep rp_filter`.
- **Security note (P1 state):** compose runs the bridge with
  `network_mode: host` + `PI_BRIDGE_HOST=0.0.0.0` — reachable on the LAN until
  the P2 auth-gated proxy ships. Keep it that way (the proxy needs
  `host.docker.internal:8080`), but don't advertise it; once P2 lands, either
  bind `127.0.0.1` and move `api` to host networking too, or firewall the port.
