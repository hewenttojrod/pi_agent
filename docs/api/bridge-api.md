---
type: api-doc
module: pi_agent
status: stable
location: bridge/ (contract in bridge/CAPABILITIES.md)
last-verified: 2026-11-01
---

# Bridge API: contract notes

The pi bridge is a Node service on host loopback that owns the pi RPC child processes.
It is never exposed beyond the docker network. Browsers reach it through the Django
proxy at `/api/pi_agent/*` (see [[django-routers]]). This doc covers the manifest
contract that lets the UI discover new bridge capabilities without hard-coding them.

**Sources of truth, in order:**

1. The live manifest: `GET /api/capabilities` (self-describing: it lists its own
   endpoints, panels, and the host tooling inventory)
2. The contract doc: `bridge/CAPABILITIES.md` (shape + the no-hard-coding guarantee)

## What the manifest gives you

| Key             | Content                                                                                                          |
| --------------- | ---------------------------------------------------------------------------------------------------------------- |
| `schemaVersion` | Bumped on manifest-shape changes; the client's only contract                                                     |
| `endpoints[]`   | The full bridge API, self-describing (method, path, description)                                                 |
| `panels[]`      | One entry per `/api/visibility` key, with a suggested `refreshMs`                                                |
| `tooling`       | Live inventory of the shared `~/.pi/agent` tree: extensions, npm packages, MCP servers, skills, agents, policies |

Each panel is fetchable on its own at `GET /api/panels/{id}`. An unknown id returns
404 with the list of valid panel ids.

## The no-hard-coding guarantee

`panels()` is derived from the **live** `/api/visibility` keys. Any key not in the
descriptive `PANEL_META` registry is auto-promoted to a generic panel entry
(`known: false`, title from the id). So:

- Add a source in `visibility.mjs` → it appears in the manifest and at
  `/api/panels/<key>` with zero changes to the manifest, the endpoint table, or the client
- Install a new extension / MCP server / skill / pi package on the host → it appears
  in `tooling` automatically (pure filesystem/JSON scan)

Verified by `test/capabilities_check.mjs` (34/34, including a synthetic unknown key
that proves auto-promotion). Run with `npm run test:capabilities`.

## Integration status (verified 2026-11-01)

| Piece                                                                           | State                                                     |
| ------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Django proxy `GET /api/pi_agent/capabilities` + `GET /api/pi_agent/panels/{id}` | Done (`pi_agent_api.py`)                                  |
| Client helpers `capabilities()` / `panel(id)`                                   | Done (`client/api.ts`)                                    |
| Manifest-driven dashboard with `GenericPanel` fallback + tooling panel          | Done (`client/dashboard.tsx`, `client/generic-panel.tsx`) |

Dedicated rich components remain registered per known panel (e.g. guard audit);
unregistered ids fall through to `GenericPanel`.

**Related:** [[pi-agent-overview]] · [[django-routers]]
