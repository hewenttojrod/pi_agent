"""DB-backed glue for the autopilot service.

Bridges the pure ``AutopilotService`` (autopilot.py) to the pvrd DB + the
pi bridge:

- ``DbIdeaProgressReader``: reads an idea's plan-step progress + builds the
  self-contained work prompt (production ``IdeaProgressReader``).
- ``get_autopilot_service()``: the lazy process-wide ``AutopilotService``
  singleton (one shared pi session + queue).
- ``run_idea_in_thread``: the thread wrapper for the API — creates a
  ``autopilot_run`` row (the durable session log), runs the bounded loop, and
  finalises the row (status / events / finished_at) so the run survives a
  process restart and is inspectable via the API.

The service stays pure (I/O-injected); all Django ORM access lives here.
"""

from __future__ import annotations

import threading
from datetime import UTC, datetime

from .autopilot import AutopilotService, RequestsBridge
from .models import autopilot_run, idea, idea_plan_step


class DbIdeaProgressReader:
    """Production ``IdeaProgressReader``: reads progress + prompt from the DB."""

    def progress(self, idea_id: int) -> dict:
        steps = idea_plan_step.objects.filter(idea_id=idea_id)
        total = steps.count()
        if total == 0:
            return {"done": 0, "total": 0, "status": "not_started"}
        done = steps.filter(status="done").count()
        blocked = steps.filter(status="blocked").count()
        if done == total:
            status = "completed"
        elif blocked > 0:
            status = "stalled"
        else:
            status = "in_progress"
        return {"done": done, "total": total, "status": status}

    def idea_prompt(self, idea_id: int) -> str:
        """Build the self-contained work prompt the pi session runs.

        The bridge session is a fresh pi context; the prompt must carry the
        idea's identity + instructions to use the ``ideas`` tool (which talks
        to the same DB) to read/advance the plan.
        """
        try:
            i = idea.objects.get(pk=idea_id)
            title = i.title or i.body[:60] or f"idea {idea_id}"
        except idea.DoesNotExist:
            title = f"idea {idea_id}"
        return (
            f"Autopilot turn — advance the pi_agent idea (id={idea_id}, title "
            f"{title!r}).\n"
            "Steps (use the `ideas` tool, which reads/writes the shared DB):\n"
            "1. `ideas` action=read idea_id="
            + str(idea_id)
            + " to see the plan + status.\n"
            "2. Do the next pending plan step (or unblock the in_progress one). "
            "Do real work — not just status updates.\n"
            "3. As you complete steps, `ideas` action=step_status to mark them done.\n"
            "4. When ALL steps are done, `ideas` action=mark_ready idea_id="
            + str(idea_id)
            + " (this ends the autopilot run).\n"
            "Stay within this one idea. If genuinely blocked, mark the step "
            "blocked and explain why in a clarification."
        )


_service: AutopilotService | None = None
_service_lock = threading.Lock()


def get_autopilot_service() -> AutopilotService:
    """The process-wide AutopilotService singleton (lazy)."""
    global _service
    if _service is None:
        with _service_lock:
            if _service is None:
                _service = AutopilotService(
                    bridge=RequestsBridge(),
                    progress_reader=DbIdeaProgressReader(),
                )
    return _service


def _now() -> datetime:
    return datetime.now(UTC)


def run_idea_in_thread(
    idea_id: int,
    max_iterations: int | None = None,
    stop_at: str | None = None,
) -> autopilot_run:
    """Run one idea via the service, persisting a durable session-log row.

    Called from a worker thread by the API. Creates an ``autopilot_run`` row
    (status=running), runs the bounded loop, then finalises the row (status /
    events / finished_at) — so the log exists even if the run errors.
    """
    service = get_autopilot_service()
    service.enqueue(idea_id, max_iterations=max_iterations, stop_at=stop_at)

    log = autopilot_run.objects.create(
        idea_id=idea_id,
        status="running",
        session_name=f"autopilot-idea-{idea_id}-{int(_now().timestamp())}",
        started_at=_now(),
        turns_run=0,
        events=[],
    )
    try:
        result = service.run_idea(idea_id)
        d = result.to_dict()
        log.status = d["status"]
        log.turns_run = d["iterations"]
        log.events = d["events"]
        log.outcome = d.get("terminal_reason")
        log.finished_at = _now()
        log.save(
            update_fields=["status", "turns_run", "events", "outcome", "finished_at"]
        )
    except Exception as e:  # noqa: BLE001 — log the failure, never crash the worker
        log.status = "failed"
        log.error = str(e)[:2000]
        log.finished_at = _now()
        log.save(update_fields=["status", "error", "finished_at"])
    return log
