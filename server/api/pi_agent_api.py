"""Ninja API for the pi_agent module — a thin, auth-consistent proxy over the
pi bridge (see bridge_client). The browser talks to this API; the bridge is
never exposed beyond the host's loopback / docker network.

Conventions followed from the project (energy_hub):
- JSON bodies via django-ninja Schema payloads
- Non-2xx bridge responses are surfaced with their status code so the client
  can distinguish e.g. 423 (generation refused, LM Studio lock held)
- SSE is proxied as a StreamingHttpResponse
"""

import logging
import threading
from datetime import UTC, datetime

from django.http import HttpResponse, StreamingHttpResponse
from ninja import Router, Schema

from ..bridge_client import (
    BridgeError,
    BridgeUnreachable,
    delete,
    events,
    export_html,
    get,
    post,
)

log = logging.getLogger(__name__)

router = Router(tags=["pi_agent"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------


class SessionCreate(Schema):
    name: str | None = None
    cwd: str | None = None
    model: str | None = None
    provider: str | None = None
    # #25 locked workflow → spawn pi with mutating tools excluded (read-only).
    read_only: bool | None = None


class Prompt(Schema):
    message: str
    system_prompt: str | None = None


class Command(Schema):
    command: str
    fields: dict | None = None
    timeout_ms: int = 60000


class UIAnswer(Schema):
    id: str
    confirmed: bool | None = None
    value: str | None = None
    cancelled: bool | None = None


class ErrorBody(Schema):
    error: str
    detail: str | None = None


# Shared response map: 200 = bridge body (arbitrary JSON), others = error.
RESPONSES = {
    200: dict,
    400: ErrorBody,
    404: ErrorBody,
    409: ErrorBody,
    422: ErrorBody,
    423: ErrorBody,
    429: ErrorBody,
    500: ErrorBody,
    502: ErrorBody,
}


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------


def _unreachable(exc: BridgeUnreachable):
    return 502, {"error": "pi bridge unreachable", "detail": str(exc)}


def _bridge_error(exc: BridgeError):
    return exc.status_code, {"error": exc.body[:1000]}


def _pass(body: dict):
    """Return a post() body, honoring the bridge's own status code if set."""
    status = body.pop("_http_status", 200)
    return status, body


# ---------------------------------------------------------------------------
# Meta
# ---------------------------------------------------------------------------


@router.get("health", summary="Bridge health", response=RESPONSES)
def health(request):
    try:
        return get("/health")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.get("lock", summary="LM Studio run-lock status", response=RESPONSES)
def lock(request):
    try:
        return get("/api/lock")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.get(
    "models", summary="Available models (needs a ready session)", response=RESPONSES
)
def models(request):
    try:
        return get("/api/models")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.get(
    "visibility",
    summary="Aggregate harness state (sessions, lock, LM Studio, bg tasks, sync, loop police, comparisons)",
    response=RESPONSES,
)
def visibility(request):
    try:
        return get("/api/visibility")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.get(
    "capabilities",
    summary="Bridge capabilities manifest (endpoints + panels + tooling)",
    response=RESPONSES,
)
def capabilities(request):
    try:
        return get("/api/capabilities")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.get(
    "panels/{panel_id}",
    summary="Panel data for a single capability panel",
    response=RESPONSES,
)
def panels(request, panel_id: str):
    try:
        return get(f"/api/panels/{panel_id}")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


# ---------------------------------------------------------------------------
# Sessions
# ---------------------------------------------------------------------------


@router.get("sessions", summary="List bridge sessions", response=RESPONSES)
def sessions_list(request):
    try:
        return get("/api/sessions")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.post(
    "sessions",
    summary="Create a bridge session (boots a pi RPC child)",
    response=RESPONSES,
)
def sessions_create(request, payload: SessionCreate):
    body = payload.dict(exclude_none=True)
    if "read_only" in body and body["read_only"] is not None:
        # map snake_case schema field → camelCase bridge key
        body.pop("read_only")
        body["readOnly"] = True
    try:
        return _pass(post("/api/sessions", body))
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.get("sessions/{session_id}", summary="Session info", response=RESPONSES)
def sessions_info(request, session_id: str):
    try:
        return get(f"/api/sessions/{session_id}")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.delete(
    "sessions/{session_id}", summary="Stop and remove a session", response=RESPONSES
)
def sessions_delete(request, session_id: str):
    try:
        return delete(f"/api/sessions/{session_id}")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.get(
    "sessions/{session_id}/history",
    summary="Render-ready history (persisted JSONL)",
    response=RESPONSES,
)
def sessions_history(request, session_id: str):
    try:
        return get(f"/api/sessions/{session_id}/history")
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.post(
    "sessions/{session_id}/prompt",
    summary="Send a prompt (generation-gated; non-blocking ack)",
    response=RESPONSES,
)
def sessions_prompt(request, session_id: str, payload: Prompt):
    body: dict = {"message": payload.message}
    if payload.system_prompt is not None:
        body["systemPrompt"] = payload.system_prompt
    try:
        return _pass(post(f"/api/sessions/{session_id}/prompt", body))
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.post(
    "sessions/{session_id}/resume",
    summary="Resume a stopped session (bridge re-spawns pi with its conversation)",
    response=RESPONSES,
)
def sessions_resume(request, session_id: str):
    try:
        return _pass(post(f"/api/sessions/{session_id}/resume", {}))
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.get(
    "sessions/{session_id}/export",
    summary="Export the session as a downloadable .html (bridge runs export_html)",
    response=RESPONSES,
)
def sessions_export(request, session_id: str):
    try:
        content, filename = export_html(session_id)
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return exc.status_code, {"error": str(exc)}
    return HttpResponse(
        content,
        content_type="text/html; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post(
    "sessions/{session_id}/command",
    summary="Raw RPC command (set_model, compact, abort, get_state, ...)",
    response=RESPONSES,
)
def sessions_command(request, session_id: str, payload: Command):
    body: dict = {
        "command": payload.command,
        "fields": payload.fields or {},
        "timeoutMs": payload.timeout_ms,
    }
    try:
        return _pass(post(f"/api/sessions/{session_id}/command", body))
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


@router.post(
    "sessions/{session_id}/ui",
    summary="Answer a pending extension dialog (approve/decline/select)",
    response=RESPONSES,
)
def sessions_ui(request, session_id: str, payload: UIAnswer):
    body: dict = {"id": payload.id}
    if payload.confirmed is not None:
        body["confirmed"] = payload.confirmed
    if payload.value is not None:
        body["value"] = payload.value
    if payload.cancelled is not None:
        body["cancelled"] = payload.cancelled
    try:
        return _pass(post(f"/api/sessions/{session_id}/ui", body))
    except BridgeUnreachable as exc:
        return _unreachable(exc)
    except BridgeError as exc:
        return _bridge_error(exc)


# ---------------------------------------------------------------------------
# Events (SSE)
# ---------------------------------------------------------------------------


@router.get(
    "sessions/{session_id}/events",
    summary="Event stream (SSE). Query: since (last seq, default 0).",
    response=RESPONSES,
)
def sessions_events(request, session_id: str, since: int = 0):
    try:
        stream = events(f"/api/sessions/{session_id}/events", since=since)
    except BridgeUnreachable as exc:  # pragma: no cover - defensive
        return _unreachable(exc)
    # NOTE: do NOT set a `Connection` header here — it is hop-by-hop and
    # wsgiref (Django dev server) raises "Hop-by-hop header not allowed". The
    # bridge's own SSE already keeps the socket open; the client just streams.
    return StreamingHttpResponse(
        stream,
        content_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


# ---------------------------------------------------------------------------
# Autopilot (P5): idle-driven idea work
# ---------------------------------------------------------------------------


# ── Autopilot (Python service, idea-driven run-to-completion) ──────────────
# The bridge's /api/autopilot is deprecated; the Python AutopilotService
# (autopilot.py + autopilot_db.py) is the source of truth. Endpoints are
# aligned to the client contract (autopilotStatus/Enqueue/Cancel/Reset) and
# add the durable session log (GET autopilot/runs[/{id}]).


class AutopilotEnqueuePayload(Schema):
    idea_id: int
    max_iterations: int | None = None
    stop_at: str | None = None


class AutopilotCancelPayload(Schema):
    idea_id: int


class AutopilotSetEnabledPayload(Schema):
    enabled: bool


def _ap_service():
    from ..autopilot_db import get_autopilot_service

    return get_autopilot_service()


def _run_in_thread(idea_id: int, max_iterations: int | None, stop_at: str | None):
    from ..autopilot_db import run_idea_in_thread

    threading.Thread(
        target=run_idea_in_thread,
        args=(idea_id, max_iterations, stop_at),
        daemon=True,
    ).start()


def _ap_run_to_client(r) -> dict:
    """Map the service's in-memory run to the client's AutopilotRun shape."""
    return {
        "idea_id": r.idea_id,
        "status": r.status,
        "iterations": r.iterations,
        "max_iterations": r.max_iterations,
        "progress": r.progress,
        "last_run": {},
        "terminal_reason": r.terminal_reason,
        "created_at": "",
        "updated_at": "",
        "stop_at": r.stop_at,
    }


@router.get(
    "autopilot/status", summary="Autopilot state (runs + queue)", response=RESPONSES
)
def autopilot_status(request):
    # The pure service's status() already returns the client shape
    # ({enabled, queued, queued_count, runs{...}}) — no re-mapping needed.
    return _ap_service().status()


@router.post(
    "autopilot/enqueue",
    summary="Run one idea (threaded, logged to DB)",
    response=RESPONSES,
)
def autopilot_enqueue(request, payload: AutopilotEnqueuePayload):
    if payload.stop_at:
        try:
            deadline = datetime.fromisoformat(payload.stop_at)
        except ValueError:
            return {
                "ok": False,
                "error": "invalid_stop_at",
                "detail": "stop_at must be ISO 8601",
            }
        if deadline.tzinfo is None:
            return {"ok": False, "error": "stop_at_must_be_tz_aware"}
        if deadline <= datetime.now(UTC):
            return {"ok": False, "error": "stop_at_in_past"}
    _run_in_thread(payload.idea_id, payload.max_iterations, payload.stop_at)
    return {"ok": True, "idea_id": payload.idea_id, "started": True}


@router.post(
    "autopilot/cancel", summary="Cancel a queued/running idea", response=RESPONSES
)
def autopilot_cancel(request, payload: AutopilotCancelPayload):
    service = _ap_service()
    try:
        service.cancel(payload.idea_id)
    except KeyError:
        return {
            "ok": False,
            "error": "no_run",
            "detail": f"no autopilot run for idea {payload.idea_id}",
        }
    return {"ok": True, "stopped": True}


@router.post(
    "autopilot/reset", summary="Reset the autopilot service", response=RESPONSES
)
def autopilot_reset(request):
    _ap_service().reset()
    return {"ok": True}


@router.post(
    "autopilot/set_enabled",
    summary="Enable/disable the autopilot loop",
    response=RESPONSES,
)
def autopilot_set_enabled(request, payload: AutopilotSetEnabledPayload):
    # Same service instance as status/enqueue/cancel/reset (the autopilot_db
    # singleton) — the toggle is therefore visible in status(). (A shadowed
    # duplicate endpoint on a different singleton is what made the page's
    # toggle look broken; the legacy router was removed for this reason.)
    return _ap_service().set_enabled(payload.enabled)


@router.get(
    "autopilot/runs",
    summary="List autopilot session logs (most recent first)",
    response=RESPONSES,
)
def autopilot_runs(request, limit: int = 50):
    from ..models import autopilot_run as ar_model

    rows = list(ar_model.objects.order_by("-started_at")[:limit].values())
    return {"runs": rows}


@router.get(
    "autopilot/runs/{run_id}", summary="One autopilot session log", response=RESPONSES
)
def autopilot_run_detail(request, run_id: int):
    from ..models import autopilot_run as ar_model

    try:
        r = ar_model.objects.get(pk=run_id)
    except ar_model.DoesNotExist:
        return {"ok": False, "error": "not_found"}
    return {
        "id": r.pk,
        "idea_id": r.idea_id,
        "status": r.status,
        "session_name": r.session_name,
        "turns_run": r.turns_run,
        "outcome": r.outcome,
        "error": r.error,
        "started_at": r.started_at.isoformat() if r.started_at else None,
        "finished_at": r.finished_at.isoformat() if r.finished_at else None,
        "events": r.events,
    }
