"""pi_agent autopilot service (server-side orchestration).

Runs a queued idea through the pi bridge in a bounded loop:

    enqueue(idea) → [ prompt(advance) → progress-check → loop ]* → terminal

Design notes:
- The bridge is I/O-injected via the ``Bridge`` protocol (``create_session``,
  ``prompt``, ``close``) so the loop is fully testable with a fake bridge.
  The production adapter (``RequestsBridge``) talks to the real bridge over
  HTTP using the "run and wait" primitive: ``POST /api/sessions/:id/prompt``
  maps to the bridge's ``promptGated`` (generation-gated, blocks until the
  run settles). Because that call can take minutes, it uses a LONG read
  timeout (``PROMPT_TIMEOUT``), not the client's default 60 s.
- Progress is DERIVED from the idea's plan steps (done/total), NOT from LLM
  self-report — the plan steps are the source of truth.
- Bounded: ``max_iterations`` hard-stops the loop so a stalled idea can't loop
  forever.
- Optional ``stop_at`` deadline: if the wall-clock passes it, the run is
  terminal ("stopped") even if the idea is not done — a safety stop for
  long-running ideas.
- State: in-memory ``deque`` queue + ``dict[idea_id -> run_state]``. A restart
  loses state (acceptable for a dev tool — documented).
"""

from __future__ import annotations

import os
from collections import deque
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Protocol

import requests

# Base URL of the bridge (same resolution as server.bridge_client).
_BRIDGE_URL = os.getenv("PI_BRIDGE_URL", "http://127.0.0.1:8080").rstrip("/")
_CONNECT_TIMEOUT = 5.0
_PROMPT_TIMEOUT = float(os.getenv("PI_AUTOPILOT_PROMPT_TIMEOUT", "900"))

# A run that reaches one of these is terminal (no further iteration).
TERMINAL_STATUSES: frozenset[str] = frozenset(
    {"completed", "blocked", "error", "stalled", "cancelled", "stopped"}
)


class Bridge(Protocol):
    """Minimal bridge surface the autopilot loop needs (I/O-injectable)."""

    def create_session(self) -> str: ...

    def prompt(self, session_id: str, message: str) -> dict: ...

    def close(self, session_id: str) -> None: ...


class RequestsBridge:
    """Production ``Bridge`` adapter over the real pi bridge HTTP API."""

    def create_session(self) -> str:
        r = requests.post(
            f"{_BRIDGE_URL}/api/sessions",
            json={},
            timeout=(_CONNECT_TIMEOUT, 30),
        )
        r.raise_for_status()
        return r.json()["session"]["id"]

    def prompt(self, session_id: str, message: str) -> dict:
        r = requests.post(
            f"{_BRIDGE_URL}/api/sessions/{session_id}/prompt",
            json={"message": message},
            timeout=(_CONNECT_TIMEOUT, _PROMPT_TIMEOUT),
        )
        try:
            body = r.json()
        except ValueError:
            body = {"raw": r.text[:500]}
        if r.status_code == 423:
            return {"ok": False, "locked": True, **body}
        if r.status_code >= 400:
            return {"ok": False, "error": body.get("error", r.text[:200]), **body}
        return {"ok": True, **body}

    def close(self, session_id: str) -> None:
        try:
            requests.delete(
                f"{_BRIDGE_URL}/api/sessions/{session_id}",
                timeout=(_CONNECT_TIMEOUT, 15),
            )
        except requests.RequestException:
            pass


class IdeaProgressReader(Protocol):
    """Reads the progress of an idea (done/total + a derived status)."""

    def progress(self, idea_id: int) -> dict: ...

    def idea_prompt(self, idea_id: int) -> str:
        """Builds the self-contained work prompt for the idea (title + description)."""
        ...


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


def _parse_stop_at(stop_at: str) -> datetime:
    """Parse a stop_at ISO string to an aware datetime (raises ValueError)."""
    dt = datetime.fromisoformat(stop_at)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt


@dataclass
class AutopilotRun:
    """State for one queued idea's autopilot run."""

    idea_id: int
    status: str = "queued"
    iterations: int = 0
    max_iterations: int = 10
    progress: dict = field(default_factory=dict)
    last_run: dict = field(default_factory=dict)
    # The session log: one entry per turn (the bridge response for that run).
    # Persisted to the `autopilot_run` model by the API thread wrapper.
    events: list = field(default_factory=list)
    terminal_reason: str | None = None
    stop_at: str | None = None
    created_at: str = field(default_factory=_now_iso)
    updated_at: str = field(default_factory=_now_iso)

    def to_dict(self) -> dict:
        return {
            "idea_id": self.idea_id,
            "status": self.status,
            "iterations": self.iterations,
            "max_iterations": self.max_iterations,
            "progress": self.progress,
            "last_run": self.last_run,
            "events": self.events,
            "terminal_reason": self.terminal_reason,
            "stop_at": self.stop_at,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


class AutopilotService:
    """Bounded run-loop over the bridge for queued ideas (the "run and wait" loop)."""

    def __init__(self, bridge: Bridge, progress_reader: IdeaProgressReader) -> None:
        self._bridge = bridge
        self._progress = progress_reader
        self._queue: deque[int] = deque()
        self._runs: dict[int, AutopilotRun] = {}
        self._session_id: str | None = None
        self._enabled = True

    # --- lifecycle -------------------------------------------------------

    def enqueue(
        self,
        idea_id: int,
        max_iterations: int | None = None,
        stop_at: str | None = None,
    ) -> AutopilotRun:
        """Queue an idea (idempotent per idea — refuse if already active)."""
        existing = self._runs.get(idea_id)
        if existing is not None and existing.status not in TERMINAL_STATUSES:
            raise ValueError(f"Idea {idea_id} is already queued or running")

        normalized_stop_at: str | None = None
        if stop_at is not None:
            try:
                deadline = _parse_stop_at(stop_at)
            except ValueError:
                raise ValueError("stop_at must be an ISO datetime string") from None
            if deadline <= datetime.now(UTC):
                raise ValueError("stop_at must be in the future")
            normalized_stop_at = deadline.astimezone(UTC).isoformat()

        run = AutopilotRun(
            idea_id=idea_id,
            max_iterations=max_iterations or 10,
            stop_at=normalized_stop_at,
        )
        self._runs[idea_id] = run
        self._queue.append(idea_id)
        return run

    def _ensure_session(self) -> str:
        if self._session_id is None:
            self._session_id = self._bridge.create_session()
        return self._session_id

    def _deadline_reached(self, run: AutopilotRun) -> bool:
        if run.stop_at is None:
            return False
        return datetime.now(UTC) >= _parse_stop_at(run.stop_at)

    def run_idea(self, idea_id: int) -> AutopilotRun:
        """Run the bounded loop for one idea (synchronous, blocking per run)."""
        run = self._runs[idea_id]
        run.status = "running"
        # The run is now active — it no longer belongs in the pending queue,
        # otherwise status() would report it as queued after it terminates.
        self._queue = deque(i for i in self._queue if i != idea_id)
        run.updated_at = _now_iso()

        for _ in range(run.max_iterations):
            # Deadline gate FIRST: if the stop_at deadline has passed, stop
            # before any bridge call (0 iterations if it was already past).
            if self._deadline_reached(run):
                run.status = "stopped"
                run.terminal_reason = f"stop_at deadline reached ({run.stop_at})"
                break

            run.iterations += 1
            run.updated_at = _now_iso()

            # 1) One blocking bridge run (the "run and wait" primitive). The
            #    prompt is the idea's actual task (self-contained), not a generic
            #    "advance the plan" — the pi session does the real work.
            sid = self._ensure_session()
            run.last_run = self._bridge.prompt(
                sid,
                self._progress.idea_prompt(idea_id),
            )
            run.events.append(run.last_run)
            run.updated_at = _now_iso()

            # 2) Derive progress from the idea's plan steps (source of truth).
            run.progress = self._progress.progress(idea_id)

            # 3) Terminal check — derived, not LLM-reported.
            total = run.progress.get("total", 0)
            done = run.progress.get("done", 0)
            derived = (run.progress.get("status") or "").lower()
            if derived in TERMINAL_STATUSES:
                run.status = "blocked" if derived == "stalled" else derived
                run.terminal_reason = f"idea status = {derived}"
                break
            if total and done >= total:
                run.status = "completed"
                run.terminal_reason = "all plan steps done"
                break
            run.status = "running"

        if run.status == "running":
            run.status = "stalled"
            run.terminal_reason = f"reached max_iterations={run.max_iterations}"
        run.updated_at = _now_iso()
        return run

    # --- status / control ------------------------------------------------

    def status(self) -> dict:
        queued = list(self._queue)
        return {
            "enabled": self._enabled,
            "queued": queued,
            "queued_count": len(queued),
            "runs": {str(k): v.to_dict() for k, v in self._runs.items()},
        }

    def set_enabled(self, enabled: bool) -> dict:
        self._enabled = enabled
        return {"enabled": self._enabled}

    def cancel(self, idea_id: int) -> dict:
        run = self._runs.get(idea_id)
        if run is None:
            raise KeyError(f"No autopilot run for idea {idea_id}")
        if run.status not in TERMINAL_STATUSES:
            run.status = "cancelled"
            run.terminal_reason = "cancelled by user"
            run.updated_at = _now_iso()
        self._queue = deque(i for i in self._queue if i != idea_id)
        return run.to_dict()

    def reset(self) -> None:
        """Clear all state (test helper)."""
        self._queue.clear()
        self._runs.clear()
        self._session_id = None
        self._enabled = True


def get_default_service() -> AutopilotService:
    """Lazily build the production service (real bridge + Django progress reader)."""
    global _default_service
    if _default_service is None:
        from django.db.models import Count

        from .models import idea, idea_plan_step

        class _DjangoProgressReader:
            def idea_prompt(self, idea_id: int) -> str:
                obj = idea.objects.filter(pk=idea_id).first()
                if obj is None:
                    return f"Idea #{idea_id} does not exist. Do nothing."
                body = obj.body or ""
                return (
                    f"Idea #{idea_id}: {obj.title}\n"
                    f"{body}\n\n"
                    "Do the next incomplete part of this idea's work. When you finish "
                    "a chunk, reflect it in the idea's plan steps. If the idea is fully "
                    "done, say so."
                )

            def progress(self, idea_id: int) -> dict:
                agg = (
                    idea_plan_step.objects.filter(idea=idea_id)
                    .values("status")
                    .annotate(n=Count("pk"))
                )
                counts = {row["status"]: row["n"] for row in agg}
                total = sum(counts.values())
                done = counts.get("done", 0)
                blocked = counts.get("blocked", 0)
                idea_obj = idea.objects.filter(pk=idea_id).first()
                base = idea_obj.status if idea_obj else "draft"
                if total and done >= total:
                    derived = "completed"
                elif blocked:
                    derived = "blocked"
                else:
                    derived = base
                return {
                    "done": done,
                    "total": total,
                    "blocked": blocked,
                    "status": derived,
                }

        _default_service = AutopilotService(
            bridge=RequestsBridge(),
            progress_reader=_DjangoProgressReader(),
        )
    return _default_service


_default_service: AutopilotService | None = None
