"""Ninja API for the pi_agent idea scratch pad — full CRUD.

CRUD over the `idea` Django model. The browser talks to these endpoints via
the Django proxy (same auth surface as the rest of the API); they do NOT touch
the pi bridge. Endpoints:

- GET    /ideas           list (newest first)
- GET    /ideas/{id}      single read
- POST   /ideas           create
- PATCH  /ideas/{id}      partial update (title/body/status/work_item/context_json)
- DELETE /ideas/{id}      delete

Idea workspace (P4.8c+) — the idea, its saved clarification chat, and its
granular plan are SEPARATE entities; progress is derived from plan steps:

- GET    /ideas/{id}/detail          idea + messages + plan + progress
- GET    /ideas/{id}/messages        list the clarification chat
- POST   /ideas/{id}/messages        append a message
- GET    /ideas/{id}/plan            list plan steps (ordered)
- POST   /ideas/{id}/plan            set (replace) the whole plan
- POST   /ideas/{id}/plan/append     append a single step
- PATCH  /ideas/{id}/plan/{step}     update a step (title/description/status/order)
- DELETE /ideas/{id}/plan/{step}     delete a step

P4.8b (harness `ideas` tool) will use the same endpoints with
`source: "pi_harness"`; P4.8c will set `work_item` when an idea is converted.
"""

from django.db.models import Max
from ninja import Router, Schema
from ninja.errors import HttpError

from ..models import idea, idea_message, idea_plan_step

router = Router(tags=["pi_agent_ideas"])

VALID_ROLES = set(idea_message.role_type.values)
VALID_STEP_STATUSES = set(idea_plan_step.status_type.values)


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------


class IdeaCreate(Schema):
    body: str
    title: str | None = None
    # Optional so the web UI defaults to "web_ui"; the harness will pass
    # "pi_harness" when it later writes ideas itself.
    source: str | None = None


class IdeaPatch(Schema):
    """Partial update — send only the fields to change (at least one).

    `None` = not provided (unchanged). An empty string is a valid value
    (clears `title`/`work_item`); `context_json: {}` clears the context.
    `body`, when provided, must be non-empty.
    """

    title: str | None = None
    body: str | None = None
    status: str | None = None
    work_item: str | None = None
    context_json: dict | None = None
    research_notes: str | None = None


class IdeaOut(Schema):
    idea_id: int
    title: str
    body: str
    status: str
    source: str
    work_item: str
    context_json: dict
    research_notes: str
    created_at: str | None
    updated_at: str | None


class IdeaDelete(Schema):
    ok: bool
    idea_id: int


# -- Idea workspace: messages, plan steps, progress, composite detail -------


class IdeaMessageOut(Schema):
    idea_message_id: int
    role: str
    content: str
    created_at: str | None
    parent_id: int | None = None  # links an answer/follow-up to its question root (#26)


class IdeaMessageCreate(Schema):
    content: str
    # Optional; defaults to "user" (the web UI). The harness passes "agent".
    role: str | None = None


class IdeaPlanStepOut(Schema):
    idea_plan_step_id: int
    order: int
    title: str
    description: str
    status: str


class IdeaPlanStepCreate(Schema):
    title: str
    description: str | None = None
    status: str | None = None
    order: int | None = None


class IdeaPlanStepPatch(Schema):
    """Partial step update — send only the fields to change (at least one)."""

    title: str | None = None
    description: str | None = None
    status: str | None = None
    order: int | None = None


class IdeaPlanSet(Schema):
    """Full plan to install (replaces the idea's current plan)."""

    steps: list[IdeaPlanStepCreate]


class IdeaStepDelete(Schema):
    ok: bool
    idea_plan_step_id: int


class IdeaProgress(Schema):
    total: int
    done: int
    pending: int
    in_progress: int
    blocked: int
    pct: int


class IdeaDetail(Schema):
    idea: IdeaOut
    messages: list[IdeaMessageOut]
    plan: list[IdeaPlanStepOut]
    progress: IdeaProgress


def _out(i: idea) -> dict:
    return {
        "idea_id": i.idea_id,
        "title": i.title or "",
        "body": i.body,
        "status": i.status,
        "source": i.source,
        "work_item": i.work_item or "",
        "context_json": i.context_json or {},
        "research_notes": i.research_notes or "",
        "created_at": i.created_at.isoformat() if i.created_at else None,
        "updated_at": i.updated_at.isoformat() if i.updated_at else None,
    }


def _msg_out(m: idea_message) -> dict:
    return {
        "idea_message_id": m.idea_message_id,
        "role": m.role,
        "content": m.content,
        "created_at": m.created_at.isoformat() if m.created_at else None,
        "parent_id": getattr(m.parent, "idea_message_id", None),
    }


def _step_out(s: idea_plan_step) -> dict:
    return {
        "idea_plan_step_id": s.idea_plan_step_id,
        "order": s.order,
        "title": s.title,
        "description": s.description or "",
        "status": s.status,
    }


def _progress(i: idea) -> dict:
    done = i.plan_steps.filter(status=idea_plan_step.status_type.DONE).count()
    in_progress = i.plan_steps.filter(
        status=idea_plan_step.status_type.IN_PROGRESS
    ).count()
    blocked = i.plan_steps.filter(status=idea_plan_step.status_type.BLOCKED).count()
    pending = i.plan_steps.filter(status=idea_plan_step.status_type.PENDING).count()
    total = done + in_progress + blocked + pending
    pct = round(done * 100 / total) if total else 0
    return {
        "total": total,
        "done": done,
        "pending": pending,
        "in_progress": in_progress,
        "blocked": blocked,
        "pct": pct,
    }


def _get_idea(idea_id: int) -> idea:
    try:
        return idea.objects.get(idea_id=idea_id)
    except idea.DoesNotExist:
        raise HttpError(404, "idea not found")


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------


@router.get("ideas", response=list[IdeaOut], summary="List ideas (newest first)")
def list_ideas(request):
    qs = idea.objects.order_by("-created_at", "-idea_id")
    return [_out(i) for i in qs]


@router.post("ideas", response=IdeaOut, summary="Save an idea")
def create_idea(request, payload: IdeaCreate):
    body = (payload.body or "").strip()
    if not body:
        raise HttpError(422, "body is required")

    valid_sources = set(idea.source_type.values)
    source = (
        payload.source if payload.source in valid_sources else idea.source_type.WEB_UI
    )

    i = idea(
        title=(payload.title or "").strip()[:200],
        body=body,
        source=source,
    )
    i.save()
    return _out(i)


@router.get("ideas/{idea_id}", response=IdeaOut, summary="Read one idea")
def get_idea(request, idea_id: int):
    try:
        return _out(idea.objects.get(idea_id=idea_id))
    except idea.DoesNotExist:
        raise HttpError(404, "idea not found")


@router.patch("ideas/{idea_id}", response=IdeaOut, summary="Update an idea")
def update_idea(request, idea_id: int, payload: IdeaPatch):
    try:
        i = idea.objects.get(idea_id=idea_id)
    except idea.DoesNotExist:
        raise HttpError(404, "idea not found")

    touched = False
    if payload.title is not None:
        i.title = payload.title.strip()[:200]
        touched = True
    if payload.body is not None:
        body = (payload.body or "").strip()
        if not body:
            raise HttpError(422, "body must not be empty")
        i.body = body
        touched = True
    if payload.status is not None:
        if payload.status not in dict(idea.status_type.choices):
            allowed = ", ".join(k for k, _ in idea.status_type.choices)
            raise HttpError(422, f"invalid status; allowed: {allowed}")
        i.status = payload.status
        touched = True
    if payload.work_item is not None:
        i.work_item = payload.work_item.strip()[:255]
        touched = True
    if payload.context_json is not None:
        i.context_json = payload.context_json
        touched = True
    if payload.research_notes is not None:
        i.research_notes = payload.research_notes
        touched = True

    if not touched:
        raise HttpError(
            422,
            "no fields to update (send at least one of title, body, status, work_item, context_json, research_notes)",
        )

    i.save()
    return _out(i)


@router.delete("ideas/{idea_id}", response=IdeaDelete, summary="Delete an idea")
def delete_idea(request, idea_id: int):
    deleted, _ = idea.objects.filter(idea_id=idea_id).delete()
    if not deleted:
        raise HttpError(404, "idea not found")
    return {"ok": True, "idea_id": idea_id}


# ---------------------------------------------------------------------------
# Idea workspace: messages, plan, progress
# ---------------------------------------------------------------------------


@router.get(
    "ideas/{idea_id}/detail",
    response=IdeaDetail,
    summary="Read an idea with its messages, plan, and progress",
)
def idea_detail(request, idea_id: int):
    i = _get_idea(idea_id)
    return {
        "idea": _out(i),
        "messages": [
            _msg_out(m) for m in i.messages.order_by("created_at", "idea_message_id")
        ],
        "plan": [
            _step_out(s) for s in i.plan_steps.order_by("order", "idea_plan_step_id")
        ],
        "progress": _progress(i),
    }


@router.get(
    "ideas/{idea_id}/messages",
    response=list[IdeaMessageOut],
    summary="List an idea's clarification chat",
)
def list_messages(request, idea_id: int):
    i = _get_idea(idea_id)
    return [_msg_out(m) for m in i.messages.order_by("created_at", "idea_message_id")]


@router.post(
    "ideas/{idea_id}/messages",
    response=IdeaMessageOut,
    summary="Append a message to an idea's clarification chat",
)
def add_message(request, idea_id: int, payload: IdeaMessageCreate):
    i = _get_idea(idea_id)
    content = (payload.content or "").strip()
    if not content:
        raise HttpError(422, "content is required")
    role = payload.role if payload.role in VALID_ROLES else idea_message.role_type.USER
    return _msg_out(idea_message.objects.create(idea=i, role=role, content=content))


@router.get(
    "ideas/{idea_id}/plan",
    response=list[IdeaPlanStepOut],
    summary="List an idea's plan steps (ordered)",
)
def list_plan(request, idea_id: int):
    i = _get_idea(idea_id)
    return [_step_out(s) for s in i.plan_steps.order_by("order", "idea_plan_step_id")]


@router.post(
    "ideas/{idea_id}/plan",
    response=list[IdeaPlanStepOut],
    summary="Set (replace) an idea's whole plan",
)
def set_plan(request, idea_id: int, payload: IdeaPlanSet):
    i = _get_idea(idea_id)
    if not payload.steps:
        raise HttpError(422, "steps must not be empty")
    for idx, s in enumerate(payload.steps):
        if not (s.title or "").strip():
            raise HttpError(422, f"step {idx}: title is required")
    i.plan_steps.all().delete()
    created = []
    for idx, s in enumerate(payload.steps):
        status = (
            s.status
            if s.status in VALID_STEP_STATUSES
            else idea_plan_step.status_type.PENDING
        )
        created.append(
            idea_plan_step.objects.create(
                idea=i,
                order=(s.order if s.order is not None else idx),
                title=s.title.strip()[:200],
                description=(s.description or "").strip(),
                status=status,
            )
        )
    created.sort(key=lambda x: (x.order, x.idea_plan_step_id))
    return [_step_out(s) for s in created]


@router.post(
    "ideas/{idea_id}/plan/append",
    response=IdeaPlanStepOut,
    summary="Append a single plan step",
)
def append_step(request, idea_id: int, payload: IdeaPlanStepCreate):
    i = _get_idea(idea_id)
    title = (payload.title or "").strip()
    if not title:
        raise HttpError(422, "title is required")
    status = (
        payload.status
        if payload.status in VALID_STEP_STATUSES
        else idea_plan_step.status_type.PENDING
    )
    next_order = (i.plan_steps.aggregate(m=Max("order"))["m"] or 0) + 1
    return _step_out(
        idea_plan_step.objects.create(
            idea=i,
            order=next_order,
            title=title[:200],
            description=(payload.description or "").strip(),
            status=status,
        )
    )


@router.patch(
    "ideas/{idea_id}/plan/{step_id}",
    response=IdeaPlanStepOut,
    summary="Update a plan step",
)
def update_step(request, idea_id: int, step_id: int, payload: IdeaPlanStepPatch):
    i = _get_idea(idea_id)
    try:
        s = i.plan_steps.get(idea_plan_step_id=step_id)
    except idea_plan_step.DoesNotExist:
        raise HttpError(404, "plan step not found")

    touched = False
    if payload.title is not None:
        t = payload.title.strip()
        if not t:
            raise HttpError(422, "title must not be empty")
        s.title = t[:200]
        touched = True
    if payload.description is not None:
        s.description = payload.description.strip()
        touched = True
    if payload.status is not None:
        if payload.status not in VALID_STEP_STATUSES:
            raise HttpError(
                422,
                "invalid status; allowed: "
                + ", ".join(idea_plan_step.status_type.values),
            )
        s.status = payload.status
        touched = True
    if payload.order is not None:
        s.order = payload.order
        touched = True

    if not touched:
        raise HttpError(
            422,
            "no fields to update (send at least one of title, description, status, order)",
        )
    s.save()
    return _step_out(s)


@router.delete(
    "ideas/{idea_id}/plan/{step_id}",
    response=IdeaStepDelete,
    summary="Delete a plan step",
)
def delete_step(request, idea_id: int, step_id: int):
    i = _get_idea(idea_id)
    deleted, _ = i.plan_steps.filter(idea_plan_step_id=step_id).delete()
    if not deleted:
        raise HttpError(404, "plan step not found")
    return {"ok": True, "idea_plan_step_id": step_id}
