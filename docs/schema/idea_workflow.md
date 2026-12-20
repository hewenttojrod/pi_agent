---
type: schema-doc
module: pi_agent
status: stable
location: server/models.py (class idea_workflow)
last-verified: 2026-10-31
---

# Table: `idea_workflow`

**Database table:** `pi_agent_idea_workflow`

**Purpose:** A reusable sequence of duties (steps) the autopilot runs an idea through: the "how to work an idea" process. Separate from an idea's own plan steps ([[idea_plan_step]]).

| Column | Type | Constraint | Description |
|---|---|---|---|
| `idea_workflow_id` | int (BigAutoField) | PK | primary key of table |
| `created_at` | datetime | auto | see [[base-model]] |
| `updated_at` | datetime | auto | see [[base-model]] |
| `name` | varchar(200) | NOT NULL | Human-readable workflow name. |
| `description` | text | default '', NOT NULL | What this workflow does and when to use it. |
| `is_default` | bool | default false, NOT NULL | Marks the workflow used when the caller doesn't specify one. |
| `lm_model` | varchar(200) | default '', NOT NULL | Optional LM Studio model override for this workflow's steps (e.g. a small/fast flash model). Empty = use the session's default/loaded model. |
| `edit_lock` | bool | default false, NOT NULL | Per-workflow edit lock (#25): while `true`, this template + its steps refuse mutation (403). Replaces the old global read-only toggle. |

**Related tables:** [[idea_workflow_step]] (its duties), [[pickup_queue_item]] (items running this workflow).

**Notes:** The engine runs a workflow's duties in *rounds* (a round = one pass through the duties), deriving completion from the idea's plan steps. `lm_model` is inherited by each queue item at enqueue time unless overridden per item.
