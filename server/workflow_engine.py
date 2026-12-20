"""Idea workflow engine — multi-workflow background execution.

Runs queued idea workflows ONE STEP at a time through the pi bridge, gated on
LM availability (the "queue next step to run when processing is available"
requirement). One single worker owns the lock; each queue item has its own
isolated bridge session; steps that need user input park as ``waiting_input``.

Design notes:
- Per-step runner (``run_next_step``) replaces the whole-idea bounded loop.
  A step either advances, parks for input (NEEDS_INPUT: flag), or retries up to
  3x then parks. No runaway loop — the queue itself is the bound.
- Single global worker (``WorkerLoop``): polls LM lock; if free picks the next
  runnable item FIFO (skipping waiting_input/running) and runs ONE step.
  Bridge-unavailable → backoff up to MAX_CONSECUTIVE_FAILURES then STOPS —
  restartable via ``start()`` (admin page).
- Per-item sessions: each queue item owns its bridge session, reused across
  steps, closed at terminal.
- Pure logic — all I/O injected (bridge protocol + a store). DB glue lives in
  workflow_db.py. The engine is testable with fakes (no Django/LLM needed).

Worker lifecycle (user decisions): starts on Django app-ready; retries bridge
up to MAX_CONSECUTIVE_FAILURES then STOPS; restartable from the admin page.
"""

from __future__ import annotations

import logging
import os
import threading
import time

log = logging.getLogger(__name__)
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol

# Bridge-unavailable retry cap before the worker stops itself (decision #6).
MAX_CONSECUTIVE_FAILURES = int(os.getenv("PI_WORKFLOW_MAX_RETRIES", "5"))
POLL_INTERVAL_SECS = float(os.getenv("PI_WORKFLOW_POLL_INTERVAL", "10"))

# A step that needs user input flags it by starting its response with this.
NEEDS_INPUT_FLAG = "NEEDS_INPUT:"

# Auto-retry budget for a failing step before parking for review (decision #3).
STEP_RETRY_LIMIT = 3


class WorkflowStore(Protocol):
    """DB-agnostic persistence the engine needs (I/O-injectable)."""

    def next_runnable_item(self) -> dict | None: ...

    def claim_next_runnable_item(self) -> dict | None:
        """Atomically select AND mark an item running (single-worker lockout)."""
        ...

    def get_item(self, item_id: int) -> dict | None: ...

    def set_status(
        self,
        item_id: int,
        status: str,
        notes: str = "",
        questions: str = "",
    ) -> None: ...

    def advance_step(self, item_id: int, step_key: str) -> None:
        """Mark current step done + move pointer."""
        ...

    def bump_retry(self, item_id: int) -> int:
        """Increment retry count for the current step; return new count."""
        ...

    def set_session(self, item_id: int, session_id: str) -> None:
        """Persist a queue item's bridge-session id (restart reuse)."""
        ...

    def append_chat(self, item_id: int, role: str, content: str) -> None:
        """Save one chat turn to the idea's durable message store (#22/23)."""
        ...

    def append_questions(
        self, item_id: int, questions_text: str, note_fallback: str = ""
    ) -> None:
        """Persist each NEEDS_INPUT question as its OWN root idea_message (#26).

        Splitting them apart makes Clarification render every question as an
        individually-answerable mini-chat thread (each with follow-ups under the
        same root), instead of one unactionable blob."""
        ...

    def requeue_stuck_running(self) -> int:
        """Re-queue all items stuck in 'running' (startup recovery); returns count."""
        ...

    def clear_running_claim(self, item_id: int) -> None:
        """Re-queue a stuck 'running' item on restart (idempotent resume)."""
        ...


class Bridge(Protocol):
    """Minimal bridge surface the engine needs."""

    def create_session(self, model: str | None = None, read_only: bool = False) -> str:
        """Create a session; `model` optionally overrides the LM Studio model;
        `read_only=True` restricts mutating tools so the model can't edit files."""
        ...

    def prompt(self, session_id: str, message: str) -> dict:
        """One blocking run. Returns {ok: bool, ...}. Raises on unreachable."""
        ...


@dataclass
class WorkerState:
    status: str = "running"  # running | stopped
    consecutive_failures: int = 0
    last_tick_at: str = ""
    current_item_id: int | None = None


def _now_iso() -> str:
    return datetime.now(UTC).isoformat()


class WorkflowEngine:
    """Per-step runner + single worker over a store + bridge."""

    def __init__(
        self,
        store: WorkflowStore,
        bridge: Bridge,
        lock_free_check=None,
        model_switch_allowed=None,
        poll_interval: float = POLL_INTERVAL_SECS,
        max_failures: int = MAX_CONSECUTIVE_FAILURES,
    ) -> None:
        self._store = store
        self._bridge = bridge
        self._lock_free_check = lock_free_check or (lambda: True)
        # Arbitration gate for a per-item model override: only start a run that
        # would SWITCH LM Studio's loaded model when the whole stack is idle
        # (no other endpoint/TUI generating). Defaults to always-allowed so
        # tests + non-switching runs are unaffected; production wires it via the
        # bridge lock/activity signal.
        self._model_switch_allowed = model_switch_allowed or (lambda: True)
        self.poll_interval = poll_interval
        self.max_failures = max_failures
        # item_id -> session_id (per-item isolation, in-memory handle).
        self._sessions: dict[int, str] = {}
        self.state = WorkerState()

    # --- step execution ---------------------------------------------------

    def run_next_step(self, item_id: int) -> dict:
        """Run ONE workflow step for an item. Returns the resulting state."""
        item = self._store.get_item(item_id)
        if item is None:
            raise KeyError(f"No queue item {item_id}")

        # Per-item isolated session (decision #1): create lazily, reuse.
        sid = self._sessions.get(item_id) or item.get("session_id") or ""
        if not sid:
            resolved_model = (
                item.get("lm_model")
                or (item.get("workflow") or {}).get("lm_model")
                or None
            )
            # Arbitration: creating a session with a model override would SWITCH
            # LM Studio's loaded model. Only do that when the whole stack is
            # idle — otherwise defer (leave queued) so we never kill an in-flight
            # TUI/web/batch generation on another endpoint.
            if resolved_model and not self._model_switch_allowed():
                return {"status": "queued", "deferred": True}
            # Per-workflow edit-lock (#25): a LOCKED workflow's item runs in a
            # READ-ONLY session — the model can prompt/respond/research + emit
            # NEEDS_INPUT questions and plan output, but cannot edit files or
            # mutate the project. Unlocked workflows get full tool access.
            read_only = bool((item.get("workflow") or {}).get("edit_lock"))
            sid = self._bridge.create_session(model=resolved_model, read_only=read_only)
            self._sessions[item_id] = sid
            try:
                self._store.set_session(item_id, sid)
            except Exception as exc:  # noqa: BLE001 — non-fatal persist failure
                log.warning("persist session for item %s failed: %s", item_id, exc)

        steps = list(item["workflow"]["steps"])  # ordered by `order`
        step_index = int(item.get("current_step_order", 0))
        if step_index >= len(steps):
            return {"status": "done"}
        step = steps[step_index]

        prompt = self._build_prompt(item, step)
        try:
            result = self._bridge.prompt(sid, prompt)
        except Exception as exc:  # noqa: BLE001 — retry/park on bridge failure
            return self._handle_failed_step(item_id, f"bridge error: {exc}")

        text = extract_text(result)
        if not result.get("ok") or not text:
            reason = str(result.get("error", "empty/refused response"))
            return self._handle_failed_step(item_id, reason)

        # Decision #2: prompt flags it needs user input.
        if text.startswith(NEEDS_INPUT_FLAG):
            questions = text[len(NEEDS_INPUT_FLAG) :].strip()
            self._store.set_status(
                item_id,
                "waiting_input",
                notes="awaiting user input",
                questions=questions or reason_fallback(result),
            )
            # Persist EACH question as its own root message (#26) so Clarification
            # shows individually-answerable threads, not one unactionable blob.
            if hasattr(self._store, "append_questions"):
                try:
                    self._store.append_questions(
                        item_id,
                        questions or reason_fallback(result),
                    )
                except Exception as exc:  # noqa: BLE001 — non-fatal persist failure
                    log.warning(
                        "persist question threads for %s failed: %s", item_id, exc
                    )
            return {"status": "waiting_input"}

        # Persist the assistant turn into the idea's durable chat store (#22).
        # The workflow session may be GC'd later; this keeps every output saved.
        if hasattr(self._store, "append_chat"):
            try:
                self._store.append_chat(item_id, "agent", text)
            except Exception as exc:  # noqa: BLE001 — non-fatal persist failure
                log.warning("persist agent chat for item %s failed: %s", item_id, exc)

        # Success → advance to the next step.
        self._store.advance_step(item_id, step.get("stage_key") or "")
        progressed = self._store.get_item(item_id)
        if progressed and int(progressed.get("current_step_order", 0)) >= len(steps):
            self._store.set_status(item_id, "done", notes="all workflow steps done")
            return {"status": "done"}
        self._store.set_status(item_id, "queued")
        return {"status": "queued"}

    def _handle_failed_step(self, item_id: int, reason: str) -> dict:
        """Retry policy (decision #3): up to STEP_RETRY_LIMIT then park."""
        retries = self._store.bump_retry(item_id)
        if retries >= STEP_RETRY_LIMIT:
            self._store.set_status(
                item_id,
                "waiting_input",
                notes=f"[step failed after {STEP_RETRY_LIMIT} retries] needs review",
                questions=reason,
            )
            return {"status": "waiting_input"}
        self._store.set_status(
            item_id, "queued", notes=f"step failed ({retries}/{STEP_RETRY_LIMIT})"
        )
        return {"status": "queued", "retry": retries}

    def _build_prompt(self, item: dict, step: dict) -> str:
        """Fill placeholders + append the NEEDS_INPUT output contract."""
        idea = item["idea"]
        tpl = step.get("prompt_template") or ""
        fills = {
            "idea_id": str(idea["id"]),
            "idea_title": (idea.get("title") or "").strip(),
            "idea_body": (idea.get("body") or "").strip(),
            "research_notes": (idea.get("research_notes") or "").strip(),
        }
        prompt = tpl
        for k, v in fills.items():
            prompt = prompt.replace(f"{{{k}}}", str(v))
        # Full idea context (#26): body, plan steps, and every prior Q&A — so
        # resumed runs after an answer don't contradict earlier clarifications.
        extra = ""
        try:
            from .workflow_db import build_idea_context as _ctx

            extra = _ctx(idea["id"])
        except Exception:  # noqa: BLE001 — context is best-effort, never fatal
            extra = ""
        contract = (
            "\n\nOutput contract: if you need user input to continue, your final "
            "message MUST start with `NEEDS_INPUT:` followed by a concise list of "
            "questions or clarifications. Otherwise state the result plainly."
        )
        return prompt + (f"\n\n[IDEA CONTEXT]\n{extra}" if extra else "") + contract

    # --- worker loop ------------------------------------------------------

    def tick(self) -> dict | None:
        """One poll: if lock free, run the next runnable step."""
        try:
            lock_free = self._lock_free_check()
        except Exception as exc:  # noqa: BLE001 — bridge unavailable
            return {"unreachable": True, "error": str(exc)}
        if not lock_free:
            self.state.last_tick_at = _now_iso()
            return None
        item = self._store.claim_next_runnable_item()
        if item is None:
            self.state.last_tick_at = _now_iso()
            return {"idle": True}
        self.state.current_item_id = item["id"]
        result = self.run_next_step(item["id"])
        self.state.last_tick_at = _now_iso()
        return {"item_id": item["id"], "result": result}

    def run(self, stop_event: threading.Event | None = None) -> None:
        """The worker loop (single global). Stops after MAX_CONSECUTIVE_FAILURES."""
        failures = 0
        self.state.status = "running"
        # Idempotent resume on restart: any item stuck in "running" from a
        # previous process/worker is re-queued so it can be picked up again
        # (decision A). Also clear the in-memory session handle for those.
        self._resume_stuck_items()
        while True:
            if stop_event is not None and stop_event.is_set():
                break
            outcome = self.tick()
            if outcome is not None and outcome.get("unreachable"):
                failures += 1
                self.state.consecutive_failures = failures
                if failures >= self.max_failures:
                    self.state.status = "stopped"
                    return
            else:
                failures = 0
                self.state.consecutive_failures = 0
            time.sleep(self.poll_interval)

    def _resume_stuck_items(self) -> None:
        """Re-queue items left 'running' by a prior worker (crash/restart).

        The DB store owns the query (requeue ALL running → queued); here we only
        drop in-memory session handles so fresh sessions are created on resume."""
        if hasattr(self._store, "requeue_stuck_running"):
            try:
                self._store.requeue_stuck_running()
            except Exception as exc:  # noqa: BLE001 — best-effort on startup
                log.warning("requeue stuck running items failed: %s", exc)
        self._sessions.clear()

    def start(self, stop_event: threading.Event | None = None) -> None:
        self.run(stop_event)


def extract_text(result: dict) -> str:
    """Extract assistant text from a prompt result (best-effort)."""
    content = result.get("content") or ""
    if isinstance(content, list):
        return " ".join(
            p.get("text", "") for p in content if isinstance(p, dict)
        ).strip()
    if isinstance(content, str) and content.strip():
        return content.strip()
    msg = result.get("message")
    if isinstance(msg, dict):
        c = msg.get("content") or ""
        if isinstance(c, list):
            return " ".join(p.get("text", "") for p in c if isinstance(p, dict)).strip()
        return str(c).strip() if c else ""
    last = result.get("last_run")
    if isinstance(last, dict):
        return extract_text(last)
    return ""


def reason_fallback(result: dict) -> str:
    """A short fallback note when NEEDS_INPUT has no questions text."""
    err = result.get("error") or "step asked for user input"
    return f"See the last response: {err}" if isinstance(err, str) else str(err)


# ---------------------------------------------------------------------------
# Worker lifecycle singleton (module-level, mirrors autopilot_db pattern)
# ---------------------------------------------------------------------------


_engine: WorkflowEngine | None = None
_worker_thread: threading.Thread | None = None
_stop_event: threading.Event | None = None


def get_default_engine() -> WorkflowEngine:
    """Lazy build the production engine (real bridge + Django store)."""
    global _engine
    if _engine is None:
        from .workflow_db import (
            DbWorkflowStore,
            RequestsBridgeWithLock,
        )

        def _lock_free() -> bool:
            return requests_lock_free()

        def _model_switch_allowed() -> bool:
            # A model override switches LM Studio's loaded model — only safe when
            # the whole stack is idle (no TUI/web/batch generation on another
            # endpoint). The bridge synthesizes busy from recent session JSONL.
            try:
                body = _lock_state()
                arb = body.get("arbitration") or {}
                return not bool(arb.get("busy"))
            except Exception:  # noqa: BLE001 — treat unknown as busy (safe)
                return False

        _engine = WorkflowEngine(
            store=DbWorkflowStore(),
            bridge=RequestsBridgeWithLock(),
            lock_free_check=_lock_free,
            model_switch_allowed=_model_switch_allowed,
        )
    return _engine


def _lock_state() -> dict:
    """Query the bridge /api/lock → full state (raises BridgeUnreachable)."""
    from .bridge_client import get as bg_get

    return bg_get("/api/lock")


def requests_lock_free() -> bool:
    """Query the bridge /api/lock → free? (raises BridgeUnreachable on failure)."""
    body = _lock_state()
    st = body.get("state") or body.get("status") or {}
    return not bool(st.get("held"))


def ensure_worker_running() -> dict:
    """Start the worker loop if it is stopped (restartable from admin page)."""
    global _worker_thread, _stop_event
    engine = get_default_engine()
    if (
        _worker_thread is not None
        and _worker_thread.is_alive()
        and engine.state.status == "running"
    ):
        return {"status": "running", "already_running": True}
    # (re)start a fresh loop thread.
    _stop_event = threading.Event()
    _worker_thread = threading.Thread(
        target=engine.start, args=(_stop_event,), daemon=True
    )
    _worker_thread.start()
    engine.state.status = "running"
    return {"status": "running", "started": True}


def stop_worker() -> dict:
    """Stop the worker loop (admin control)."""
    if _stop_event is not None and _worker_thread is not None:
        _stop_event.set()
        _worker_thread.join(timeout=5)
    engine = get_default_engine()
    engine.state.status = "stopped"
    return {"status": "stopped", "stopped": True}


def worker_status() -> dict:
    """Current worker state for the admin page."""
    engine = get_default_engine()
    alive = (
        _worker_thread is not None and _worker_thread.is_alive()
    ) or engine.state.status == "running"
    return {
        "status": engine.state.status,
        "alive": bool(alive),
        "consecutive_failures": engine.state.consecutive_failures,
        "current_item_id": engine.state.current_item_id,
        "last_tick_at": engine.state.last_tick_at or "",
    }
