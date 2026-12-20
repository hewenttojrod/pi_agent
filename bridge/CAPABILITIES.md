# Bridge capabilities manifest — contract (Idea #14)

**Goal:** the web UI picks up NEW pi tooling/improvements automatically — no
hard-coding each new system into the client. The bridge is the single
programmatically queryable source of truth.

## New bridge endpoints (this repo)

### `GET /api/capabilities` (alias `/capabilities`)

```jsonc
{
  "schemaVersion": 1,                 // bump on manifest-shape changes
  "generatedAt": "…ISO…",
  "bridge":    { "node", "pid", "cwd" },
  "endpoints": [ { "method", "path", "description" } ],   // full bridge API
  "panels": [
    {
      "id": "guardAudit",             // = a /api/visibility key
      "title": "Guard auto-approve audit",
      "description": "…",
      "source": "~/.pi/agent/logs/guard-auto-approve.jsonl + …",
      "endpoint": "/api/panels/guardAudit",
      "refreshMs": 30000,             // suggested poll interval
      "known": true                   // false ⇒ auto-promoted (new source)
    }
  ],
  "tooling": {                        // live inventory of the shared ~/.pi/agent tree
    "extensions":  [ { "name", "kind": "extension"|"extension-dir", "mtime" } ],
    "npmPackages": [ { "name", "version" } ],          // pi-* / rpiv-* packages
    "mcpServers":  [ { "name", "description", "command" } ],
    "skills":      [ { "name", "hasSkillMd" } ],
    "agents":      [ { "name" } ],
    "policies":    [ { "name", "path", "present", "mtime" } ]
  }
}
```

### `GET /api/panels/:id` (alias `/panels/:id`)

`{ "panel": "<id>", "data": <visibility[<id>]> }` — one panel's data only,
so the client can poll panels independently. Unknown id →
`404 { error, validPanels[] }`.

## The no-hard-coding guarantee

`panels()` is derived from the **live** `/api/visibility` keys, and any key
not in the descriptive `PANEL_META` registry is **auto-promoted** to a generic
panel entry (`known:false`, title from the id). Therefore:

- **Add a source in `visibility.mjs`** (e.g. a trash or autopilot panel) →
  it appears in `GET /api/capabilities` and is fetchable at
  `GET /api/panels/<key>` with **zero** changes to the manifest, the
  endpoints table, or the client.
- _*Install a new extension / MCP server / skill / pi-* package_* on the host
  → it appears in `tooling` automatically (pure filesystem/JSON scan of the
  shared `~/.pi/agent` tree).
- The client's only contract is the manifest shape, versioned by
  `schemaVersion`.

Verified by `test/capabilities_check.mjs` (34/34, incl. a synthetic unknown
key proving auto-promotion). Run: `npm run test:capabilities`.

## Host-side client work (pvrd_framework) — DONE (2026-11-01)

The client (`modules/pi_agent` React app + Django proxy) is complete:

- **Django proxy:** `GET /api/pi_agent/capabilities` + `GET /api/pi_agent/panels/{id}`
  pass-throughs (`server/api/pi_agent_api.py`)
- **Client helpers:** `capabilities()` / `panel(id)` in `client/api.ts`
- **Dashboard:** manifest-driven, with a `GenericPanel` fallback for unknown panels
  and a tooling panel (`client/dashboard.tsx`, `client/generic-panel.tsx`)
- Dedicated rich components stay registered per known panel; unregistered ids render
  via `GenericPanel`

See `docs/api/bridge-api.md` for the contract notes + verified integration status.
## Verification (bridge side, done here)

```
node test/capabilities_check.mjs     # 34/34 PASS
```

Covers: manifest shape, self-describing endpoint table,
visibility-key↔panel bijection, every panel endpoint, 404 + validPanels,
tooling discovery against the real shared tree, and auto-promotion of a
synthetic unknown key.

**Deploy note:** the running bridge serves the OLD code until the container is
rebuilt/restarted from this tree (checked: live `/api/capabilities` → 404,
`/health` → 200). Restarting drops the bridge's current sessions — user
decision.
