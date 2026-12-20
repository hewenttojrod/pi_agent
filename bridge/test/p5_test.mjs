#!/usr/bin/env node
/**
 * P5 unit tests: idle.mjs, queue.mjs, autopilot.mjs.
 * Run: node test/p5_test.mjs
 */
import { isIdle, gatherSignals, DEFAULT_IDLE_SECS } from "../idle.mjs";
import { createQueue } from "../queue.mjs";
import { createAutopilot, DEFAULT_DUTY_PROMPT } from "../autopilot.mjs";
import assert from "node:assert";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";

let pass = 0,
  fail = 0;
function check(name, cond) {
  if (cond) {
    pass++;
    console.log(`  PASS ${name}`);
  } else {
    fail++;
    console.error(`  FAIL ${name}`);
  }
}

// ─── idle.mjs ───────────────────────────────────────────────────────────────────
console.log("\n═══ idle.mjs ═══");

// T1: All signals green → idle
{
  const r = isIdle(
    {
      lockFree: true,
      sessionAgeSec: 999,
      activeModel: "qwen",
      activeBgTasks: 0,
    },
    { idleSecs: 120 },
  );
  check("all green → idle", r.idle === true && r.reasons.length === 0);
}

// T2: Lock held → not idle
{
  const r = isIdle({
    lockFree: false,
    sessionAgeSec: 999,
    activeModel: "qwen",
    activeBgTasks: 0,
  });
  check(
    "lock held → not idle",
    r.idle === false && r.reasons.includes("lm_lock_held"),
  );
}

// T3: Recent activity → not idle
{
  const r = isIdle({
    lockFree: true,
    sessionAgeSec: 30,
    activeModel: "qwen",
    activeBgTasks: 0,
  });
  check(
    "recent activity → not idle",
    r.idle === false && r.reasons.some((x) => x.startsWith("recent_activity")),
  );
}

// T4: No model → not idle
{
  const r = isIdle({
    lockFree: true,
    sessionAgeSec: 999,
    activeModel: null,
    activeBgTasks: 0,
  });
  check(
    "no model → not idle",
    r.idle === false && r.reasons.includes("no_model_loaded"),
  );
}

// T5: Bg tasks → not idle
{
  const r = isIdle({
    lockFree: true,
    sessionAgeSec: 999,
    activeModel: "qwen",
    activeBgTasks: 3,
  });
  check(
    "bg tasks → not idle",
    r.idle === false && r.reasons.some((x) => x.startsWith("active_bg_tasks")),
  );
}

// T6: Boundary — sessionAgeSec == idleSecs → NOT idle (strictly less)
{
  const r = isIdle(
    {
      lockFree: true,
      sessionAgeSec: 120,
      activeModel: "qwen",
      activeBgTasks: 0,
    },
    { idleSecs: 120 },
  );
  check("boundary 120s → not idle", r.idle === false);
}

// T7: Boundary — sessionAgeSec = idleSecs + 1 → idle
{
  const r = isIdle(
    {
      lockFree: true,
      sessionAgeSec: 121,
      activeModel: "qwen",
      activeBgTasks: 0,
    },
    { idleSecs: 120 },
  );
  check("boundary 121s → idle", r.idle === true);
}

// T8: Multiple reasons
{
  const r = isIdle({
    lockFree: false,
    sessionAgeSec: 5,
    activeModel: null,
    activeBgTasks: 2,
  });
  check("multiple reasons", r.idle === false && r.reasons.length === 4);
}

// T9: gatherSignals with injected deps (no real I/O, no model)
{
  const r = await gatherSignals({
    lockFree: true,
    sessionsDir: "/nonexistent",
    fetchModel: false,
    activeBgTasks: 0,
    nowMs: Date.now(),
  });
  check(
    "gatherSignals no model",
    r.lockFree === true && r.activeModel === null,
  );
}

// ─── queue.mjs ───────────────────────────────────────────────────────────────────
console.log("\n═══ queue.mjs ═══");

// Use a temp file for the queue
const tmpQueue = path.join(os.tmpdir(), `p5-queue-${Date.now()}.json`);

// T10: Enqueue + claim (FIFO)
{
  const q = createQueue({ path: tmpQueue });
  const j1 = q.enqueue(1);
  const j2 = q.enqueue(2);
  check(
    "enqueue returns job",
    j1?.id?.startsWith("q_") && j2?.id?.startsWith("q_"),
  );
  const c1 = q.claim();
  check("claim oldest first", c1?.ideaId === 1 && c1.status === "running");
  const c2 = q.claim();
  check("claim next", c2?.ideaId === 2);
  fs.unlinkSync(tmpQueue);
}

// T11: Dedupe
{
  const q = createQueue({ path: tmpQueue });
  q.enqueue(5);
  const dup = q.enqueue(5);
  check("dedupe: second enqueue → null", dup === null);
  fs.unlinkSync(tmpQueue);
}

// T12: Restart recovery (running → queued)
{
  const q = createQueue({ path: tmpQueue });
  q.enqueue(10);
  q.claim(); // → running
  fs.writeFileSync(
    tmpQueue,
    JSON.stringify({
      jobs: [{ id: "q_test", ideaId: 10, status: "running", enqueuedAt: 1 }],
    }),
  );
  // Simulate restart
  const q2 = createQueue({ path: tmpQueue });
  const s = q2.state();
  check("restart: running → queued", s.jobs[0].status === "queued");
  fs.unlinkSync(tmpQueue);
}

// T13: finish + cancel
{
  const q = createQueue({ path: tmpQueue });
  const j = q.enqueue(20);
  q.claim();
  q.finish(j.id, "done", "settled");
  const s = q.state();
  check(
    "finish: done",
    s.jobs[0].status === "done" && s.jobs[0].outcome === "settled",
  );
  const j2 = q.enqueue(21);
  q.cancel(j2.id);
  check(
    "cancel: queued → cancelled",
    q.state().jobs.find((x) => x.id === j2.id).status === "cancelled",
  );
  fs.unlinkSync(tmpQueue);
}

// T14: resetRunning
{
  const q = createQueue({ path: tmpQueue });
  q.enqueue(30);
  q.claim();
  const n = q.resetRunning();
  check("resetRunning: 1", n === 1 && q.state().jobs[0].status === "cancelled");
  fs.unlinkSync(tmpQueue);
}

// T15: prune
{
  const q = createQueue({ path: tmpQueue, now: Date.now() });
  const j = q.enqueue(40);
  q.claim();
  q.finish(j.id, "done");
  // Simulate old job
  fs.writeFileSync(
    tmpQueue,
    JSON.stringify({
      jobs: [
        { id: "old", ideaId: 99, status: "done", enqueuedAt: 1, finishedAt: 1 },
      ],
    }),
  );
  const q2 = createQueue({ path: tmpQueue });
  const pruned = q2.prune(1000); // 1s max age
  check("prune old jobs", pruned === 1);
  fs.unlinkSync(tmpQueue);
}

// ─── autopilot.mjs ──────────────────────────────────────────────────────────────
console.log("\n═══ autopilot.mjs ═══");

// T16: createAutopilot defaults
{
  const ap = createAutopilot({
    queue: createQueue({ path: "/tmp/p5-ap-" + Date.now() + ".json" }),
    idleDeps: {
      lockFree: true,
      sessionsDir: "/nonexistent",
      activeModel: "qwen",
    },
  });
  check("defaults: disabled", ap.config.enabled === false);
  check("defaults: pollInterval 60", ap.config.pollIntervalSec === 60);
  check("defaults: maxJobsPerHour 1", ap.config.maxJobsPerHour === 1);
  const r = await ap.pump();
  check("pump disabled → skipped", r.skipped === "disabled");
}

// T17: pump when not idle
{
  const q = createQueue({ path: "/tmp/p5-ap2-" + Date.now() + ".json" });
  const ap = createAutopilot({
    enabled: true,
    queue: q,
    idleDeps: {
      lockFree: false,
      sessionsDir: "/nonexistent",
      activeModel: "qwen",
      activeBgTasks: 0,
      nowMs: Date.now(),
    },
  });
  const r = await ap.pump();
  check(
    "pump not idle → skipped",
    r.skipped === "not_idle" && r.reasons.includes("lm_lock_held"),
  );
}

// T18: pump when no draft ideas (mock fetch)
{
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url.includes("/ideas?status=draft")) {
      return { ok: true, json: async () => ({ ideas: [] }) };
    }
    return origFetch(url);
  };
  const q = createQueue({ path: "/tmp/p5-ap3-" + Date.now() + ".json" });
  const ap = createAutopilot({
    enabled: true,
    queue: q,
    idleDeps: {
      lockFree: true,
      sessionsDir: "/nonexistent",
      activeModel: "qwen",
      activeBgTasks: 0,
      nowMs: Date.now() + 999_000,
    },
  });
  const r = await ap.pump();
  globalThis.fetch = origFetch;
  check("pump no drafts → skipped", r.skipped === "no_draft_ideas");
}

// T19: pump picks idea + no sessionManager → failed
{
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (url.includes("/ideas?status=draft")) {
      return {
        ok: true,
        json: async () => ({
          ideas: [
            {
              id: 42,
              title: "Test",
              priority: 5,
              createdAt: "2026-10-21T00:00:00Z",
            },
          ],
        }),
      };
    }
    return origFetch(url);
  };
  const q = createQueue({ path: "/tmp/p5-ap4-" + Date.now() + ".json" });
  const ap = createAutopilot({
    enabled: true,
    queue: q,
    sessionManager: null,
    idleDeps: {
      lockFree: true,
      sessionsDir: "/nonexistent",
      activeModel: "qwen",
      activeBgTasks: 0,
      nowMs: Date.now() + 999_000,
    },
  });
  const r = await ap.pump();
  globalThis.fetch = origFetch;
  check(
    "pump no sessionMgr → failed",
    r.outcome === "failed" && r.ideaId === 42,
  );
}

// T20: rate limiting
{
  const q = createQueue({ path: "/tmp/p5-ap5-" + Date.now() + ".json" });
  // Pre-populate with a recent finished job
  const now = Date.now();
  const j99 = q.enqueue(99);
  q.claim();
  q.finish(j99.id, "done", "settled");
  // Override finishedAt to be recent
  const raw = JSON.parse(fs.readFileSync(q.path, "utf8"));
  raw.jobs[0].finishedAt = now - 10_000; // 10s ago
  fs.writeFileSync(q.path, JSON.stringify(raw));
  const q2 = createQueue({ path: q.path });
  const ap = createAutopilot({
    enabled: true,
    queue: q2,
    maxJobsPerHour: 1,
    idleDeps: {
      lockFree: true,
      sessionsDir: "/nonexistent",
      activeModel: "qwen",
      activeBgTasks: 0,
      nowMs: Date.now() + 999_000,
    },
  });
  const r = await ap.pump();
  check("rate limited → skipped", r.skipped === "rate_limited");
}

// T21: start/stop lifecycle
{
  const q = createQueue({ path: "/tmp/p5-ap6-" + Date.now() + ".json" });
  const ap = createAutopilot({
    enabled: false,
    pollIntervalSec: 9999,
    queue: q,
  });
  const s = ap.start();
  check("start: enabled", ap.config.enabled === true);
  const r = ap.stop();
  check("stop: disabled", ap.config.enabled === false);
}

// T22: DEFAULT_DUTY_PROMPT is non-empty and mentions ideas
{
  check(
    "duty prompt non-empty",
    DEFAULT_DUTY_PROMPT.length > 50 && DEFAULT_DUTY_PROMPT.includes("ideas"),
  );
}

// Cleanup
for (const f of fs
  .readdirSync(os.tmpdir())
  .filter((f) => f.startsWith("p5-"))) {
  try {
    fs.unlinkSync(path.join(os.tmpdir(), f));
  } catch {}
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
