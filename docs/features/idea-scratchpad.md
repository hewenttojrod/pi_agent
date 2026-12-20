---
type: feature-doc
module: pi_agent
status: stable
location: server/ideas_api.py + client/ideas.tsx + client/ideas-detail.tsx
last-verified: 2026-11-06
---

# Feature: Idea scratch pad

**Purpose:** a durable home for an idea: capture it as a paragraph, let the
harness clarify and plan it, and track it to the work item it becomes.

**Summary:** one idea = a paragraph plus its clarification chat, its plan,
and a lifecycle status the harness advances.

## The lifecycle

`idea.status` moves through five states (see [[idea]]):

```text
draft → clarifying → ready → converted
                 ↘ dismissed
```

| Status        Meaning                                                 |
| --------------  ----------------------------------------------------- |
| `draft`       captured, not yet worked                                |
| `clarifying`  the harness is asking questions / gathering context     |
| `ready`       clarified + planned; eligible to run                    |
| `converted`   became a work item (`work_item` set), the end goal      |
| `dismissed`   dropped; kept on the pad for history                    |

`idea.source` records where it came from: `web_ui`, `pi_harness`, or
`import`.

## The workspace (three entities)

An idea is more than a row: it carries two sub-collections plus derived
progress:

| Entity            Doc                 Role                                                                     |
| ------------------  --------------------  -------------------------------------------------------------------- |
| `idea`            [[idea]]            the paragraph (`body`) + lifecycle fields                                |
| `idea_message`    [[idea_message]]    the clarification chat; `parent_id` nests answers under questions        |
| `idea_plan_step`  [[idea_plan_step]]  the granular plan; progress is **derived** (done / total)                |

`idea.detail` returns all three plus the derived progress in one call.

## Who works an idea

One API, three clients:

- **The web UI**: `client/ideas.tsx` (the pad: compose, list, edit,
  status change, delete, "Start workflow") and `client/ideas-detail.tsx`
  (the workspace: status header + progress bar, the Clarification tab with
  per-question threads, the Plan tab with per-step status).
- **The harness**: the pi `ideas` extension tool (list / read / clarify /
  plan / add_step / step_status / progress / notes / mark_ready / dismiss)
  calls the same endpoints with `source: "pi_harness"`.
- **The services**: autopilot ([[autopilot]]) and the workflow engine
  ([[idea-workflow-engine]]) both read the plan steps as the source of
  truth for progress.

The endpoint tables live in [[django-routers]].

## Running an idea to completion

The pad itself does not execute. From an idea card, **Start workflow**
enqueues it (`pickup_queue_item` → [[idea-workflow-engine]]). Autopilot is
the programmatic single-idea runner ([[autopilot]]). Both derive progress
from the same `idea_plan_step` rows, so the plan is the shared progress
signal across all three clients.

## Design rationale (data model)

- **The plan is the progress signal.** Progress is derived from
  `idea_plan_step.status`, not reported by any LLM: the harness, the UI,
  and both execution services all read the same rows and therefore agree.
- **`work_item` is a string, not an FK.** Work items live outside this
  module (e.g. a ROADMAP id); a plain reference avoids a cross-module FK.
- **End-goal fields exist from day one.** `status`, `source`, `work_item`,
  `context_json`, `research_notes` are present even though early phases only
  write `body`/`title`; the schema is shaped for the full harness flow, so
  adopting it later needs no migration.
- **`research_notes` is a field, not a table.** Kept simple for the MVP; the
  user may want structure later.
- **Chat threads via `parent_id`.** A clarification is a question the harness
  asks and an answer the user gives; nesting under the question keeps the
  thread intact in one table.

## Related

[[pi-agent-overview]] · [[django-routers]] · [[idea-workflow-engine]] ·
[[autopilot]] · [[idea]] · [[idea_message]] · [[idea_plan_step]]
