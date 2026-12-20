---
type: feature-doc
module: pi_agent
status: stable
location: server/autopilot.py, server/autopilot_db.py
last-verified: 2026-11-05
---

# Feature: Autopilot (bounded run-to-completion)

**Purpose:** Run ONE idea to completion in a bounded loop: prompt the pi session to
advance the idea, check progress, and repeat until the idea is done, blocked, or the
loop's bounds are hit. This is the server-driven "run one idea" path (P5.1).

**Summary:** enqueue an idea → repeat { prompt → derive progress } → terminal.

**UI surface:** API-only. The dedicated autopilot panel and the
`/pi-agent/autopilot` route were removed in the 2026-10-28 workflow UI
restructure: the **workflow engine is the canonical UI path** for running
ideas (per-idea Workflow tab, Start workflow, queue list). Autopilot remains
the programmatic single-idea runner: API + harness use.

## How it works

- **Bounded by design.** Each run has a hard `max_iterations` (default 10). A stalled
  idea cannot loop forever. An optional `stop_at` deadline (tz-aware ISO 8601) force-
  stops a run past its wall-clock time, even if the idea is not done.
- **Progress is derived, not self-reported.** After each turn the service reads the
  idea's _plan steps_ (done/total). The plan is the source of truth: the model's claim
  of "done" is ignored in favor of the step count.
- **One shared session per service.** The service reuses a single bridge session across
  runs. The bridge's `prompt` is the "run and wait" primitive (blocks until the run
  settles), so it uses a long read timeout.
- **Pure core, injected I/O.** `AutopilotService` depends only on a `Bridge` and an
  `IdeaProgressReader` protocol. The real bridge + Django ORM live in `autopilot_db.py`,
  so the loop is unit-testable with fakes (no Django, no LLM).

## Terminal outcomes

| Outcome     | Meaning                                                |
| ----------- | ------------------------------------------------------ |
| `completed` | all plan steps done                                    |
| `blocked`   | a plan step is blocked, or the idea status is terminal |
| `stalled`   | hit `max_iterations` without finishing                 |
| `stopped`   | `stop_at` deadline passed                              |
| `cancelled` | user cancelled                                         |
| `error`     | the loop raised                                        |

## Design rationale (data model)

Two pieces of state, deliberately split.

| Piece                | Where                      | Survives restart? | Role                                                    |
| -------------------- | -------------------------- | ----------------- | ------------------------------------------------------- |
| Queue + live run map | in-memory (`deque` + dict) | **No**            | The active loop's scheduling + current turn             |
| Session log          | `autopilot_run` row        | **Yes**           | One durable log per run: status, turns, events, outcome |

- **In-memory by design.** Autopilot is a dev tool; a restart losing the _active_
  queue is acceptable and documented. What must survive is the _record_ of what ran.
- **`autopilot_run` is the durable log.** `run_idea_in_thread` creates the row before
  the loop, then finalizes it (status, turns, events, finished_at) after, so the log
  exists even if the run errors. It is inspectable via the API.
- **The work prompt** tells the pi session to use the `ideas` tool (which
  reads/writes the same DB). It should read the idea, do the next pending plan step,
  mark it done, and call `mark_ready` when all steps are done. That ends the run.

## Relationship to the workflow engine

Both advance ideas through the bridge, but they are different shapes:

|         | Autopilot                    | Workflow engine                      |
| ------- | ---------------------------- | ------------------------------------ |
| Unit    | one idea, one shared session | a queue of (idea + workflow) items   |
| Steps   | "advance this idea" N times  | explicit per-workflow step templates |
| Parking | none (bounded loop)          | `waiting_input` on `NEEDS_INPUT`     |
| Bound   | `max_iterations` + `stop_at` | the queue itself                     |
| UI      | none (API + harness use)     | the idea page (Workflow tab, queue)  |

Use **autopilot** to push a single idea to done; use the **workflow engine** to run
ideas through a repeatable, multi-step, parkable pipeline. See [[idea-workflow-engine]].

## Endpoints (Django proxy)

See [[django-routers]], the `autopilot` group on the `pi_agent` router:
`status` · `enqueue` · `cancel` · `reset` · `set_enabled` · `runs` · `runs/{id}`.

## Environment variables

| Variable                      | Default                 | Role                                           |
| ----------------------------- | ----------------------- | ---------------------------------------------- |
| `PI_BRIDGE_URL`               | `http://127.0.0.1:8080` | Base URL of the pi bridge the service talks to |
| `PI_AUTOPILOT_PROMPT_TIMEOUT` | `900` (s)               | Read timeout for the blocking `prompt` call    |

## Related

[[bridge-session-lifecycle]] · [[autopilot_run]] · [[idea]] · [[idea_plan_step]] ·
[[idea-workflow-engine]] · [[django-routers]]
