---
type: feature-doc
module: pi_agent
status: stable
location: server/workflow_engine.py, server/workflow_db.py
last-verified: 2026-11-05
---

# Feature: Idea workflow engine

**Purpose:** Run a queued idea through a _named workflow_ (an ordered list of prompt
steps) in the background, one step at a time, gated on LM availability. A step either
advances the idea, parks it for user input, or retries a bounded number of times.
The queue itself is the bound; there is no runaway loop.

**Summary:** a single worker drains a FIFO queue of (idea + workflow) pairs, running
one step per item through an isolated bridge session.

**Positioning:** the canonical UI execution path for ideas: per-idea Workflow tab,
Start workflow, queue list. It replaced the autopilot UI in the 2026-10-28
restructure; autopilot remains the programmatic single-idea path (API + harness).
See [[autopilot]].

## How it works

- **Single worker, one step at a time.** A global worker loop polls the LM lock. When
  it is free, the worker claims the next runnable item (FIFO) and runs exactly ONE
  step for it. Claiming is atomic (`select_for_update`), so two workers can never run
  the same item at once.
- **Per-item isolation.** Each queue item owns its own bridge session, created lazily
  and reused across its steps. One item's stall never blocks another item's session.
- **Locked-model safety.** A step may specify an LM model override. Switching LM
  Studio's loaded model is deferred until the whole stack is idle, so a queued run
  never kills an in-flight generation on another endpoint.
- **Read-only workflows.** A workflow flagged `edit_lock` runs its item in a read-only
  session: the model can prompt, respond, research, and ask questions, but cannot edit
  files or mutate the project.
- **Crash recovery.** On startup the worker re-queues any item left `running` by a
  dead process, then resumes it. The worker also stops itself after a run of bridge
  failures and can be restarted from the admin page.

## The step lifecycle

| From             | Event                                    | To                             |
| ---------------- | ---------------------------------------- | ------------------------------ |
| `queued`         | worker claims it (lock free)             | `running`                      |
| `running`        | step succeeds, more steps remain         | `queued` (next step)           |
| `running`        | step succeeds, all steps done            | `done`                         |
| `running`        | step response starts with `NEEDS_INPUT:` | `waiting_input`                |
| `running`        | step fails, retries remain (< 3)         | `queued` (retry same step)     |
| `running`        | step fails after 3 retries               | `waiting_input` (needs review) |
| `waiting_input`  | user answers                             | `queued`                       |
| any non-terminal | user cancels                             | `cancelled`                    |

A step signals it needs input by starting its final message with `NEEDS_INPUT:`. The
engine parks the item and saves each question as its own answerable thread.

## Design rationale (data model)

Three entities drive the engine. They separate _what to do_ (the workflow), _how far
along one run is_ (the queue item), and _the work itself_ (the idea + its plan).

| Entity               | Role                                   | Key fields                                                                         |
| -------------------- | -------------------------------------- | ---------------------------------------------------------------------------------- |
| `idea_workflow`      | A named, reusable template             | `name`, `is_default`, `edit_lock`, `lm_model`                                      |
| `idea_workflow_step` | One ordered prompt step in a workflow  | `order`, `name`, `prompt_template`, `stage_key`, `tool_whitelist`                  |
| `pickup_queue_item`  | One run of one idea under one workflow | `idea_id`, `workflow_id`, `status`, `current_step_order`, `session_id`, `lm_model` |

- A **workflow** is many-to-many with ideas via the queue item: the same workflow can
  run many ideas, and one idea can run under different workflows over time.
- The **queue item** is the unit of execution. It carries the step pointer
  (`current_step_order`), the live bridge session, and the item-level model override.
  Progress on the _idea's plan_ (see [[idea_plan_step]]) is derived separately and is
  the source of truth for "is this idea done".
- **`stage_key`** on a step lets the engine record which stage completed
  (`last_completed_step`) without hard-coding step identity.
- The engine is pure: it depends only on a `WorkflowStore` and a `Bridge` protocol.
  All Django ORM access and the real HTTP bridge live in `workflow_db.py`, so the
  engine is unit-testable with fakes (no Django, no LLM).

## Endpoints (Django proxy)

See [[django-routers]], the `workflows` router. Key surface:

- `POST enqueue-workflow-item`: queue an idea under a workflow (kicks the worker)
- `GET scheduler` / `POST scheduler/start`: worker state / restart
- `POST workflow-items/{id}/answer`: answer a parked item, resume it
- `POST workflow-items/{id}/chat-send`: chat one line to the item's session
- `POST workflow-items/{id}/cancel`: cancel a queued/parked item

## Related

[[autopilot]] · [[bridge-session-lifecycle]] · [[idea]] · [[idea_workflow]] ·
[[idea_workflow_step]] · [[pickup_queue_item]] · [[idea_plan_step]] · [[bridge-api]]
