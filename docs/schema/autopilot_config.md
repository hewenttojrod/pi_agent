---
type: schema-doc
module: pi_agent
status: stable
location: server/models.py (class autopilot_config)
last-verified: 2026-10-31
---

# Table: `autopilot_config`

**Database table:** `pi_agent_autopilot_config`

**Purpose:** Singleton configuration for the autopilot: the idle threshold that triggers the queue, the per-idea turn cap, and whether work auto-resumes after a bridge restart. Stored as a single row (pk=1), read by the bridge.

| Column | Type | Constraint | Description |
|---|---|---|---|
| `autopilot_config_id` | int (BigAutoField) | PK | primary key of table |
| `created_at` | datetime | auto | see [[base-model]] |
| `updated_at` | datetime | auto | see [[base-model]] |
| `idle_threshold_ms` | PositiveIntegerField | default 300000, NOT NULL | How long the bridge must be idle (ms) before it starts the pickup queue; default 300000 (5 minutes). |
| `max_turns` | PositiveIntegerField | default 5, NOT NULL | Maximum agent turns per idea before the run stops; default 5. |
| `auto_resume` | bool | default true, NOT NULL | Whether parked/queued work resumes automatically after a bridge restart; default true. |

**Related tables:** none; read by the bridge engine (no foreign keys).

**Notes:** Exactly one row (pk=1); fetched via the `get_singleton()` classmethod, which `get_or_create(pk=1)`s so the row self-heals if it is ever deleted.
