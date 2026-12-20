"""DB-backed glue for the workflow engine.

Bridges the pure ``WorkflowEngine`` (workflow_engine.py) to the pvrd DB + pi
bridge:

- ``DbWorkflowStore``: production ``WorkflowStore`` over Django ORM — reads the
  next runnable queue item, persists status/step-pointer/session.
- ``RequestsBridgeWithLock``: a ``Bridge`` that also creates/prompts/closes real
  bridge sessions (per-item isolation).
- Worker lifecycle helpers wired to the engine singleton.

All pure logic lives in workflow_engine.py; Django ORM access is here.
"""

from __future__ import annotations

import os

import requests

from .models import idea_plan_step, idea_workflow, pickup_queue_item


def _item_to_dict(item: pickup_queue_item) -> dict:
    """Serialize a queue item + its workflow/idea for the engine."""
    steps = []
    if item.workflow_id:
        wf_steps = list(idea_workflow_step_for(item))
    else:
        wf_steps = list(default_workflow_steps())
    ordered = sorted(wf_steps, key=lambda s: (s.order, s.pk))
    steps = [
        {
            "id": s.pk,
            "order": s.order,
            "name": s.name,
            "stage_key": s.stage_key or "",
            "prompt_template": s.prompt_template or "",
        }
        for s in ordered
    ]
    idea_obj = item.idea
    # Per-workflow edit-lock → the running model session is READ-ONLY: it may
    # prompt/respond/research + emit NEEDS_INPUT questions and plan output, but
    # cannot edit files or mutate the project (#25).
    wf_edit_lock = (
        bool(getattr(item.workflow, "edit_lock", False)) if item.workflow else False
    )
    return {
        "id": item.pk,
        "status": item.status,
        "session_id": item.session_id or "",
        "current_step_order": int(item.current_step_order),
        "last_completed_step": item.last_completed_step or "",
        "notes": item.notes or "",
        "waiting_input_questions": item.waiting_input_questions or "",
        "retries_on_current_step": int(item.retries_on_current_step),
        "turns_run": int(item.turns_run),
        "lm_model": item.lm_model or "",
        "workflow": {
            "id": item.workflow_id,
            "name": getattr(item.workflow, "name", "") if item.workflow else "",
            "lm_model": getattr(item.workflow, "lm_model", "") if item.workflow else "",
            "edit_lock": wf_edit_lock,
            "steps": steps,
        },
        "idea": {
            "id": idea_obj.pk,
            "title": idea_obj.title or "",
            "body": idea_obj.body or "",
            "research_notes": idea_obj.research_notes or "",
            "status": idea_obj.status,
        },
    }


def idea_workflow_step_for(item: pickup_queue_item):
    return item.workflow.steps.all()


def default_workflow_steps():
    wf = idea_workflow.objects.filter(is_default=True).first()
    if not wf:
        return []
    return list(wf.steps.all())


class DbWorkflowStore:
    """Production ``WorkflowStore`` over Django ORM."""

    def next_runnable_item(self) -> dict | None:
        # Read-only peek: FIFO by created_at; skip waiting_input + running (#7).
        item = (
            pickup_queue_item.objects.filter(status__in=["queued"])
            .order_by("created_at", "pickup_queue_item_id")
            .first()
        )
        return _item_to_dict(item) if item else None

    def claim_next_runnable_item(self) -> dict | None:
        """Atomically claim the next queued item as *running*.

        Uses ``select_for_update`` inside a transaction so that even with two
        worker processes (e.g. runserver reloader parent + child) exactly one
        claims each queue item — the real single-worker lockout at the queue
        level, complementing the bridge LM lock. Claimed items are skipped by
        every other claim because status is flipped to ``running`` immediately.
        """
        from django.db import transaction

        with transaction.atomic():
            item = (
                pickup_queue_item.objects.select_for_update()
                .filter(status="queued")
                .order_by("created_at", "pickup_queue_item_id")
                .first()
            )
            if item is None:
                return None
            # Claim before the (long, lock-gated) prompt so no second worker
            # can select this same item and start a concurrent LM generation.
            item.status = "running"
            item.save(update_fields=["status"])
        return _item_to_dict(item)

    def get_item(self, item_id: int) -> dict | None:
        try:
            item = pickup_queue_item.objects.get(pk=item_id)
        except pickup_queue_item.DoesNotExist:
            return None
        return _item_to_dict(item)

    def set_status(
        self,
        item_id: int,
        status: str,
        notes: str = "",
        questions: str = "",
    ) -> None:
        item = pickup_queue_item.objects.get(pk=item_id)
        item.status = status
        if notes:
            item.notes = notes[:2000]
        if questions:
            item.waiting_input_questions = questions[:4000]
        else:
            # Do not wipe stored questions unless explicitly empty is intended.
            pass
        item.save(update_fields=["status", "notes"])

    def advance_step(self, item_id: int, step_key: str) -> None:
        item = pickup_queue_item.objects.get(pk=item_id)
        item.current_step_order += 1
        if step_key:
            item.last_completed_step = step_key[:200]
        item.turns_run += 1
        # Reset retry budget on a successful advance.
        item.retries_on_current_step = 0
        item.save(
            update_fields=[
                "current_step_order",
                "last_completed_step",
                "turns_run",
                "retries_on_current_step",
            ]
        )

    def bump_retry(self, item_id: int) -> int:
        item = pickup_queue_item.objects.get(pk=item_id)
        item.retries_on_current_step += 1
        item.save(update_fields=["retries_on_current_step"])
        return int(item.retries_on_current_step)

    def set_session(self, item_id: int, session_id: str) -> None:
        """Persist the per-item bridge session so a restart can reuse it."""
        item = pickup_queue_item.objects.get(pk=item_id)
        item.session_id = session_id[:200]
        item.save(update_fields=["session_id"])

    def append_chat(self, item_id: int, role: str, content: str) -> None:
        """Save one chat turn to the idea's durable message store (#22/23)."""
        # Bare name resolves to the module-level helper (not this method).
        append_chat(item_id, role, content)

    def append_questions(
        self, item_id: int, questions_text: str, note_fallback: str = ""
    ) -> None:
        """Persist each NEEDS_INPUT question as its OWN root idea_message (#26)."""
        # Bare name resolves to the module-level helper (not this method).
        append_questions(item_id, questions_text or note_fallback)


class RequestsBridgeWithLock:
    """Production ``Bridge`` over the real pi bridge HTTP API."""

    def create_session(self, model: str | None = None, read_only: bool = False) -> str:
        """Create a bridge session; `read_only=True` spawns pi with mutating
        built-in tools excluded + a READ-ONLY system prompt (#25 locked workflow)."""
        url = _bridge_url()
        body: dict = {"model": model} if model else {}
        if read_only:
            body["readOnly"] = True
        r = requests.post(f"{url}/api/sessions", json=body, timeout=(5, 30))
        r.raise_for_status()
        return r.json()["session"]["id"]

    def prompt(self, session_id: str, message: str) -> dict:
        url = _bridge_url()
        timeout = float(os.getenv("PI_WORKFLOW_PROMPT_TIMEOUT", "900"))
        try:
            r = requests.post(
                f"{url}/api/sessions/{session_id}/prompt",
                json={"message": message},
                timeout=(5, timeout),
            )
        except requests.RequestException as exc:
            raise BridgeUnreachable(str(exc)) from None
        try:
            body = r.json()
        except ValueError:
            return {"ok": False, "error": f"non-json: {r.text[:200]}"}
        if r.status_code == 423:
            return {"ok": False, "locked": True, **body}
        if r.status_code >= 400:
            err = body.get("error") or (body.get("detail") or "")
            return {"ok": False, "error": str(err)[:500], **body}
        return {"ok": True, **body}

    def close(self, session_id: str) -> None:
        url = _bridge_url()
        try:
            requests.delete(f"{url}/api/sessions/{session_id}", timeout=(5, 15))
        except requests.RequestException:
            pass

    def clear_running_claim(self, item_id: int) -> None:
        """Re-queue a stuck 'running' item (idempotent resume on restart)."""
        try:
            item = pickup_queue_item.objects.get(pk=item_id)
        except pickup_queue_item.DoesNotExist:
            return
        if item.status == "running":
            item.status = "queued"
            item.save(update_fields=["status"])

    def requeue_stuck_running(self) -> int:
        """Re-queue EVERY item stuck in 'running' (crash/restart recovery).

        Returns how many items were reset. Called by the worker at startup so a
        previous process that died mid-prompt doesn't leave items permanently
        parked as running."""
        updated = pickup_queue_item.objects.filter(status="running").update(
            status="queued"
        )
        return int(updated)


class BridgeUnreachable(Exception):
    """Bridge process not running / network error (engine treats as unavailable)."""


def _bridge_url() -> str:
    return os.getenv("PI_BRIDGE_URL", "http://127.0.0.1:8080").rstrip("/")


# ---------------------------------------------------------------------------
# Answer/resume + enqueue helpers (DB-side)
# ---------------------------------------------------------------------------


def get_item_session(item_id: int) -> str:
    """Return the item's persisted bridge-session id ('' if none yet)."""
    return pickup_queue_item.objects.get(pk=item_id).session_id or ""


def build_idea_context(item_or_idea, qa_only=False) -> str:
    """Full idea context bundle (#26): title + body + research notes + plan steps
    + every saved Q&A message. Forwarded to the pi agent whenever it asks/answers
    so its questions never contradict earlier clarifications."""
    from .models import idea, idea_message  # lazy imports keep module load light

    if isinstance(item_or_idea, int):
        idea_obj = idea.objects.get(pk=item_or_idea)  # arg is the IDEA pk (#26)
    else:
        idea_obj = item_or_idea.idea if hasattr(item_or_idea, "idea") else item_or_idea
    parts = []
    title = (idea_obj.title or "").strip()
    body = (idea_obj.body or "").strip()
    research = getattr(idea_obj, "research_notes", None) or ""
    if not qa_only:
        if title:
            parts.append(f"Idea title: {title}")
        if body:
            parts.append(f"Idea body:\n{body[:2000]}")
        if research.strip():
            parts.append(f"Research notes (so far):\n{research.strip()[:1500]}")
    plan = list(idea_plan_step.objects.filter(idea=idea_obj).order_by("order", "pk"))
    if plan and not qa_only:
        steps_txt = "; ".join(
            f"{s.title} ({s.status})"
            + (f": {s.description[:120]}" if s.description else "")
            for s in plan
        )
        parts.append(f"Plan: {steps_txt}")
    msgs = list(idea_message.objects.filter(idea=idea_obj).order_by("created_at", "pk"))
    if msgs:
        qa = "\n".join(
            f"{m.role}: {m.content[:400]}" for m in msgs[-12:]
        )  # last 12 turns to stay bounded
        parts.append(f"Prior Q&A:\n{qa}")
    return "\n\n".join(parts)


def append_chat(
    item_or_idea,
    role: str,
    content: str,
    parent_id: int | None = None,
) -> None:
    """Persist one chat turn to the idea's durable message store (#22/23).

    `role` ∈ {user, agent} (system reserved for internal notes). This is THE
    per-idea conversation record — survives bridge-session GC so a cleaned-up
    workflow session never loses its history. Content capped at 4000 chars.
    When ``parent_id`` is set (#26) the message links under that question root,
    keeping answers/follow-ups in their own thread."""
    from .models import idea_message  # lazy to avoid full model import at load

    if not content.strip():
        return
    if isinstance(item_or_idea, int):
        idea = pickup_queue_item.objects.get(pk=item_or_idea).idea
    else:
        idea = item_or_idea.idea if hasattr(item_or_idea, "idea") else item_or_idea
    parent_obj = None
    if parent_id is not None:
        try:
            parent_obj = idea_message.objects.get(pk=parent_id)
        except idea_message.DoesNotExist:
            parent_obj = None
    idea_message.objects.create(
        idea=idea, role=role[:16], content=content[:4000], parent=parent_obj
    )


def append_questions(item_or_idea, questions_text: str) -> None:
    """Persist each NEEDS_INPUT question as its OWN root idea_message (#26).

    Splits the multi-question blob on newlines and saves every line that reads
    like a question (contains ``?``) as an independent thread ROOT, so Clarification
    renders them as individually-answerable mini-chats with follow-ups nested under
    each. Non-question preamble lines are skipped (not persisted)."""
    if not questions_text.strip():
        return
    for line in [l.strip() for l in questions_text.split("\n")]:
        if "?" in line:
            append_chat(item_or_idea, "agent", line)


def answer_item(item_id: int, answer_text: str, question_id: int | None = None) -> dict:
    """User answers a parked item → resume it (+ append to idea chat).

    When ``question_id`` is given (#26), the user's reply links UNDER that
    specific question message (parent=self-FK) so Clarification keeps each
    answer + follow-up nested under its own thread root."""

    item = pickup_queue_item.objects.get(pk=item_id)
    if not answer_text.strip():
        raise ValueError("answer must be non-empty")
    append_chat(item, "user", answer_text, parent_id=question_id)
    item.status = "queued"
    item.waiting_input_questions = ""
    item.retries_on_current_step = 0
    item.save(
        update_fields=["status", "waiting_input_questions", "retries_on_current_step"]
    )
    return _item_to_dict(item)


def enqueue_item(
    idea_id: int,
    workflow_id: int | None = None,
    lm_model: str = "",
) -> dict:
    """Create a queue item for an idea (idempotent per idea).

    ``lm_model`` overrides the LM Studio model for this run; empty inherits
    from the chosen workflow's ``lm_model`` at enqueue time."""
    existing_active = (
        pickup_queue_item.objects.filter(idea_id=idea_id)
        .exclude(status__in=["done", "cancelled"])
        .first()
    )
    if existing_active is not None:
        raise ValueError(f"Idea {idea_id} already queued/running")
    wf_model = ""
    if workflow_id:
        try:
            wf = idea_workflow.objects.get(pk=workflow_id)
            wf_model = wf.lm_model or ""
        except idea_workflow.DoesNotExist:
            pass
    else:
        default_wf = idea_workflow.objects.filter(is_default=True).first()
        if default_wf:
            wf_model = default_wf.lm_model or ""
    # Per-run override wins over the workflow-level default.
    if lm_model.strip():
        wf_model = lm_model.strip()
    item = pickup_queue_item.objects.create(
        idea_id=idea_id,
        workflow_id=workflow_id,
        status="queued",
        current_step_order=0,
        lm_model=wf_model,
    )
    return _item_to_dict(item)


def cancel_item(item_id: int) -> dict:
    """Cancel a queued/parked item."""
    item = pickup_queue_item.objects.get(pk=item_id)
    if item.status not in ("done", "cancelled"):
        item.status = "cancelled"
        item.save(update_fields=["status"])
    return _item_to_dict(item)


def list_items() -> list[dict]:
    rows = list(pickup_queue_item.objects.order_by("-created_at")[:200])
    out = []
    for r in rows:
        d = _item_to_dict(r)
        idea_obj = r.idea
        total = idea_plan_step.objects.filter(idea=r.idea_id).count()
        done = idea_plan_step.objects.filter(idea=r.idea_id, status="done").count()
        d["progress"] = {"done": done, "total": total}
        d["idea_title"] = idea_obj.title or ""
        out.append(d)
    return out
