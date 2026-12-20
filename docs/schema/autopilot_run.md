---
type: schema-doc
module: pi_agent
status: stable
location: server/models.py (class autopilot_run)
last-verified: 2026-10-31
---

# Table: `autopilot_run`

**Database table:** `pi_agent_autopilot_run`

**Purpose:** A single autopilot duty run: the durable session log of one idea + workflow pass. Created at the start of a run (status=`running`), events appended per turn, finalized (status, `finished_at`) at the end.

| Column              Type                  Constraint                   Description                                                              |
| --------------------  ----------------------  -----------------------------  -------------------------------------------------------------------------- |
| `autopilot_run_id`  int (BigAutoField)    PK                           primary key of table                                                     |
| `created_at`        datetime              auto                         see [[base-model]]                                                       |
| `updated_at`        datetime              auto                         see [[base-model]]                                                       |
| `idea_id`           ForeignKey            NOT NULL                     The idea this run worked on; deleting the idea cascades to its run logs. |
| `session_name`      varchar(120)          default '', NOT NULL         Name of the pi session used for this run (display + lookup in the UI).   |
| `status`            varchar(16)           default 'running', NOT NULL  Run state: starts `running`, finalized to the outcome at the end.        |
| `turns_run`         PositiveIntegerField  default 0, NOT NULL          How many agent turns the run consumed.                                   |
| `events`            json                  default [], NOT NULL         The per-turn event log (JSON list): what happened, in order.             |
| `outcome`           text                  default '', NOT NULL         Terminal outcome text: the final summary of the run.                     |
| `error`             text                  default '', NOT NULL         Error text if the run failed; empty on success.                          |
| `started_at`        datetime              NOT NULL                     When the run started (set automatically at creation).                    |
| `finished_at`       datetime              -                            When the run finished; null while running.                               |

**Related tables:** [[idea]] (the idea worked).

**Notes:** The in-memory `AutopilotRun` (bridge `autopilot.py`) is the live view of the current run; this record is the durable log the web UI lists and reviews.
