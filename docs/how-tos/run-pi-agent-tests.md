---
type: how-to
module: pi_agent
status: stable
location: how-to
last-verified: 2026-11-01
---

# How to run the pi_agent tests

Run the module's test suites. A single runner covers all three layers; individual
suites can be run directly. Exit code 0 = all pass, 1 = at least one failure.

## Steps

### The unified runner

From the framework repo root:

```
bash modules/pi_agent/test.sh            # all of the below (default)
bash modules/pi_agent/test.sh client     # typecheck + client unit tests
bash modules/pi_agent/test.sh bridge     # bridge acceptance tests
bash modules/pi_agent/test.sh django     # Django service tests
```

- **client**: `tsc` typecheck + the Node client unit tests.
- **bridge**: `bridge_test.mjs` and `p5_test.mjs` (spawns a native bridge on :8091).
- **django**: `autopilot_test.py` via pytest (falls back to the Django test runner).

### Individual suites (direct)

| Suite                 | Command (from repo root)                                                         |
| --------------------- | -------------------------------------------------------------------------------- |
| Workflow engine       | `python3 -m pytest modules/pi_agent/server/workflow_engine_test.py -v`           |
| Autopilot service     | `python3 -m pytest modules/pi_agent/server/autopilot_test.py -v`                 |
| Bridge acceptance     | `node modules/pi_agent/bridge/test/bridge_test.mjs`                              |
| Bridge resume         | `node modules/pi_agent/bridge/test/resume_test.mjs`                              |
| Bridge trash E2E      | `node modules/pi_agent/bridge/test/trash_e2e.mjs`                                |
| Model override        | `node modules/pi_agent/bridge/test/model_override_check.mjs`                     |
| Capabilities manifest | `cd modules/pi_agent/bridge && npm run test:capabilities`                        |
| Client unit tests     | `node --experimental-strip-types --test modules/pi_agent/client/test/*.test.mjs` |

## Lint the docs

The documentation linters (Vale, lychee, sentence length) run in containers from the
framework repo root:

```
scripts/lint_docs.sh            # vale + lychee + sentence
scripts/lint_docs.sh selftest   # prove the rules actually fire
```

## Verify

`test.sh` prints one result line per suite and exits 0 only if all passed.
Exit 1 names the failing suite(s). Re-run that suite directly from the table
above while you fix it.

## Notes

- The **django** suites are pure-logic: the engine and autopilot cores are I/O-injected,
  so they run against fakes with no Django app, bridge, or LLM.
- The **bridge** suites spawn a real pi child; make sure the bridge can reach LM Studio
  if a test needs a model.
- Run the unified `test.sh all` before offering a change for review.

## Related

[[idea-workflow-engine]] · [[autopilot]] · [[bridge-session-lifecycle]]
