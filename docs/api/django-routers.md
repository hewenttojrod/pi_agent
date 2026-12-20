---
type: api-doc
module: pi_agent
status: stable
location: server/api/ (ideas_api.py, pi_agent_api.py, workflow_api.py)
last-verified: 2026-11-01
---

# Django API: router notes

The browser never talks to the pi bridge directly. Django is the single auth-consistent
surface, and all three routers share one Ninja instance mounted at `/api/pi_agent/`.
The machine-readable request/response shapes live in the OpenAPI hub
(`/api-docs/pi_agent/`). This doc adds the _why_: what each endpoint does and what it
triggers. All paths below are relative to `/api/pi_agent/`.

| Router             Tag                   Owns                                                                        |
| -------------------  ----------------------  ----------------------------------------------------------------------- |
| `pi_agent_api.py`  `pi_agent`            Bridge proxy (sessions, prompts, events, dialogs, export) + autopilot       |
| `ideas_api.py`     `pi_agent_ideas`      Idea scratch pad + workspace (messages, plan, progress)                     |
| `workflow_api.py`  `pi_agent_workflows`  Workflow templates, scheduler, queue items                                  |

## `pi_agent`: bridge proxy + autopilot

Thin pass-through: each endpoint forwards to the bridge and surfaces the bridge's own
status codes (423 = generation refused, the LM Studio lock is held). Autopilot endpoints
talk to the Python service instead; the bridge's `/api/autopilot` is deprecated.

| Method  Path                       What it does                       Triggers / notes                                                                                              |
| --------  ---------------------------  -----------------------------------  ------------------------------------------------------------------------------------------------------- |
| GET     `health`                   Bridge liveness probe              Forwards to bridge `/health`                                                                                  |
| GET     `lock`                     LM Studio run-lock status          Arbitration gate reads this before model switches                                                             |
| GET     `models`                   Available model list               Bridge falls back to LM Studio directly, so it works with no ready session                                    |
| GET     `visibility`               Aggregate harness state            Sessions, lock, LM Studio, bg tasks, pi-sync, loop police, comparisons                                        |
| GET     `capabilities`             Capabilities manifest              Endpoints + panels + tooling inventory; drives the dashboard with no hard-coding                              |
| GET     `panels/{panel_id}`        One panel's data                   Lets the client poll panels independently; unknown id → 404 + validPanels                                     |
| GET     `sessions`                 List bridge sessions               none                                                                                                          |
| POST    `sessions`                 Create a session                   Boots a pi RPC child process; fields: name, cwd, model, provider, read_only                                   |
| GET     `sessions/{id}`            Session info                       none                                                                                                          |
| DELETE  `sessions/{id}`            Stop and remove a session          Kills the whole pi process group, then reaps it                                                               |
| GET     `sessions/{id}/history`    Render-ready history               Read from the persisted session JSONL                                                                         |
| POST    `sessions/{id}/prompt`     Send a prompt                      Generation-gated on the LM lock; returns a non-blocking ack, stream via events                                |
| POST    `sessions/{id}/resume`     Resume a stopped session           Bridge re-spawns pi with the stored conversation                                                              |
| GET     `sessions/{id}/export`     Export session as `.html`          Downloadable attachment; bridge runs export_html                                                              |
| POST    `sessions/{id}/command`    Raw RPC command                    `set_model`, `compact`, `abort`, `get_state`, …                                                               |
| POST    `sessions/{id}/ui`         Answer a pending extension dialog  Approve/decline, select, or input; unblocks the agent                                                         |
| GET     `sessions/{id}/events`     Event stream (SSE)                 `since` query resumes from a sequence number                                                                  |
| GET     `autopilot/status`         Autopilot state                    Runs + queue, from the `autopilot_db` service singleton                                                       |
| POST    `autopilot/enqueue`        Run one idea to completion         Starts a worker thread; logs the run durably; accepts `max_iterations`, `stop_at` (tz-aware ISO 8601)         |
| POST    `autopilot/cancel`         Cancel a queued/running idea       none                                                                                                          |
| POST    `autopilot/reset`          Reset the service                  Clears runs and queue                                                                                         |
| POST    `autopilot/set_enabled`    Enable/disable the loop            Same singleton as `status`, so the toggle is visible there                                                    |
| GET     `autopilot/runs`           Durable session logs               Most recent first; `limit` (default 50)                                                                       |
| GET     `autopilot/runs/{run_id}`  One session log                    Full event log for the run                                                                                    |

## `ideas`: scratch pad + workspace

CRUD over the idea and its three sub-entities (the clarification chat, the plan, and
derived progress). The harness's `ideas` tool uses the same endpoints with
`source: "pi_harness"`.

| Method  Path                      What it does                 Triggers / notes                                                                      |
| --------  --------------------------  -----------------------------  ------------------------------------------------------------------------------- |
| GET     `ideas`                   List ideas                   Newest first                                                                          |
| POST    `ideas`                   Save an idea                 `body` required; `source` validated, defaults to `web_ui`                             |
| GET     `ideas/{id}`              Read one idea                none                                                                                  |
| PATCH   `ideas/{id}`              Partial update               At least one of: title, body, status, work_item, context_json, research_notes         |
| DELETE  `ideas/{id}`              Delete an idea               none                                                                                  |
| GET     `ideas/{id}/detail`       Composite read               Idea + messages + plan + progress in one call                                         |
| GET     `ideas/{id}/messages`     List the clarification chat  Ordered by time; `parent_id` nests answers under questions                            |
| POST    `ideas/{id}/messages`     Append a message             Role defaults to `user`; the harness passes `agent`                                   |
| GET     `ideas/{id}/plan`         List plan steps              Ordered; progress is derived from these statuses                                      |
| POST    `ideas/{id}/plan`         Replace the whole plan       Steps are deleted and re-created from the payload                                     |
| POST    `ideas/{id}/plan/append`  Append one step              Order auto-increments                                                                 |
| PATCH   `ideas/{id}/plan/{step}`  Update a step                title, description, status, order                                                     |
| DELETE  `ideas/{id}/plan/{step}`  Delete a step                none                                                                                  |

## `workflows`: engine, scheduler, queue

Workflow templates define the step sequence the engine runs. Queue items are ideas
assigned to a workflow. The worker drains the queue through the lock-gated bridge.

| Method  Path                                 What it does                         Triggers / notes                                                                                                  |
| --------  -------------------------------------  -------------------------------------  ----------------------------------------------------------------------------------------------------------- |
| GET     `workflows`                          List workflows with steps            none                                                                                                              |
| POST    `workflows`                          Create a workflow                    Optional initial steps; `edit_lock` starts false                                                                  |
| GET     `workflows/{w}`                      Read one workflow                    none                                                                                                              |
| PATCH   `workflows/{w}`                      Update a workflow                    name, description, is_default, edit_lock, lm_model                                                                |
| DELETE  `workflows/{w}`                      Delete a workflow                    Items fall back to the default (FK SET_NULL)                                                                      |
| POST    `workflows/{w}/steps`                Add a step                           name + prompt_template required                                                                                   |
| PATCH   `workflows/{w}/steps/{s}`            Update a step                        none                                                                                                              |
| DELETE  `workflows/{w}/steps/{s}`            Delete a step                        Remaining steps re-sequence                                                                                       |
| GET     `scheduler`                          Worker state + recent items          Also returns queued/waiting_input counts                                                                          |
| POST    `scheduler/start`                    (Re)start the worker loop            Best-effort; idempotent                                                                                           |
| POST    `enqueue-workflow-item`              Queue an idea                        Kicks the worker so work starts draining; `workflow_id` optional (default used)                                   |
| GET     `workflow-items`                     List queue items                     Most recent 200                                                                                                   |
| GET     `workflow-items/{i}`                 One queue item                       Includes derived plan progress                                                                                    |
| POST    `workflow-items/{i}/answer`          Answer a parked item                 Resumes a `waiting_input` item, then kicks the worker                                                             |
| POST    `workflow-items/{i}/chat-send`       Chat one line to the item's session  Persisted to `idea_message` first, then forwarded with the full idea context                                      |
| POST    `workflow-items/{i}/cancel`          Cancel a queued/parked item          none                                                                                                              |
| POST    `ideas/{idea}/questions/{q}/answer`  Answer one question thread           Links the reply under that question (`parent`); resumes the idea's waiting item, or persists-only if none         |

**`edit_lock` semantics:** the per-workflow toggle controls only the running model's
behavior. Items under a locked workflow spawn read-only sessions (mutating tools
excluded). It never gates template editing.

**Related:** [[pi-agent-overview]] · [[idea]] · [[idea_workflow]] · [[pickup_queue_item]] · [[autopilot_run]]
