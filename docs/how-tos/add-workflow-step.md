---
type: how-to
module: pi_agent
status: stable
location: how-to
last-verified: 2026-11-01
---

# How to add a step to a workflow

Add an ordered prompt step to a workflow template. The workflow engine then runs that
step (in `order`) for every idea queued under the workflow. See [[idea-workflow-engine]]
for the full mechanics.

## Steps

### Via the web UI

1. Open the **Workflows** page and go to **Manage**.
2. Pick a workflow and open **Edit** (the workflow editor screen).
3. Add a step: give it a **name** and a **prompt template**. Optionally set an **order**
   (left blank = appended after the last step), a **stage key**, and a **tool
   whitelist**.
4. **Save**. The step appears in the workflow's ordered list.

### Via the API

```
POST /api/pi_agent/workflows/{w_id}/steps
{
  "name": "Research",
  "prompt_template": "Research {idea_title} and note findings.",
  "order": 2,
  "stage_key": "research",
  "tool_whitelist": ""
}
```

A name is required. Omit `order` to append after the last step. To change a step later
use `PATCH .../steps/{step_id}`; to remove one use `DELETE .../steps/{step_id}` (the
remaining steps re-sequence).

## Writing the prompt template

- These placeholders are filled at run time: `{idea_id}`, `{idea_title}`,
  `{idea_body}`, `{research_notes}`.
- The engine appends a fixed output contract: if the step needs user input, the model's
  final message must start with `NEEDS_INPUT:` followed by the questions.
- Keep each step focused. A step that does too much is a step that should be split.

## Verify

1. Queue an idea under the workflow: `POST enqueue-workflow-item` with the idea id and
   workflow id.
2. Watch `GET scheduler` (worker state) and `GET workflow-items` (the item's
   `current_step_order`, status, and notes).
3. If the step parked, answer it: `POST workflow-items/{id}/answer`.

## Related

[[idea-workflow-engine]] · [[django-routers]] · [[idea_workflow]] ·
[[idea_workflow_step]] · [[pickup_queue_item]]
