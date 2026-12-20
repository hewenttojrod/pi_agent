"""Ninja API for the idea workflow engine — workflows CRUD + scheduler + queue.

Replaces the old ``autopilot/*`` surface (decision #7). The browser talks to
these endpoints via the Django proxy; they do NOT touch the pi bridge directly
(only the worker does, through the lock-gated store/bridge).

Endpoints:
- Workflow management:  GET/POST /workflows · GET/PATCH/DELETE /workflows/{id}
                        POST /workflows/{id}/steps · PATCH/DELETE .../steps/{step}
- Scheduler:            GET /scheduler (worker state) · POST /scheduler/start
- Queue:                POST /enqueue-workflow-item {idea_id, workflow_id?}
                        GET /workflow-items · GET /workflow-items/{id}
                        POST /workflow-items/{id}/answer {answer}
                        POST /workflow-items/{id}/cancel
"""

import logging

from django.db.models import Max
from ninja import Router, Schema

from ..models import idea_plan_step, idea_workflow, pickup_queue_item
from ..models import idea_workflow_step as iws_model

log = logging.getLogger(__name__)

router = Router(tags=["pi_agent_workflows"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------


class WorkflowStepCreate(Schema):
    name: str
    prompt_template: str
    order: int | None = None
    stage_key: str = ""
    tool_whitelist: str = ""


class WorkflowStepPatch(Schema):
    name: str | None = None
    prompt_template: str | None = None
    order: int | None = None
    stage_key: str | None = None
    tool_whitelist: str | None = None


class WorkflowCreate(Schema):
    name: str
    description: str = ""
    is_default: bool = False
    edit_lock: bool = False  # starts unlocked; toggle per workflow (#25)
    lm_model: str = ""
    steps: list[WorkflowStepCreate]


class WorkflowPatch(Schema):
    name: str | None = None
    description: str | None = None
    is_default: bool | None = None
    edit_lock: bool | None = None  # per-workflow edit-lock toggle (#25)
    lm_model: str | None = None


class EnqueueItemPayload(Schema):
    idea_id: int
    workflow_id: int | None = None
    lm_model: str = ""  # per-run override (empty = inherit from the workflow)


class AnswerPayload(Schema):
    answer: str
    question_id: int | None = None  # link this answer under a specific Q (#26)


class ChatSendPayload(Schema):
    message: str  # user's chat line, forwarded to the idea's workflow session


class QuestionAnswerPayload(Schema):
    content: str  # answer / follow-up under a specific question thread (#26)


RESPONSES = {200: dict, 400: dict, 404: dict, 422: dict}


# ---------------------------------------------------------------------------
# Serializers
# ---------------------------------------------------------------------------


def _step_out(s) -> dict:
    return {
        "workflow_step_id": s.pk,
        "order": s.order,
        "name": s.name,
        "stage_key": s.stage_key or "",
        "prompt_template": s.prompt_template or "",
        "tool_whitelist": s.tool_whitelist or "",
    }


def _workflow_out(w) -> dict:
    return {
        "workflow_id": w.pk,
        "name": w.name,
        "description": w.description or "",
        "is_default": w.is_default,
        "edit_lock": bool(w.edit_lock),
        "lm_model": w.lm_model or "",
        "steps": [
            _step_out(s) for s in w.steps.order_by("order", "idea_workflow_step_id")
        ],
    }


def _item_out(item: pickup_queue_item) -> dict:
    from ..workflow_db import _item_to_dict as wdb_item

    d = wdb_item(item)
    idea_obj = item.idea
    total = idea_plan_step.objects.filter(idea=item.idea_id).count()
    done = idea_plan_step.objects.filter(idea=item.idea_id, status="done").count()
    return {
        "workflow_item_id": item.pk,
        "idea_id": item.idea_id,
        "idea_title": idea_obj.title or "",
        "status": d["status"],
        "current_step_order": d["current_step_order"],
        "last_completed_step": d["last_completed_step"] or "",
        "session_id": d["session_id"] or "",
        "notes": d.get("notes") or "",
        "waiting_input_questions": d["waiting_input_questions"] or "",
        "retries_on_current_step": d["retries_on_current_step"],
        "lm_model": d.get("lm_model") or "",
        "turns_run": item.turns_run,
        "workflow_id": d["workflow"]["id"],
        "workflow_name": d["workflow"]["name"] or "",
        "progress": {"done": done, "total": total},
    }


# ---------------------------------------------------------------------------
# Workflow management (goal 2 — centralized CRUD)
# ---------------------------------------------------------------------------


@router.get("workflows", response=list[dict], summary="List workflows (+ steps)")
def list_workflows(request):
    return [_workflow_out(w) for w in idea_workflow.objects.all()]


@router.post(
    "workflows",
    response=dict,
    summary="Create a workflow (with optional initial steps)",
)
def create_workflow(request, payload: WorkflowCreate):
    name = (payload.name or "").strip()
    if not name:
        return {"ok": False, "error": "name required"}
    wf = idea_workflow.objects.create(
        name=name[:200],
        description=(payload.description or "")[:1000],
        is_default=bool(payload.is_default),
        edit_lock=bool(getattr(payload, "edit_lock", False)),
        lm_model=(getattr(payload, "lm_model", None) or "")[:200]
        if getattr(payload, "lm_model", None)
        else "",
    )
    for idx, s in enumerate(getattr(payload, "steps", None) or []):
        st_name = (s.name or "").strip()
        if not st_name:
            continue
        iws_model.objects.create(
            workflow=wf,
            name=st_name[:200],
            prompt_template=s.prompt_template,
            order=(s.order if s.order is not None else idx + 1),
            stage_key=(s.stage_key or "")[:64],
            tool_whitelist=(s.tool_whitelist or ""),
        )
    return _workflow_out(wf)


@router.get("workflows/{w_id}", response=dict, summary="Read one workflow + steps")
def get_workflow(request, w_id: int):
    try:
        w = idea_workflow.objects.get(pk=w_id)
    except idea_workflow.DoesNotExist:
        return {"ok": False, "error": "not_found"}
    return _workflow_out(w)


@router.patch("workflows/{w_id}", response=dict, summary="Update a workflow")
def update_workflow(request, w_id: int, payload: WorkflowPatch):
    try:
        w = idea_workflow.objects.get(pk=w_id)
    except idea_workflow.DoesNotExist:
        return {"ok": False, "error": "not_found"}
    # edit_lock only manages the RUNNING MODEL's behavior (#25): items under a
    # locked workflow spawn read-only sessions. It never gates template editing.
    if payload.name is not None and (payload.name or "").strip():
        w.name = payload.name.strip()[:200]
    if payload.description is not None:
        w.description = payload.description[:1000]
    if getattr(payload, "lm_model", None) is not None:
        w.lm_model = (payload.lm_model or "")[:200]
    if payload.is_default is not None:
        idea_workflow.objects.filter(is_default=True).exclude(pk=w.pk).update(
            is_default=False
        )
        w.is_default = bool(payload.is_default)
    if getattr(payload, "edit_lock", None) is not None:
        w.edit_lock = bool(payload.edit_lock)
    w.save()
    return _workflow_out(w)


@router.delete("workflows/{w_id}", response=dict, summary="Delete a workflow")
def delete_workflow(request, w_id: int):
    try:
        w = idea_workflow.objects.get(pk=w_id)
    except idea_workflow.DoesNotExist:
        return {"ok": False, "error": "not_found"}
    # Items referencing it fall back to the default workflow (FK SET_NULL).
    w.delete()
    return {"ok": True}


@router.post(
    "workflows/{w_id}/steps",
    response=dict,
    summary="Add a step to a workflow",
)
def add_workflow_step(request, w_id: int, payload: WorkflowStepCreate):
    try:
        w = idea_workflow.objects.get(pk=w_id)
    except idea_workflow.DoesNotExist:
        return {"ok": False, "error": "not_found"}
    name = (payload.name or "").strip()
    if not name:
        return {"ok": False, "error": "name required"}
    max_order = w.steps.aggregate(m=Max("order"))["m"] or 0
    iws_model.objects.create(
        workflow=w,
        name=name[:200],
        prompt_template=payload.prompt_template,
        order=(payload.order if payload.order is not None else max_order + 1),
        stage_key=(payload.stage_key or "")[:64],
        tool_whitelist=(payload.tool_whitelist or ""),
    )
    return _workflow_out(w)


@router.patch(
    "workflows/{w_id}/steps/{step_id}",
    response=dict,
    summary="Update a workflow step",
)
def update_workflow_step(request, w_id: int, step_id: int, payload: WorkflowStepPatch):
    try:
        s = iws_model.objects.get(pk=step_id, workflow_id=w_id)
    except iws_model.DoesNotExist:
        return {"ok": False, "error": "not_found"}
    if payload.name is not None and (payload.name or "").strip():
        s.name = payload.name.strip()[:200]
    if payload.prompt_template is not None:
        s.prompt_template = payload.prompt_template
    if payload.order is not None:
        s.order = payload.order
    if payload.stage_key is not None:
        s.stage_key = (payload.stage_key or "")[:64]
    if payload.tool_whitelist is not None:
        s.tool_whitelist = payload.tool_whitelist or ""
    s.save()
    return _workflow_out(s.workflow)


@router.delete(
    "workflows/{w_id}/steps/{step_id}",
    response=dict,
    summary="Delete a workflow step",
)
def delete_workflow_step(request, w_id: int, step_id: int):
    try:
        s = iws_model.objects.get(pk=step_id, workflow_id=w_id)
    except iws_model.DoesNotExist:
        return {"ok": False, "error": "not_found"}
    wf = s.workflow
    s.delete()
    # Re-sequence remaining steps.
    for idx, st in enumerate(wf.steps.order_by("order", "idea_workflow_step_id")):
        if st.order != idx + 1:
            st.order = idx + 1
            st.save(update_fields=["order"])
    return _workflow_out(wf)


# ---------------------------------------------------------------------------
# Scheduler (worker lifecycle)
# ---------------------------------------------------------------------------


@router.get("scheduler", response=dict, summary="Worker state")
def scheduler_status(request):
    from ..workflow_engine import worker_status

    st = worker_status()
    items = [
        _item_out(i) for i in pickup_queue_item.objects.order_by("-created_at")[:200]
    ]
    return {
        **st,
        "items": items,
        "queued_count": len([i for i in items if i["status"] == "queued"]),
        "waiting_input_count": len(
            [i for i in items if i["status"] == "waiting_input"]
        ),
    }


@router.post("scheduler/start", response=dict, summary="Restart the worker loop")
def scheduler_start(request):
    from ..workflow_engine import ensure_worker_running

    return ensure_worker_running()


# ---------------------------------------------------------------------------
# Queue (workflow-items)
# ---------------------------------------------------------------------------


@router.post(
    "enqueue-workflow-item",
    response=dict,
    summary="Enqueue an idea with a chosen workflow",
)
def enqueue_item(request, payload: EnqueueItemPayload):
    from ..workflow_db import enqueue_item as db_enqueue

    try:
        item = db_enqueue(
            payload.idea_id,
            payload.workflow_id,
            lm_model=(getattr(payload, "lm_model", None) or ""),
        )
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    # Ensure the worker is running so queued work starts draining.
    _kick_worker()
    return {"ok": True, "item_id": item["id"], "started": True}


@router.get("workflow-items", response=list[dict], summary="List queue items")
def list_items(request):
    rows = list(pickup_queue_item.objects.order_by("-created_at")[:200])
    return [_item_out(r) for r in rows]


@router.get("workflow-items/{i_id}", response=dict, summary="One queue item")
def get_workflow_item(request, i_id: int):
    try:
        item = pickup_queue_item.objects.get(pk=i_id)
    except pickup_queue_item.DoesNotExist:
        return {"ok": False, "error": "not_found"}
    return _item_out(item)


@router.post(
    "workflow-items/{i_id}/answer",
    response=dict,
    summary="User answers a parked item → resume it",
)
def answer_workflow_item(request, i_id: int, payload: AnswerPayload):
    from ..workflow_db import answer_item as db_answer

    try:
        db_answer(
            i_id,
            payload.answer or "",
            question_id=payload.question_id
            if getattr(payload, "question_id", None)
            else None,
        )
    except ValueError as exc:
        return {"ok": False, "error": str(exc)}
    _kick_worker()
    return {"ok": True, "item_id": i_id}


@router.post(
    "workflow-items/{i_id}/chat-send",
    response=dict,
    summary="Send one chat line to the idea's workflow session (persisted)",
)
def send_chat(request, i_id: int, payload: ChatSendPayload):
    """Persist a user chat turn + forward it into the item's bridge session,
    then save the assistant reply. Chats are durable per idea (#22/23) — they
    live in ``idea_message`` and survive bridge-session GC."""
    from ..workflow_db import (
        RequestsBridgeWithLock,
        build_idea_context,
        get_item_session,
    )
    from ..workflow_db import (
        append_chat as db_append,
    )
    from ..workflow_engine import extract_text as _extract

    if not payload.message.strip():
        return {"ok": False, "error": "message must be non-empty"}
    try:
        item = pickup_queue_item.objects.get(pk=i_id)
    except pickup_queue_item.DoesNotExist:
        return {"ok": False, "error": "not_found"}

    db_append(item, "user", payload.message)
    sid = get_item_session(i_id)
    if not sid:
        return {"ok": True, "session_id": None, "persisted": True}
    # Give the agent full idea context (#26) so chat answers never contradict
    # earlier clarifications — body + plan steps + all prior Q&A.
    ctx = build_idea_context(item)
    forwarded = payload.message + (f"\n\n[IDEA CONTEXT]\n{ctx}" if ctx else "")
    try:
        result = RequestsBridgeWithLock().prompt(sid, forwarded)
    except Exception as exc:  # noqa: BLE001 — non-fatal; user msg already saved
        db_append(item, "agent", f"[bridge error] {exc}")
        return {"ok": False, "error": str(exc)[:300], "persisted": True}

    text = _extract(result)
    if result.get("ok") and text:
        db_append(item, "agent", text)
    return {"ok": bool(result.get("ok")), **result}


@router.post(
    "workflow-items/{i_id}/cancel",
    response=dict,
    summary="Cancel a queued/parked item",
)
def cancel_workflow_item(request, i_id: int):
    from ..workflow_db import cancel_item as db_cancel

    try:
        db_cancel(i_id)
    except pickup_queue_item.DoesNotExist:
        return {"ok": False, "error": "not_found"}
    return {"ok": True, "item_id": i_id}


@router.post(
    "ideas/{idea_id}/questions/{q_msg_id}/answer",
    response=dict,
    summary="Answer/follow-up under one specific question thread (#26)",
)
def answer_question(
    request, idea_id: int, q_msg_id: int, payload: QuestionAnswerPayload
):
    """User answers ONE parked question (or adds a follow-up under it). Links the
    reply to that message via ``parent`` so Clarification nests each answer under
    its own thread; resumes the idea's waiting workflow item with full context."""
    from ..models import idea, idea_message  # lazy — keep api module load light
    from ..workflow_db import append_chat as db_append

    if not payload.content.strip():
        return {"ok": False, "error": "content must be non-empty"}
    try:
        idea_obj = idea.objects.get(pk=idea_id)
        q_msg = idea_message.objects.get(idea=idea_obj, pk=q_msg_id)
    except (idea.DoesNotExist, idea_message.DoesNotExist):
        return {"ok": False, "error": "not_found"}

    # Resume the idea's waiting workflow item if one exists → agent continues.
    from ..workflow_db import answer_item as db_answer

    qitem = (
        pickup_queue_item.objects.filter(idea=idea_obj, status="waiting_input")
        .order_by("-pk")
        .first()
    )
    resumed = False
    if qitem:
        try:
            # answer_item persists the user reply UNDER this question thread (via
            # parent_id) AND requeues — no separate pre-append needed.
            db_answer(
                qitem.pk, payload.content.strip(), question_id=q_msg.idea_message_id
            )
            resumed = True
        except ValueError as exc:
            return {"ok": False, "error": str(exc)[:300], "persisted": True}
    else:
        # No workflow item waiting → persist-only under the thread (durable).
        db_append(
            idea_obj,
            "user",
            payload.content.strip(),
            parent_id=q_msg.idea_message_id,
        )
    if resumed:
        _kick_worker()
    return {"ok": True, "idea_id": idea_id, "resumed": resumed}


def _kick_worker() -> None:
    """Best-effort worker kick; never fail the request if it can't start."""
    from ..workflow_engine import ensure_worker_running

    try:
        ensure_worker_running()
    except Exception as exc:  # noqa: BLE001 — worker unavailable is non-fatal
        log.warning("workflow worker not running after enqueue/answer: %s", exc)
