---
type: how-to
module: pi_agent
status: stable
location: bridge/visibility.mjs + bridge/capabilities.mjs + client/dashboard.tsx
last-verified: 2026-11-06
---

# How to add a dashboard panel

Add a new visibility panel to the Pi Agent · Admin dashboard. Thanks to the
manifest-driven design, the **minimum** version needs **no client changes**:
the unknown key renders via `GenericPanel`.

## Steps

1. **Add the source** in `bridge/visibility.mjs`. Write a pure async function
   that returns a JSON-serializable object (see the existing sources:
   `bgTasks()`, `sync()`, `guardAudit()`, etc.). Read harness-owned files if
   that's where the data lives; keep it read-only.
2. **Register the key** in `getVisibility(manager, lmlock)`'s return object.
   The manifest's `panels()` is derived from the **live** keys, so the new
   key appears in `GET /api/capabilities` automatically
   (`known: false`, title derived from the key) and at
   `GET /api/panels/<key>`.
3. **Run the bridge** (rebuild the `pi-bridge` service or run it natively).
   The dashboard already renders the new key with the `GenericPanel`
   fallback: labeled, expandable JSON.
4. **(Optional) Rich component.** For a nicer presentation:
   - add a typed component in `client/dashboard.tsx` (see `BgTasksPanel`);
   - register it in the `RICH` map (`dashboard.tsx`);
   - add a `PANEL_META` entry in `bridge/capabilities.mjs` for a proper
     title and `refreshMs`.
5. **(Optional) Doc + test.** Add the key to the "The data" table in
   `features/visibility-dashboard.md` (and bump its `last-verified`), and add
   an assertion for the new key in `bridge/test/capabilities_check.mjs`.

## Verify

- `cd modules/pi_agent/bridge && npm run test:capabilities`: the manifest
  check passes (it asserts the panel list matches the live keys).
- Browser: the panel appears on **Pi Agent · Admin**; `GET
/api/pi_agent/panels/<key>` returns the payload.
- A brand-new unknown key must still render (that's the guarantee), and the
  synthetic-key test in `capabilities_check.mjs` exists to prove exactly
  this.

## Gotchas

- The payload must be **JSON-serializable**: no `undefined`, no functions,
  no circular refs (the SSE/HTTP boundary will choke on them).
- Keep the source **cheap**: the aggregate is polled every 5 s by default.
  If it reads many files, read them in parallel (`Promise.all`, as
  `getVisibility` does).
- Don't hard-code the panel id in the client beyond the `RICH` map: the
  whole point is that the manifest declares the panels.

## Related

[[visibility-dashboard]] · [[bridge-api]] · [[run-pi-agent-tests]]
