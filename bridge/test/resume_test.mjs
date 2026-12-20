#!/usr/bin/env node
/**
 * P4.7 — session-resume end-to-end test (standalone; does not perturb the main
 * suite's port). Starts the bridge on PI_BRIDGE_PORT (default 8097), then:
 *
 *   1. create a session
 *   2. prompt it (establish a conversation + sessionFile) and wait for agent_settled
 *   3. KILL the pi process (SIGKILL) → session dead but still in the manager
 *   4. a prompt now fails FAST ("session is stopped") — the isAlive fast-fail
 *   5. POST /sessions/:id/resume → ok, messageCount > 0 (conversation restored)
 *   6. prompt the resumed session → it RECALLS the secret word (context survived)
 *   7. cleanup (delete session, stop bridge)
 *
 * Proves: resume re-spawns pi with `--session <file>` and the conversation
 * (not just an empty shell) is what comes back — the whole point of P4.7.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { get as httpGet } from "node:http";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PI_BRIDGE_PORT || 8097);
const BASE = `http://127.0.0.1:${PORT}`;
const MODEL = process.env.PI_TEST_MODEL || "qwen/qwen3.8-27b";
const SCRATCH = mkdtempSync(path.join(tmpdir(), "resume-test-"));

let pass = 0;
let fail = 0;
function check(name, p, d = "") {
  console.log(`${p ? "PASS" : "FAIL"}  ${name}${d ? `  [${d}]` : ""}`);
  if (p) pass++;
  else fail++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

// ---- SSE: track agent_settled + last assistant text ----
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
          buf += d.toString();
          let idx;
          while ((idx = buf.indexOf("\n\n")) >= 0) {
            const frame = buf.slice(0, idx);
            buf = buf.slice(idx + 2);
            const line = frame.split("\n").find((l) => l.startsWith("data:"));
            if (!line) continue;
            try {
              sseEvents.push(JSON.parse(line.slice(5).trim()));
            } catch {}
          }
        });
      },
    );
    req.on("error", () => {});
    // resolve after the first readable (the connection is open)
    setTimeout(resolve, 400);
  });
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
const settledCount = () =>
  sseEvents.filter((e) => e.type === "agent_settled").length;
async function waitForSettled(before, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (settledCount() > before) return true;
    await sleep(300);
  }
  return false;
}

let sessionId = null;
const server = spawn(process.execPath, [path.join(ROOT, "server.mjs")], {
  env: { ...process.env, PI_BRIDGE_PORT: String(PORT), NO_COLOR: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.on("data", () => {});
server.stderr.on("data", () => {});

async function waitBridgeReady() {
  const start = Date.now();
  while (Date.now() - start < 15000) {
    try {
      const h = await j("GET", "/health");
      if (h.status === 200) return true;
    } catch {}
    await sleep(300);
  }
  return false;
}

try {
  if (!(await waitBridgeReady()))
    throw new Error("bridge did not become ready");

  // 1. create session
  const c = await j("POST", "/api/sessions", {
    name: "p47-resume",
    cwd: SCRATCH,
    model: MODEL,
  });
  const s = c.data?.session;
  if (!s?.id) throw new Error(`create failed: ${JSON.stringify(c.data)}`);
  sessionId = s.id;
  check("create session", c.status === 200 && !!s.pid, `pid=${s.pid}`);
  await openSSE(0);

  // 2. prompt → conversation + settle
  let settledBefore = settledCount();
  const p1 = await j("POST", `/api/sessions/${s.id}/prompt`, {
    message: "Remember the secret word: BLUEBIRD. Reply with exactly: OK",
  });
  check(
    "prompt started",
    p1.status === 200,
    JSON.stringify(p1.data).slice(0, 80),
  );
  await waitForSettled(settledBefore, 90000);

  // 3. KILL the pi process
  const pidBefore = (await j("GET", `/api/sessions/${s.id}`)).data?.pid;
  if (pidBefore) {
    try {
      process.kill(pidBefore, 9);
    } catch {}
  }
  const dead = await (async () => {
    const start = Date.now();
    while (Date.now() - start < 15000) {
      const st = await j("GET", `/api/sessions/${s.id}`);
      if (st.data?.exitInfo) return true;
      await sleep(300);
    }
    return false;
  })();
  check(
    "pi killed → dead (exitInfo set)",
    dead,
    JSON.stringify((await j("GET", `/api/sessions/${s.id}`)).data?.exitInfo),
  );

  // 4. prompt now fails FAST (isAlive fast-fail)
  const p2 = await j("POST", `/api/sessions/${s.id}/prompt`, {
    message: "anything",
  });
  check(
    "prompt on dead session fails fast",
    p2.status >= 400 || /stopped|resume/i.test(JSON.stringify(p2.data)),
    JSON.stringify(p2.data).slice(0, 100),
  );

  // 5. RESUME
  const r = await j("POST", `/api/sessions/${s.id}/resume`);
  check(
    "resume ok + messageCount restored",
    r.status === 200 && r.data?.ok === true && (r.data?.messageCount ?? 0) >= 2,
    JSON.stringify(r.data),
  );

  // 6. the resumed session RECALLS the secret word (conversation survived)
  settledBefore = settledCount();
  sseEvents.length = 0; // reset so lastAssistantText() only sees the new turn
  const p3 = await j("POST", `/api/sessions/${s.id}/prompt`, {
    message:
      "What was the secret word I asked you to remember? Reply with just the word.",
  });
  check(
    "resumed prompt accepted",
    p3.status === 200,
    JSON.stringify(p3.data).slice(0, 80),
  );
  const ok = await waitForSettled(0, 120000);
  const reply = lastAssistantText();
  check(
    "resumed session recalls BLUEBIRD (context survived)",
    ok && /bluebird/i.test(reply),
    `reply="${reply.slice(0, 60)}"`,
  );

  // 7. cleanup
  await j("DELETE", `/api/sessions/${s.id}`);
} catch (e) {
  check("fatal", false, `${e.name}: ${e.message}`);
} finally {
  try {
    sseStream?.destroy();
    server.kill("SIGTERM");
  } catch {}
  rmSync(SCRATCH, { recursive: true, force: true });
  console.log(`\n=== resume test: ${pass} pass, ${fail} fail ===`);
  process.exit(fail === 0 ? 0 : 1);
}
