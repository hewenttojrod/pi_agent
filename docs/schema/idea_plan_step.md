---
type: schema-doc
module: pi_agent
status: stable
location: server/models.py (class idea_plan_step)
last-verified: 2026-10-31
---

# Table: `idea_plan_step`

**Database table:** `pi_agent_idea_plan_step`

**Purpose:** One granular step of an idea's plan: the fine-grained, progress-visible breakdown of how the idea will be realized. The agent keeps these updated as work proceeds; idea-level progress is derived from them.

| Column | Type | Constraint | Description |
|---|---|---|---|
| `idea_plan_step_id` | int (BigAutoField) | PK | primary key of table |
| `created_at` | datetime | auto | see [[base-model]] |
| `updated_at` | datetime | auto | see [[base-model]] |
| `idea_id` | ForeignKey | NOT NULL | The idea this step belongs to; deleting the idea cascades to its steps. |
| `order` | PositiveIntegerField | default 0, NOT NULL | Display sequence within the plan. |
| `title` | varchar(200) | NOT NULL | Short label for the step. |
| `description` | text | default '', NOT NULL | Longer description of what this step involves. |
| `status` | varchar(16) | choices: pending\|in_progress\|done\|blocked, default 'pending', NOT NULL | The step's own state: `pending` → `in_progress` → `done` (or `blocked`). |

**Related tables:** [[idea]] (parent idea).

**Notes:** Idea-level progress is `done`/total over these rows. Do not confuse with [[idea_workflow_step]]: those are the reusable duties of a process applied to any idea; plan steps are the per-idea state the engine derives completion from.
