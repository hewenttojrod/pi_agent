---
type: schema-doc
module: pi_agent
status: stable
location: server/models.py (class idea_workflow_step)
last-verified: 2026-10-31
---

# Table: `idea_workflow_step`

**Database table:** `pi_agent_idea_workflow_step`

**Purpose:** One duty (step) in a workflow, sequenced by `order`. Its `prompt_template` is the prompt sent to the pi agent when this duty runs, with placeholders substituted from the idea's context.

| Column                   Type                  Constraint            Description                                                                                                                            |
| -------------------------  ----------------------  ----------------------  ---------------------------------------------------------------------------------------------------------------------------------------- |
| `idea_workflow_step_id`  int (BigAutoField)    PK                    primary key of table                                                                                                                   |
| `created_at`             datetime              auto                  see [[base-model]]                                                                                                                     |
| `updated_at`             datetime              auto                  see [[base-model]]                                                                                                                     |
| `workflow_id`            ForeignKey            NOT NULL              The workflow this step belongs to; deleting the workflow cascades to its steps.                                                        |
| `order`                  PositiveIntegerField  default 0, NOT NULL   Sequence within the workflow: the engine walks steps in this order.                                                                    |
| `name`                   varchar(200)          NOT NULL              Human name of the duty (display).                                                                                                      |
| `prompt_template`        text                  NOT NULL              The prompt sent to the pi agent for this duty; placeholders are substituted with the idea's context.                                   |
| `tool_whitelist`         text                  default '', NOT NULL  Tool whitelist for this stage: comma-separated tool names/globs the pi session may use (passed as `--tools` to pi). Empty = all tools. |
| `stage_key`              varchar(64)           default '', NOT NULL  Stable key for the UI + API (e.g. `research`, `clarify`, `plan`, `verify`) so the client picks a stage without parsing the human name. |

**Related tables:** [[idea_workflow]] (parent workflow).

**Notes:** Template placeholders: `{idea_id}`, `{idea_title}`, `{idea_body}`, `{round}`, `{prev_summary}`. `stage_key` is the identifier the engine records in `pickup_queue_item.last_completed_step` and uses as the resume point.
