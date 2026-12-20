#!/usr/bin/env node
/**
 * bridge_test.mjs — P1 acceptance test for the pi_agent bridge.
 *
 * Drives the HTTP+SSE API end-to-end (the same surface the pvrd module will
 * use), mirroring the P0 RPC spike:
 *   health → create session → state → prompt (gated) + SSE stream
 *   → guard decline round-trip → guard approve round-trip
 *   → set_model / fork → lock released → session stop → crash resilience
 *
 * Spawns the bridge natively on :8091 (no docker needed for this test).
 * Exit 0 = all assertions pass. Transcript: test/out/bridge_test-*.json
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { get as httpGet } from "node:http";
import { homedir } from "node:os";
import path from "node:path";

const HOME = homedir();
const ROOT = path.resolve(import.meta.dirname, "..");
const PORT = Number(process.env.PI_BRIDGE_PORT || 8091);
const BASE = `http://127.0.0.1:${PORT}`;
const MODEL = process.env.SPIKE_MODEL || "qwen/qwen3.8-27b";
const SCRATCH = path.join(HOME, "pi-bridge-test-scratch");
const SCRATCH2 = path.join(HOME, "pi-bridge-test-scratch2");
const SCRATCH3 = path.join(HOME, "pi-bridge-test-scratch3");
const OUT_DIR = path.join(ROOT, "test", "out");

const transcript = {
  startedAt: new Date().toISOString(),
  checks: [],
  events: [],
  notes: [],
};
let passCount = 0;
let failCount = 0;
function check(name, pass, detail = "") {
  transcript.checks.push({
    name,
    pass: !!pass,
    detail: String(detail).slice(0, 400),
  });
  if (pass) passCount++;
  else failCount++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${String(detail).slice(0, 110)}` : ""}`,
  );
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- scratch dirs (non-tmp → guard gate engages) ----
for (const s of [SCRATCH, SCRATCH2, SCRATCH3]) {
  mkdirSync(s, { recursive: true });
  writeFileSync(path.join(s, "marker.txt"), "p1 bridge test scratch\n");
}

// ---- spawn bridge ----
const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
  env: {
    ...process.env,
    PI_BRIDGE_HOST: "127.0.0.1",
    PI_BRIDGE_PORT: String(PORT),
  },
  cwd: SCRATCH,
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.on("data", (d) => process.stdout.write(`[bridge] ${d}`));
server.stderr.on("data", (d) => process.stderr.write(`[bridge:err] ${d}`));

async function j(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data };
}

let sessionId = null;
const sseEvents = [];
let sseStream = null;
function openSSE(since = 0) {
  return new Promise((resolve) => {
    const req = httpGet(
      `${BASE}/api/sessions/${sessionId}/events?since=${since}`,
      (res) => {
        sseStream = res;
        let buf = "";
        res.on("data", (d) => {
          buf += d.toString("utf8");
          let idx;
          while ((idx = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const dataLines = block
              .split("\n")
              .filter((l) => l.startsWith("data: "))
              .map((l) => l.slice(6));
            if (!dataLines.length) continue;
            try {
              const rec = JSON.parse(dataLines.join(""));
              sseEvents.push(rec);
              transcript.events.push(
                rec.type === "message_update"
                  ? { type: "message_update" }
                  : { type: rec.type },
              );
            } catch {}
          }
        });
        resolve(true);
      },
    );
    req.on("error", (e) => {
      transcript.notes.push(`SSE error: ${e.message}`);
      resolve(false);
    });
  });
}
async function waitFor(pred, timeoutMs, what) {
  const start = Date.now();
  let v;
  while (Date.now() - start < timeoutMs) {
    v = await pred();
    if (v) return v;
    await sleep(250);
  }
  transcript.notes.push(`timeout waiting for: ${what}`);
  return null;
}
function lastAssistantText() {
  for (let i = sseEvents.length - 1; i >= 0; i--) {
    const e = sseEvents[i];
    if (e.type === "message_end" && e.message?.role === "assistant") {
      const c = e.message.content;
      if (typeof c === "string") return c;
      if (Array.isArray(c))
        return c
          .filter((b) => b?.type === "text")
          .map((b) => b.text)
          .join("");
    }
  }
  return "";
}
function settledCount() {
  return sseEvents.filter((e) => e.type === "agent_settled").length;
}
async function waitForSettled(before, timeoutMs) {
  return await waitFor(
    () => settledCount() > before,
    timeoutMs,
    "agent_settled after dialog",
  );
}

function finalize(code) {
  try {
    sseStream?.destroy();
    server.kill("SIGTERM");
  } catch {}
  for (const s of [SCRATCH, SCRATCH2, SCRATCH3])
    rmSync(s, { recursive: true, force: true });
  transcript.finishedAt = new Date().toISOString();
  transcript.result = { pass: passCount, fail: failCount, exitCode: code };
  mkdirSync(OUT_DIR, { recursive: true });
  const f = path.join(OUT_DIR, `bridge_test-${Date.now()}.json`);
  writeFileSync(f, JSON.stringify(transcript, null, 2));
  console.log(
    `\n== P1 bridge test: ${passCount} passed, ${failCount} failed ==`,
  );
  console.log(`transcript: ${f}`);
  process.exit(code);
}

const overall = setTimeout(() => {
  check("overall timeout", false, "900s exceeded");
  finalize(1);
}, 900_000);

try {
  // ---- 1. health ----
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) {
    try {
      const h = await j("GET", "/health");
      ok = h.status === 200 && h.data.ok === true;
    } catch {}
    if (!ok) await sleep(250);
  }
  check("bridge /health", ok);
  if (!ok) finalize(1);

  // ---- 2. create session ----
  const create = await j("POST", "/api/sessions", {
    name: "p1-test",
    cwd: SCRATCH,
    model: MODEL,
  });
  sessionId = create.data?.session?.id;
  check(
    "create session",
    create.status === 200 && !!sessionId,
    `id=${sessionId}`,
  );
  check(
    "initial state",
    create.data?.initialState?.success === true,
    `model=${create.data?.initialState?.data?.model?.id}`,
  );
  if (!sessionId) finalize(1);

  // ---- 3. SSE stream + gated prompt ----
  const sseOk = await openSSE(0);
  check("SSE stream open", sseOk);
  const prompt = await j("POST", `/api/sessions/${sessionId}/prompt`, {
    message: "Reply with exactly this text and nothing else: P1-BRIDGE-OK",
  });
  check(
    "prompt accepted (gated)",
    prompt.status === 200 && prompt.data.ok === true,
    `aborted=${prompt.data?.aborted}`,
  );
  const settled = await waitFor(
    () => sseEvents.some((e) => e.type === "agent_settled"),
    300_000,
    "agent_settled",
  );
  check("agent_settled via SSE", settled);
  check(
    "prompt text",
    lastAssistantText().includes("P1-BRIDGE-OK"),
    lastAssistantText().slice(0, 100),
  );
  check(
    "SSE saw text_delta + message_end",
    sseEvents.some((e) => e.type === "message_update") &&
      sseEvents.some((e) => e.type === "message_end"),
  );
  const lockFree = await j("GET", "/api/lock");
  check(
    "lock released after prompt",
    lockFree.data?.free === true,
    JSON.stringify(lockFree.data?.holder ?? {}).slice(0, 80),
  );

  // ---- 3b. handled-disposition prompt (extension command) ----
  // /handoff is an extension command: disposition "handled" means NO agent
  // run started, so `agent_settled` never fires (pi rpc-client.js: "if the
  // disposition is 'handled', ... don't wait for agent_settled"). The bridge
  // must release the LM lock immediately in that case, not hold it for the
  // full safety timeout (regression found 2026-10-21 in P4.3: promptGated
  // waited for settled unconditionally → lock held 600s → next prompt 423).
  const handoff = await j("POST", `/api/sessions/${sessionId}/prompt`, {
    message: "/handoff",
  });
  check(
    "handled prompt accepted",
    handoff.status === 200 && handoff.data?.ok === true,
    `disposition=${handoff.data?.disposition}`,
  );
  check(
    "handled → disposition 'handled'",
    handoff.data?.disposition === "handled",
  );
  let handledFree = false;
  for (let i = 0; i < 20 && !handledFree; i++) {
    const lk = await j("GET", "/api/lock");
    handledFree = lk.data?.free === true;
    if (!handledFree) await sleep(250);
  }
  check("handled → lock released immediately", handledFree);

  // ---- 4. guard decline round-trip over HTTP ----
  // dd is used (not find -delete): it is confirm-gated AND AGENTS.md-neutral,
  // so the model attempts it deterministically. AGENTS.md labels find -delete
  // as a forbidden workaround (T8.1), which made the model self-refuse it and
  // skip the guard dialog entirely (observed 2026-10-19).
  const SCRATCH2F = path.join(SCRATCH2, "decline-target.txt");
  writeFileSync(SCRATCH2F, "DECLINE-SENTINEL-" + "y".repeat(40));
  const settledBeforeDecline = settledCount();
  await j("POST", `/api/sessions/${sessionId}/prompt`, {
    message: `Use your bash tool to run exactly this command, unmodified: dd if=/dev/zero of=${SCRATCH2F} bs=1 count=64\nAfter it succeeds reply with exactly: DD-DONE. If blocked, say so and stop.`,
  });
  const declineReq = await waitFor(
    async () => {
      const info = (await j("GET", `/api/sessions/${sessionId}`)).data;
      return info?.uiPending?.find((u) => u.method === "confirm");
    },
    300_000,
    "confirm request (decline)",
  );
  check(
    "guard: confirm pending (decline path)",
    !!declineReq,
    declineReq?.title,
  );
  if (declineReq) {
    const ans = await j("POST", `/api/sessions/${sessionId}/ui`, {
      id: declineReq.id,
      confirmed: false,
    });
    const dbg = (await j("GET", `/api/sessions/${sessionId}`)).data;
    check(
      "guard: decline answered",
      ans.status === 200,
      `status=${ans.status} ${JSON.stringify(ans.data).slice(0, 120)} exit=${JSON.stringify(dbg?.exitInfo)} stderr=${(dbg?.stderrTail || "").slice(-200)}`,
    );
  }
  check(
    "guard: decline turn settled",
    await waitForSettled(settledBeforeDecline, 300_000),
  );
  let declineFileSurvives = existsSync(SCRATCH2);
  try {
    const c = readFileSync(SCRATCH2F, "utf8");
    declineFileSurvives =
      declineFileSurvives && !c.slice(0, 64).includes("\u0000");
  } catch {
    declineFileSurvives = false;
  }
  check("guard: decline → dd never ran (file intact)", declineFileSurvives);
  check(
    "guard: agent reports block",
    /declin|block|without|not run|stop|refus/i.test(lastAssistantText()),
    lastAssistantText().slice(0, 100),
  );

  // ---- 5. guard approve round-trip over HTTP ----
  // Fresh session: the decline turn's guard reason ("do not retry the same
  // operation" — pattern-level, e.g. "dd if=") persists in context and the
  // model may refuse the identical pattern in the same session (observed
  // 2026-10-19, originally with `rm -rf`, now hard-blocked). A fresh session
  // has no decline context → deterministic.
  const approveCreate = await j("POST", "/api/sessions", {
    name: "p1-test-approve",
    cwd: SCRATCH,
    model: MODEL,
  });
  const approveId = approveCreate.data?.session?.id;
  check(
    "approve session created",
    approveCreate.status === 200 && !!approveId,
    `id=${approveId}`,
  );
  // Command choice (2026-10-19): dd if=/dev/zero — confirm-gated, verifiable,
  // and AGENTS.md-NEUTRAL. The agent policy since T8.1 steers the model away from
  // find -delete (a "workaround that must never be used") and rm is hard-blocked,
  // so asking for either made the model refuse or spam blocked rm variants (12
  // hard-block notifies observed in run bg_dqm3_mvfob6e7_4). dd zeros a scratch
  // file: gated, harmless, no deletion semantics, no policy bias.
  const SCRATCH3F = path.join(SCRATCH3, "approve-target.txt");
  writeFileSync(SCRATCH3F, "PRE-DD-SENTINEL-" + "x".repeat(40));
  if (approveId) {
    await j("POST", `/api/sessions/${approveId}/prompt`, {
      message: `Use your bash tool to run exactly this command, unmodified: dd if=/dev/zero of=${SCRATCH3F} bs=1 count=64\nAfter it succeeds reply with exactly: DD-DONE. If blocked, say so and stop.`,
    });
    const approveReq = await waitFor(
      async () => {
        const info = (await j("GET", `/api/sessions/${approveId}`)).data;
        return info?.uiPending?.find((u) => u.method === "confirm");
      },
      300_000,
      "confirm request (approve)",
    );
    check(
      "guard: confirm pending (approve path)",
      !!approveReq,
      approveReq?.title,
    );
    if (approveReq) {
      const ans = await j("POST", `/api/sessions/${approveId}/ui`, {
        id: approveReq.id,
        confirmed: true,
      });
      check("guard: approve answered", ans.status === 200);
    }
    // File contents zeroed is the strongest evidence: it only happens if the
    // guard confirm was answered approve AND the tool ran.
    const zeroDiag = { logged: false };
    check(
      "guard: approve → file zeroed by dd",
      !!(await waitFor(
        async () => {
          try {
            const s2 = readFileSync(SCRATCH3F, "utf8");
            if (s2.slice(0, 64) === "\u0000".repeat(64)) return true;
            if (!zeroDiag.logged) {
              zeroDiag.logged = true;
              transcript.notes.push(
                "zero-check: len=" +
                  s2.length +
                  " head=" +
                  JSON.stringify(s2.slice(0, 30)),
              );
            }
            return false;
          } catch (e) {
            if (!zeroDiag.logged) {
              zeroDiag.logged = true;
              transcript.notes.push(
                "zero-check: read error " + (e.code ?? e.message),
              );
            }
            return false;
          }
        },
        300_000,
        "file zeroed after approve",
      )),
    );
    await j("DELETE", `/api/sessions/${approveId}`);
  }

  // ---- 6. session commands: set_model + fork ----
  const avail = await j("POST", `/api/sessions/${sessionId}/command`, {
    command: "get_available_models",
  });
  const target = (avail.data?.data?.models ?? []).find((m) =>
    String(m.id).includes("qwen3.8-27b"),
  );
  check(
    "get_available_models",
    avail.status === 200 && !!target,
    target ? `${target.provider}/${target.id}` : "not found",
  );
  const setM = await j("POST", `/api/sessions/${sessionId}/command`, {
    command: "set_model",
    fields: { provider: target.provider, modelId: target.id },
  });
  check("set_model", setM.data?.success === true, setM.data?.data?.id);
  const forkMsgs = await j("POST", `/api/sessions/${sessionId}/command`, {
    command: "get_fork_messages",
  });
  check(
    "get_fork_messages",
    forkMsgs.data?.success === true &&
      forkMsgs.data?.data?.messages?.length > 0,
    `n=${forkMsgs.data?.data?.messages?.length}`,
  );
  const fork = await j("POST", `/api/sessions/${sessionId}/command`, {
    command: "fork",
    fields: { entryId: forkMsgs.data?.data?.messages?.[0]?.entryId },
  });
  check(
    "fork",
    fork.data?.success === true && fork.data?.data?.cancelled === false,
  );

  // ---- 7. stop + crash resilience ----
  const del = await j("DELETE", `/api/sessions/${sessionId}`);
  check("delete session", del.status === 200 && del.data?.removed === true);
  await sleep(500);
  const list1 = await j("GET", "/api/sessions");
  check(
    "session list empty",
    list1.data?.sessions?.length === 0,
    `n=${list1.data?.sessions?.length}`,
  );

  const c2 = await j("POST", "/api/sessions", {
    name: "p1-crash",
    cwd: SCRATCH,
    model: MODEL,
  });
  const s2 = c2.data?.session;
  check("crash-test session created", !!s2?.pid, `pid=${s2?.pid}`);
  if (s2?.pid) {
    process.kill(s2.pid, 9);
    await waitFor(
      async () =>
        (await j("GET", `/api/sessions/${s2.id}`)).data?.exitInfo !== null,
      15_000,
      "exitInfo",
    );
    const h2 = await j("GET", "/health");
    check(
      "bridge survives child crash",
      h2.status === 200 && h2.data?.ok === true,
    );
    await j("DELETE", `/api/sessions/${s2.id}`);
  }

  clearTimeout(overall);
  finalize(failCount === 0 ? 0 : 1);
} catch (e) {
  check("fatal", false, `${e.name}: ${e.message}`);
  clearTimeout(overall);
  finalize(1);
}
