"""pi_agent autopilot service tests (deadline / stop_at semantics).

Pure-Python: fake bridge + fake progress reader, no Django/DB/LLM needed.
Run inside the api container (has `requests`):

    docker exec prvd_framework-api-1 python /modules/pi_agent/server/autopilot_test.py
"""

from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta

from autopilot import TERMINAL_STATUSES, AutopilotService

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


class FakeBridge:
    def __init__(self, delay: float = 0.0) -> None:
        self.delay = delay
        self.prompt_calls = 0

    def create_session(self) -> str:
        return "s-fake"

    def prompt(self, session_id: str, message: str) -> dict:
        self.prompt_calls += 1
        if self.delay:
            time.sleep(self.delay)
        return {"ok": True}

    def close(self, session_id: str) -> None:
        pass


class FakeProgress:
    def __init__(self, done: int, total: int) -> None:
        self.done = done
        self.total = total

    def progress(self, idea_id: int) -> dict:
        status = "completed" if self.total and self.done >= self.total else "draft"
        return {"done": self.done, "total": self.total, "status": status}

    def idea_prompt(self, idea_id: int) -> str:
        return f"work on idea {idea_id}"


def iso(dt: datetime) -> str:
    return dt.isoformat()


print("== T1: enqueue stop_at validation ==")
svc = AutopilotService(FakeBridge(), FakeProgress(0, 2))
try:
    svc.enqueue(101, 5, iso(datetime.now(UTC) - timedelta(seconds=10)))
    check("past stop_at rejected", False, "no exception raised")
except ValueError as e:
    check("past stop_at rejected", "future" in str(e), str(e))
try:
    svc.enqueue(101, 5, "not-a-date")
    check("garbage stop_at rejected", False, "no exception raised")
except ValueError as e:
    check("garbage stop_at rejected", "ISO" in str(e), str(e))
run = svc.enqueue(101, 5, iso(datetime.now(UTC) + timedelta(hours=1)))
check("future stop_at stored (normalized ISO)", bool(run.stop_at), str(run.stop_at))
run2 = svc.reset() or svc.enqueue(102, 5)
check("no stop_at → None", run2.stop_at is None)

print("== T2: expired deadline → stopped before any bridge call ==")
bridge2 = FakeBridge()
svc2 = AutopilotService(bridge2, FakeProgress(0, 2))
svc2.enqueue(201, 5, iso(datetime.now(UTC) + timedelta(seconds=0.2)))
time.sleep(0.5)  # let the deadline pass before the run starts
r2 = svc2.run_idea(201)
check("status=stopped", r2.status == "stopped", r2.status)
check("0 iterations (blocked at gate)", r2.iterations == 0, str(r2.iterations))
check("bridge never called", bridge2.prompt_calls == 0, str(bridge2.prompt_calls))
check(
    "reason mentions stop_at",
    bool(r2.terminal_reason and "stop_at" in r2.terminal_reason),
    str(r2.terminal_reason),
)

print("== T3: deadline mid-loop → stopped after some iterations ==")
svc3 = AutopilotService(FakeBridge(delay=0.4), FakeProgress(0, 5))  # never completes
svc3.enqueue(301, 20, iso(datetime.now(UTC) + timedelta(seconds=1.4)))
r3 = svc3.run_idea(301)
check("status=stopped", r3.status == "stopped", r3.status)
check("some iterations ran (2-6)", 2 <= r3.iterations <= 6, str(r3.iterations))
check("fewer than max_iterations", r3.iterations < 20, str(r3.iterations))
check(
    "reason mentions stop_at",
    bool(r3.terminal_reason and "stop_at" in r3.terminal_reason),
    str(r3.terminal_reason),
)

print(
    "== T4: deadline far future, idea completes → completed (deadline honored, not hit) =="
)
svc4 = AutopilotService(FakeBridge(), FakeProgress(2, 2))  # completes immediately
svc4.enqueue(401, 5, iso(datetime.now(UTC) + timedelta(hours=1)))
r4 = svc4.run_idea(401)
check("status=completed", r4.status == "completed", r4.status)
check("1 iteration", r4.iterations == 1, str(r4.iterations))
check("stop_at preserved in run", bool(r4.stop_at))

print("== T5: to_dict + status() expose stop_at ==")
d = r4.to_dict()
check("to_dict has stop_at key", "stop_at" in d, str(sorted(d.keys())))
st = svc4.status()
check("status() run has stop_at", bool(st["runs"].get("401", {}).get("stop_at")))

print("== T6: stopped is terminal → idea can be re-enqueued ==")
check("'stopped' in TERMINAL_STATUSES", "stopped" in TERMINAL_STATUSES)
try:
    svc2.enqueue(201, 5)  # idea 201 ended 'stopped' → re-queue allowed
    check("re-enqueue after stopped allowed", True)
except ValueError as e:
    check("re-enqueue after stopped allowed", False, str(e))

print("== T7: terminal run is dequeued (no stale queued_count) ==")
# Regression: run_idea used to leave the idea in the pending queue after a
# terminal run, so status() reported queued_count=1 forever (the page header
# showed "1 queued" with a terminal run).
svc7 = AutopilotService(FakeBridge(), FakeProgress(2, 2))  # completes at once
svc7.enqueue(701, 5)
check("queued while pending", svc7.status()["queued_count"] == 1)
r7 = svc7.run_idea(701)
check("run completed", r7.status == "completed", r7.status)
st7 = svc7.status()
check("queue empty after terminal run", st7["queued_count"] == 0, str(st7["queued"]))
check("run still visible in runs map", "701" in st7["runs"])
# re-enqueue works and does not duplicate the queue entry
svc7.enqueue(701, 5)
svc7.run_idea(701)
check("re-run also dequeues", svc7.status()["queued_count"] == 0)

print("== T8: set_enabled toggles and is visible in status() ==")
s8 = svc7
check("enabled by default", s8.status()["enabled"] is True)
s8.set_enabled(False)
check("disable reflected in status()", s8.status()["enabled"] is False)
s8.set_enabled(True)
check("re-enable reflected in status()", s8.status()["enabled"] is True)

print()
print(f"autopilot deadline tests: {PASS} passed, {FAIL} failed")
if FAILURES:
    for f in FAILURES:
        print(f"  FAILED: {f}")
    raise SystemExit(1)
print("ALL PASS")
