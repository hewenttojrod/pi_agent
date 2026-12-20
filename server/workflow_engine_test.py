"""Workflow engine unit tests (pure Python, no Django/DB/LLM needed).

Fake store + fake bridge exercise the per-step runner, NEEDS_INPUT detection,
retry-3-then-park policy, and worker lifecycle. Run inside the api container:

    docker exec prvd_framework-api-1 python /modules/pi_agent/server/workflow_engine_test.py
"""

from __future__ import annotations

import threading
import time

from workflow_engine import (
    STEP_RETRY_LIMIT,
    WorkflowEngine,
)

PASS = 0
FAIL = 0
FAILURES: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  [ok]   {name}")
    else:
        FAIL += 1
        FAILURES.append(name + (f" — {detail}" if detail else ""))
        print(f"  [FAIL] {name}  {detail}")


class FakeStore:
    """In-memory store seeded with queue items."""

    def __init__(self, items: list[dict]) -> None:
        self.items = {
            i["id"]: dict(i) for i in items
        }  # deep-ish copy of top-level keys (nested workflow/idea shared)
        import copy

        self._orig = copy.deepcopy(items)

    def next_runnable_item(self) -> dict | None:
        queued = [v for v in self.items.values() if v["status"] == "queued"]
        queued.sort(key=lambda x: x["id"])
        return queued[0] if queued else None

    def claim_next_runnable_item(self) -> dict | None:
        # Same as next_runnable_item but ALSO marks the item running (lockout).
        it = self.next_runnable_item()
        if it is not None:
            self.items[it["id"]]["status"] = "running"
        return it

    def set_session(self, item_id: int, session_id: str) -> None:
        self.items[item_id]["session_id"] = session_id

    def requeue_stuck_running(self) -> int:
        n = 0
        for v in list(self.items.values()):
            if v["status"] == "running":
                v["status"] = "queued"
                n += 1
        return n

    def get_item(self, item_id: int) -> dict | None:
        return self.items.get(item_id)

    def set_status(
        self,
        item_id: int,
        status: str,
        notes: str = "",
        questions: str = "",
    ) -> None:
        it = self.items[item_id]
        it["status"] = status
        if notes:
            it.setdefault("notes", "")
        if questions:
            it["waiting_input_questions"] = questions

    def advance_step(self, item_id: int, step_key: str) -> None:
        it = self.items[item_id]
        it["current_step_order"] += 1
        if step_key:
            it["last_completed_step"] = step_key
        it["turns_run"] += 1
        it["retries_on_current_step"] = 0
        # claim already flipped to running; success re-queues via set_status.
        self.set_status(item_id, "queued")

    def bump_retry(self, item_id: int) -> int:
        it = self.items[item_id]
        it["retries_on_current_step"] += 1
        return it["retries_on_current_step"]


class FakeBridge:
    """Configurable bridge: scripted prompt results per call."""

    def __init__(self, responses: list | None = None) -> None:
        self.responses = responses or []
        self.calls = []  # (session_id, message)
        self.created_sessions = 0
        self.sessions_created = []

    def create_session(self, model: str | None = None, read_only: bool = False) -> str:
        self.created_sessions += 1
        self.sessions_created.append((model, read_only))
        return f"s-{self.created_sessions}"

    def prompt(self, session_id: str, message: str) -> dict:
        self.calls.append((session_id, message))
        if self.responses:
            r = self.responses.pop(0)
            if isinstance(r, Exception):
                raise r
            return r
        return {"ok": True, "content": "step done"}


def _item(
    id: int,
    steps=3,
    status="queued",
    current_step_order=0,
    edit_lock=False,
) -> dict:
    wf_steps = [
        {
            "id": 100 + s,
            "order": s,
            "name": f"s{s}",
            "stage_key": f"step-{s}",
            "prompt_template": (f"Idea #{{idea_id}}: {{idea_title}}\nStage {s}"),
        }
        for s in range(1, steps + 1)
    ]
    return {
        "id": id,
        "status": status,
        "session_id": "",
        "current_step_order": current_step_order,
        "last_completed_step": "",
        "waiting_input_questions": "",
        "retries_on_current_step": 0,
        "turns_run": 0,
        "lm_model": "",
        "workflow": {
            "id": 1,
            "name": "wf",
            "edit_lock": edit_lock,
            "steps": wf_steps,
        },
        "idea": {
            "id": id,
            "title": f"idea {id}",
            "body": "do the thing",
            "research_notes": "",
        },
    }


# ---------------------------------------------------------------------------
# per-step runner
# ---------------------------------------------------------------------------


def test_success_advances() -> None:
    store = FakeStore([_item(1)])
    bridge = FakeBridge()
    eng = WorkflowEngine(store, bridge)
    result = eng.run_next_step(1)
    check("step advances on success", result["status"] == "queued")
    check(
        "current_step_order bumped",
        store.items[1]["current_step_order"] == 1,
    )
    check(
        "session created once + reused",
        bridge.created_sessions == 1 and len(bridge.calls) == 1,
    )


def test_model_override_passed_to_session_create() -> None:
    # Per-item lm_model wins; session creation forwards it to the bridge.
    item = _item(7)
    item["lm_model"] = "qwen3.8-flash-next-gsq-rco-coder"
    store = FakeStore([item])
    bridge = FakeBridge()
    eng = WorkflowEngine(store, bridge)
    eng.run_next_step(7)
    check(
        "session created with the item's model override",
        len(bridge.sessions_created) == 1
        and bridge.sessions_created[0][0] == "qwen3.8-flash-next-gsq-rco-coder",
        # locked workflows must ALSO spawn read-only sessions (see below)
    )


def test_arbitration_defers_model_switch_when_busy() -> None:
    # A model override would switch the loaded LM — defer (leave queued) while
    # another endpoint/TUI is busy, so we never kill an in-flight generation.
    item = _item(11)
    item["lm_model"] = "qwen3.8-flash-next-gsq-rco-coder"
    store = FakeStore([item])
    bridge = FakeBridge()
    eng = WorkflowEngine(store, bridge, model_switch_allowed=lambda: False)
    result = eng.run_next_step(11)
    check(
        "deferred when busy (no session created, still queued)",
        result["status"] == "queued" and bool(result.get("deferred")),
    )
    check("no bridge session spawned on defer", len(bridge.sessions_created) == 0)


def test_no_defer_without_model_override() -> None:
    # No override (default/loaded model): the arbitration gate is irrelevant —
    # runs proceed even if the predicate says busy.
    item = _item(12)
    store = FakeStore([item])
    bridge = FakeBridge()
    eng = WorkflowEngine(store, bridge, model_switch_allowed=lambda: False)
    result = eng.run_next_step(12)
    check(
        "non-override run proceeds regardless of busy",
        result["status"] == "queued" and not bool(result.get("deferred")),
    )
    check("session created for non-override item", len(bridge.sessions_created) == 1)


def test_model_from_workflow_fallback() -> None:
    # No per-item override → workflow-level lm_model is used.
    item = _item(9)
    item["lm_model"] = ""
    item["workflow"]["lm_model"] = "zai-org/glm-4.7-flash"
    store = FakeStore([item])
    bridge = FakeBridge()
    eng = WorkflowEngine(store, bridge)
    eng.run_next_step(9)
    check(
        "workflow-level model fallback passed to create_session",
        len(bridge.sessions_created) == 1
        and bridge.sessions_created[0][0] == "zai-org/glm-4.7-flash",
    )


def test_locked_workflow_spawns_read_only_session() -> None:
    # A LOCKED workflow's item must spawn a READ-ONLY session (#25): the running
    # model can prompt/respond/research + emit questions & plan output, but cannot
    # edit files or mutate the project (mutating tools excluded in the bridge).
    locked = _item(11, edit_lock=True)
    store = FakeStore([locked])
    bridge = FakeBridge()
    eng = WorkflowEngine(store, bridge)
    eng.run_next_step(11)
    check(
        "locked workflow spawns read-only session",
        len(bridge.sessions_created) == 1 and bridge.sessions_created[0][1] is True,
    )

    # Unlocked workflows keep full tool access (read_only=False).
    unlocked = _item(12, edit_lock=False)
    store2 = FakeStore([unlocked])
    bridge2 = FakeBridge()
    eng2 = WorkflowEngine(store2, bridge2)
    eng2.run_next_step(12)
    check(
        "unlocked workflow spawns full-access session",
        len(bridge2.sessions_created) == 1 and bridge2.sessions_created[0][1] is False,
    )


def test_needs_input_parks() -> None:
    store = FakeStore([_item(2)])
    bridge = FakeBridge(
        [{"ok": True, "content": "NEEDS_INPUT: which framework? (a/b/c)"}]
    )
    eng = WorkflowEngine(store, bridge)
    result = eng.run_next_step(2)
    check("NEEDS_INPUT parks item", result["status"] == "waiting_input")
    check(
        "questions stored",
        store.items[2]["waiting_input_questions"] == "which framework? (a/b/c)",
        str(store.items[2].get("waiting_input_questions")),
    )
    # step NOT advanced
    check(
        "step not advanced",
        store.items[2]["current_step_order"] == 0,
    )


def test_empty_response_retries_then_parks() -> None:
    store = FakeStore([_item(3)])
    bridge = FakeBridge(
        [
            {"ok": True, "content": ""},  # empty → retry 1
            {"ok": True, "error": "boom"},  # failed → retry 2 (no ok)
            {"ok": False, "error": "refused"},  # failed → park after 3rd
        ]
    )
    eng = WorkflowEngine(store, bridge)
    r1 = eng.run_next_step(3)
    check("retry 1 keeps queued", r1["status"] == "queued")
    r2 = eng.run_next_step(3)
    check("retry 2 keeps queued", r2["status"] == "queued")
    r3 = eng.run_next_step(3)
    check(
        "after STEP_RETRY_LIMIT parks for review",
        r3["status"] == "waiting_input",
    )
    check(
        "retry count capped at limit",
        store.items[3]["retries_on_current_step"] >= STEP_RETRY_LIMIT,
    )


def test_bridge_exception_parks() -> None:
    store = FakeStore([_item(4)])
    bridge = FakeBridge(
        [
            RuntimeError("bridge down"),
            RuntimeError("bridge down"),
            RuntimeError("bridge down"),
        ]
    )
    eng = WorkflowEngine(store, bridge)
    r: dict | None = None
    for _ in range(3):
        r = eng.run_next_step(4)
    check(
        "bridge exception → park after 3 retries",
        store.items[4]["status"] == "waiting_input",
        str(r),
    )


def test_last_step_done() -> None:
    # item at step index 2 of a 3-step workflow (1-based last) — advance past end.
    store = FakeStore([_item(5, steps=3, current_step_order=2)])
    bridge = FakeBridge()
    eng = WorkflowEngine(store, bridge)
    r = eng.run_next_step(5)
    check("final step → done", r["status"] == "done")


def test_claim_lockout_two_workers_same_item() -> None:
    """Regression: two workers must not both prompt the same queued item.

    claim_next_runnable_item flips status to 'running', so a second worker's
    claim sees no queued items — exactly one generation per item (the bug that
    caused concurrent LM Studio prompts in live E2E)."""
    store = FakeStore([_item(7)])
    # Worker A atomically claims item 7 → status flips to "running" before
    # the long, lock-gated prompt (the single-worker lockout).
    claimed_a = store.claim_next_runnable_item()
    check("worker A sees a queued item", claimed_a is not None)
    check(
        "claimed item marked running",
        store.items[7]["status"] == "running",
    )
    # Worker B (second process) tries to claim mid-prompt: nothing left queued.
    none_b = store.next_runnable_item()
    check(
        "worker B cannot claim while A holds it running",
        none_b is None,
        str(none_b),
    )


# ---------------------------------------------------------------------------
# worker loop / lifecycle
# ---------------------------------------------------------------------------


def test_worker_stops_after_max_failures() -> None:
    store = FakeStore([])  # empty queue — but lock check raises (bridge down)
    bridge = FakeBridge()

    def lock_free():
        raise RuntimeError("lock unreachable")

    eng = WorkflowEngine(
        store, bridge, lock_free_check=lock_free, poll_interval=0.001, max_failures=3
    )
    stop = threading.Event()
    t = threading.Thread(target=eng.run, args=(stop,), daemon=True)
    t.start()
    deadline = time.time() + 5
    while eng.state.status == "running" and time.time() < deadline:
        time.sleep(0.05)
    check("worker stops after max failures", eng.state.status == "stopped")


def test_worker_recovers_when_lock_free() -> None:
    store = FakeStore([_item(6)])
    bridge = FakeBridge()
    lock_state = {"held": True}  # busy initially

    def lock_free():
        return not lock_state["held"]

    eng = WorkflowEngine(store, bridge, lock_free_check=lock_free, poll_interval=0.001)
    stop = threading.Event()

    def run_in_thread():
        eng.run(stop)

    t = threading.Thread(target=run_in_thread, daemon=True)
    t.start()
    time.sleep(0.05)  # worker sees lock busy → no step
    check(
        "busy lock → no prompt yet",
        len(bridge.calls) == 0,
        str(len(bridge.calls)),
    )
    lock_state["held"] = False  # LM free now
    time.sleep(0.2)
    stop.set()
    t.join(timeout=5)
    check(
        "worker ran the next step when lock freed",
        len(bridge.calls) >= 1,
    )
    check("item advanced", store.items[6]["current_step_order"] >= 1)


# ---------------------------------------------------------------------------


def main() -> None:
    test_success_advances()
    test_model_override_passed_to_session_create()
    test_arbitration_defers_model_switch_when_busy()
    test_no_defer_without_model_override()
    test_model_from_workflow_fallback()
    test_needs_input_parks()
    test_empty_response_retries_then_parks()
    test_bridge_exception_parks()
    test_last_step_done()
    test_claim_lockout_two_workers_same_item()
    test_worker_stops_after_max_failures()
    test_worker_recovers_when_lock_free()

    print(f"\nPASS {PASS} / FAIL {FAIL}")
    if FAIL:
        print("FAILURES:")
        for f in FAILURES:
            print("  -", f)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
