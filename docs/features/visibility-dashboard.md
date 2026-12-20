---
type: feature-doc
module: pi_agent
status: stable
location: bridge/visibility.mjs + bridge/capabilities.mjs + client/dashboard.tsx + client/generic-panel.tsx
last-verified: 2026-11-12
---

# Feature: Visibility dashboard

**Purpose:** live visibility into harness state in the browser: bridge,
sessions, the LM lock, LM Studio, background tasks, pi-sync, loop police,
guard audit, comparison runs, and offload runs, all discovered at runtime (no hard-coded list).

**Summary:** the bridge publishes a self-describing manifest; the client
renders whatever it declares.

## The data

`getVisibility(manager, lmlock)` (`bridge/visibility.mjs`) aggregates, in
parallel, one key per source:

| Key            Source                                       What it shows                                         |
| ---------------  ---------------------------------------------  ------------------------------------------------------- |
| `bridge`       the process itself                           node version, pid, cwd, session count                 |
| `sessions`     `SessionManager`                             every pi session with status                          |
| `lock`         `lmlock`                                     the LM Studio run lock (free/held, holder, freshness) |
| `lmStudio`     LM Studio `/api/v0/models` + status          models, run state                                     |
| `bgTasks`      the pi background-task registry (host + bridge unified, shared /tmp mount)  running/terminal tasks (real count + active) |
| `sync`         pi-sync state + health (harness-doctor check 3, single source of truth)  config + last backup + verdict/commits/coverage (P3.4)  |
| `loopPolice`   loop-police log (HOOK_LOG sink)              config + recent detections (newest 10)                |
| `ragStore`     `rag/memory-vectors.db` + `improvements/rag-curation.mjs` (shared audit code)  live count + violations + doc-dup candidates + clusters (P3.3)  |
| `fileAudit`    `sessions/**/*.jsonl` (transcripts)                     per-session changed-files manifest (edit/write/trash tool events, P3.5)  |
| `trace`        `sessions/**/*.jsonl` (transcripts, call↔result pairing)   per-session tool timeline (name/args/duration/result; errors highlighted, P3.6)  |
| `guardAudit`   `~/.pi/agent/logs/guard-auto-approve.jsonl`  recent auto-approvals (see [[guard-approvals]])       |
| `comparisons`  `~/.pi/agent/comparisons/`                   multi-model comparison runs                           |
| `offloads`     `~/.pi/agent/offloads/`                      win-tower offload calls                               |

Endpoints: `GET /api/visibility` (the aggregate) and `GET /api/panels/{id}`
(one key on its own, so a client can poll a single panel cheaply). Both are
proxied by Django (see [[django-routers]]).

## The manifest (the contract)

`bridge/capabilities.mjs` serves `GET /api/capabilities` with:

| Key              Content                                                                                             |
| -----------------  ----------------------------------------------------------------------------------------------------- |
| `schemaVersion`  bumped on manifest-shape changes: the client's only hard contract                                   |
| `endpoints[]`    the full bridge API, self-describing (method, path, description)                                    |
| `panels[]`       one entry per visibility key, with a suggested `refreshMs`                                          |
| `tooling`        a live inventory of `~/.pi/agent/`: extensions, npm packages, MCP servers, skills, agents, policies |

## The client

`client/dashboard.tsx` polls `useCapabilities(auto, 5000)` (5 s, toggleable).
For each manifest panel it renders:

- a **rich component** when one is registered in the `RICH` map: `lmstudio`,
  `sessions`, `bgTasks`, `sync`, `loopPolice`, `ragStore`, `fileAudit`, `trace`, `guardAudit`, `comparisons`,
  `offloads`, each a small typed component (see `dashboard.tsx`);
- the **`ToolingPanel`** for the manifest `tooling` inventory;
- the **`GenericPanel`** fallback (`client/generic-panel.tsx`) for anything
  else: an unknown key renders as a labeled, expandable JSON panel
  (`known: false`, title derived from the key) instead of being dropped.

Panel headers carry a count badge where the payload has one
(`count` or array length).

## The no-hard-coding guarantee

The manifest's `panels()` is derived from the **live** visibility keys. So:

- Add a source in `visibility.mjs` → it appears in the manifest and at
  `/api/panels/<key>` with zero changes to the manifest, the endpoint tables,
  or the client.
- Install an extension / MCP server / skill / pi package on the host → it
  appears in `tooling` automatically (pure filesystem/JSON scan).

Verified by `bridge/test/capabilities_check.mjs` (34/34, including a synthetic
unknown key that proves the `GenericPanel` auto-promotion).

## Design rationale (data model)

- **Manifest, not config.** The client must not enumerate what the bridge
  knows; that coupling is what breaks every time a panel is added. The
  manifest is the only contract, and `schemaVersion` is the only thing the
  client may branch on.
- **Per-panel endpoints.** `GET /api/panels/{id}` exists so a focused view
  (or a future mobile client) can poll one key without re-fetching the whole
  aggregate every 5 s.
- **Graceful degradation over strictness.** An unknown shape renders (generic
  JSON) rather than failing: visibility must not go dark because a payload
  gained a field.
- **File-scraping is deliberate.** Most sources are harness-owned files
  (JSONL, JSON) under `~/.pi/agent/`; reading them is the only stable
  interface, and it keeps the harness unaware of the bridge.

## Related

[[pi-agent-overview]] · [[bridge-api]] · [[django-routers]] · [[guard-approvals]]
· [[add-dashboard-panel]]
