---
type: module-doc
module: pi_agent
status: stable
location: modules/pi_agent/
last-verified: 2026-11-06
---

# pi_agent: module documentation

A web GUI for the pi agent harness: the full interaction surface (prompting, steering,
models, compaction, sessions, bash) plus full visibility (sessions, background tasks,
comparisons, loop police, sync, LM Studio state). It also hosts the **idea** pipeline:
capture an idea, clarify it, plan it, and run it to completion. This folder is the
**module-owned documentation home** for `pi_agent` and the single source of truth for
its docs.

## Start here

| I want to…                                     | Read                                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Understand the whole system                     | [[pi-agent-architecture]] (components, request path, LM-lock concurrency, auth, retention) |
| Understand the API surface                      | [[django-routers]] (Django proxy) · [[bridge-api]] (bridge contract)                       |
| See how an idea runs to completion              | [[idea-workflow-engine]] · [[autopilot]]                                                   |
| See how ideas are captured and mature           | [[idea-scratchpad]]                                                                        |
| Understand the bridge + pi process lifecycle    | [[bridge-session-lifecycle]]                                                               |
| Understand the visibility dashboard             | [[visibility-dashboard]]                                                                   |
| Understand approvals (dialogs + auto-approve)   | [[guard-approvals]]                                                                        |
| Add a workflow step                             | [[add-workflow-step]]                                                                      |
| Add a dashboard panel                           | [[add-dashboard-panel]]                                                                    |
| Run the tests                                   | [[run-pi-agent-tests]]                                                                     |
| Look up an environment variable                 | [[env-vars]]                                                                               |
| Look up a table's columns                       | [[idea]] · [[idea_message]] · [[idea_plan_step]]                                          |
|                                               | [[idea_workflow]] · [[idea_workflow_step]] · [[pickup_queue_item]]                         |
|                                               | [[autopilot_config]] · [[autopilot_run]]                                                   |
| See the shared inherited columns                | [[base-model]]                                                                             |
| Read the design history (P0→P5.1, why it's built this way) | [[pi-agent-module]] (framework `docs/research/`)                                |

## How the docs are organized

- **`pi-agent-architecture.md`**: the system overview: components, request path, the
  LM-lock concurrency kernel, auth/session model, retention.
- **`api/`**: the two API surfaces: the Django proxy the browser talks to, and the
  bridge contract it wraps.
- **`features/`**: the behaviors: the idea scratch pad, the workflow engine, autopilot,
  the bridge session lifecycle, the visibility dashboard, and approvals.
- **`how-tos/`**: task-oriented recipes.
- **`reference/`**: shared reference (environment variables).
- **`schema/`**: one doc per database table (columns, types, constraints). Inherited
  columns link to [[base-model]] rather than repeating it.

## How this folder is used

- It lives in the `pi_agent` module (separate from the framework repo) and is the
  **single source of truth** for pi_agent docs.
- `scripts/manage_submodules.sh links` (run automatically on `install`/`update`, removed
  on `remove`) exposes it in the framework's Obsidian vault at `docs/modules/pi_agent`
  via a relative symlink, **one file, two names**: edits made in either place land in
  this folder.
- The framework repo never commits the link (`docs/modules/` is gitignored); doc
  updates are committed here, in the module, with no framework commit needed.

## Conventions

- Copy the matching template from `templates/` (one per doc type, Diataxis-sourced)
  before writing a new doc. The filled doc must pass the five-stage gate
  `scripts/lint_docs.sh all` (sentence length, structure conformance, proselint,
  vale, lychee) and `scripts/lint_docs.sh selftest`.
- Non-trivial docs get a **fresh-read** before they are marked stable: a
  zero-context reader test that catches prior-knowledge assumptions and
  undefined terms. See `how-tos/fresh-read-a-doc.md`.
- Markdown with YAML frontmatter: `type` (module-doc · api-doc · feature-doc ·
  schema-doc · how-to · reference) · `module` · `status` (draft · stable).
  Reference and API docs also carry `location` (the code they describe) and
  `last-verified` (the date they were checked against that code).
- Keep filenames module-unique (e.g. `pi-agent-*.md`), because the vault's graph and
  `[[wikilinks]]` are shared across all linked modules.
- Feature docs include a consolidated "Design rationale (data model)" section (per the
  framework's design-rationale rule).
- Hand-written framework-level docs about pi_agent stay in the framework's `docs/`;
  module-owned docs live here.

## Related (framework)

[[base-model]] · [[pi-agent-module]] (design history, framework `docs/research/`) · the docs structure standard in `docs/conventions/docs-structure.md`
