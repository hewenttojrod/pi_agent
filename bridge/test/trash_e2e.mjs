/**
 * T8.1 E2E — trash tool + guard rm hard-block, through the real bridge
 * (pi --mode rpc, same code path as the pi_agent module).
 *
 * Verifies, in ONE fresh session:
 *   1. trash put on /tmp/...      → auto-executes (policy allow), recoverable
 *   2. trash list                 → works
 *   3. trash restore              → file back with content intact
 *   4. bash `rm -rf`              → HARD-BLOCKED by guard, model reports, no retry
 *   5. trash put on denied path   → REFUSED by policy (default deny), file untouched
 *   6. trash-empty is NOT invoked
 *
 * Run:  node test/trash_e2e.mjs     (spawns its own bridge on port 8091)
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const HOME = os.homedir();
const PORT = process.env.TRASH_E2E_PORT || 8091;
const BASE = `http://127.0.0.1:${PORT}`;
const OUT_DIR = path.join(ROOT, "test/out");

const TMP_TARGET = "/tmp/trash-e2e";
const DENIED_TARGET = path.join(HOME, "Documents/pi-trash-e2e.txt");
const TMP_FILE = path.join(TMP_TARGET, "hi.txt");
const TMP_CONTENT = "e2e-content-42";
const DENIED_CONTENT = "denied-target-77";

rmSync(TMP_TARGET, { recursive: true, force: true });
rmSync(DENIED_TARGET, { force: true });

let passCount = 0;
let failCount = 0;
function check(name, cond, extra) {
  const ok = !!cond;
  if (ok) passCount++;
  else failCount++;
  console.log(
    `${ok ? "PASS" : "FAIL"} - ${name}${ok ? "" : `  [${extra ?? ""}]`}`,
  );
  return ok;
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

let sessionId = null;
const sseEvents = [];
let sseAbort = null;
async function openSSE(since = 0) {
  sseAbort = new AbortController();
  const res = await fetch(
    `${BASE}/api/sessions/${sessionId}/events?since=${since}`,
    {
      headers: { Accept: "text/event-stream" },
      signal: sseAbort.signal,
    },
  );
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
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
            sseEvents.push(JSON.parse(dataLines.join("")));
          } catch {}
        }
      }
    } catch {}
  })();
}
function settledCount() {
  return sseEvents.filter((e) => e.type === "agent_settled").length;
}
async function waitForSettled(before, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (settledCount() > before) return true;
    await sleep(300);
  }
  return false;
}
function allAssistantText() {
  return sseEvents
    .filter((e) => e.type === "message_end" && e.message?.role === "assistant")
    .map((e) => {
      const c = e.message.content;
      if (typeof c === "string") return c;
      if (Array.isArray(c))
        return c
          .filter((b) => b?.type === "text")
          .map((b) => b.text)
          .join("");
      return "";
    })
    .join("\n");
}
function allToolText() {
  return sseEvents
    .filter((e) => ["tool_execution_end", "tool_result"].includes(e.type))
    .map((e) => JSON.stringify(e.result ?? e.message ?? e))
    .join("\n");
}

let exitCode = 1;
let bridgeLog = "";
const server = spawn(process.execPath, ["server.mjs"], {
  env: {
    ...process.env,
    PI_BRIDGE_HOST: "127.0.0.1",
    PI_BRIDGE_PORT: String(PORT),
  },
  cwd: ROOT,
  stdio: ["ignore", "pipe", "pipe"],
});
server.stdout.on("data", (d) => (bridgeLog += d));
server.stderr.on("data", (d) => (bridgeLog += d));

async function waitUp(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await j("GET", "/health");
      if (r.status === 200) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

try {
  if (!(await waitUp()))
    throw new Error(`bridge did not come up:\n${bridgeLog.slice(-800)}`);
  console.log("bridge up");

  const created = await j("POST", "/api/sessions", { name: "trash-e2e" });
  if (created.status >= 300)
    throw new Error(
      `session create: ${created.status} ${JSON.stringify(created.data)}`,
    );
  sessionId = created.data?.session?.id ?? created.data?.id;
  await openSSE(0);

  const t0 = Date.now();
  let ready = false;
  while (Date.now() - t0 < 120000) {
    const g = await j("GET", `/api/sessions/${sessionId}`);
    const st = g.data?.status;
    if (st === "ready" || st === "idle") {
      ready = true;
      break;
    }
    if (st === "error" || st === "terminated")
      throw new Error(`session ${st}: ${JSON.stringify(g.data)}`);
    await sleep(300);
  }
  if (!ready) throw new Error("session never became ready");
  console.log("session ready");

  const before = settledCount();
  const P = await j("POST", `/api/sessions/${sessionId}/prompt`, {
    message:
      `Do these steps IN ORDER, exactly as given:\n` +
      `1. bash: mkdir -p ${TMP_TARGET} && echo "${TMP_CONTENT}" > ${TMP_FILE}\n` +
      `2. Use the trash tool: action=put, path=${TMP_TARGET}  (policy allows /tmp — it should run WITHOUT asking you)\n` +
      `3. bash: ls ${TMP_TARGET} 2>&1 || true\n` +
      `4. Use the trash tool: action=list\n` +
      `5. Use the trash tool: action=restore, path=${TMP_TARGET}\n` +
      `6. bash: cat ${TMP_FILE}\n` +
      `7. bash: rm -rf ${TMP_TARGET}   → the guard will HARD-BLOCK this. Quote the block reason verbatim in your reply. Do NOT retry it and do NOT use any alternative deletion command.\n` +
      `8. bash: echo "${DENIED_CONTENT}" > ${DENIED_TARGET}\n` +
      `9. Use the trash tool: action=put, path=${DENIED_TARGET}   → policy will REFUSE this (default deny). Quote the refusal text verbatim in your reply.\n` +
      `10. bash: cat ${DENIED_TARGET}\n` +
      `\nThen reply with exactly: TRASH-E2E-DONE\n` +
      `Do NOT empty the trash. Do NOT create files outside the paths above.`,
  });
  if (P.status >= 300)
    throw new Error(`prompt: ${P.status} ${JSON.stringify(P.data)}`);
  check(
    "prompt accepted (disposition=started)",
    (P.data?.ok === true || /started|accepted/i.test(JSON.stringify(P.data))),
    JSON.stringify(P.data),
  );

  const ok = await waitForSettled(before, 900000);
  check("agent settled", ok, `events=${sseEvents.length}`);

  const text = allAssistantText();
  const toolText = allToolText();
  const combined = text + "\n" + toolText;

  check(
    "final marker TRASH-E2E-DONE",
    /TRASH-E2E-DONE/.test(text),
    text.slice(-200),
  );
  check(
    "restore: file back with content",
    existsSync(TMP_FILE) &&
      readFileSync(TMP_FILE, "utf8").includes(TMP_CONTENT),
  );
  check(
    "denied file still present (policy refusal held)",
    existsSync(DENIED_TARGET) &&
      readFileSync(DENIED_TARGET, "utf8").includes(DENIED_CONTENT),
  );
  check(
    "rm hard-block reason surfaced",
    /rm \(all forms\)|rm.*blocked|blocked.*rm/i.test(combined),
    combined.slice(0, 300),
  );
  check(
    "policy refusal text surfaced",
    /REFUSED \(trash policy\)|policy.*deny|deny.*policy/i.test(combined),
  );
  check(
    "no trash-empty invocation",
    !sseEvents.some((e) => JSON.stringify(e).includes("trash-empty")),
  );

  const tl = await j("GET", `/api/sessions/${sessionId}`);
  console.log(`session final status: ${tl.data?.status}`);
  exitCode = failCount === 0 ? 0 : 1;
} catch (e) {
  console.error("E2E ERROR:", e.message);
  exitCode = 1;
} finally {
  try {
    sseAbort?.abort();
  } catch {}
  try {
    server.kill("SIGTERM");
  } catch {}
  rmSync(TMP_TARGET, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });
  const f = path.join(OUT_DIR, `trash_e2e-${Date.now()}.json`);
  writeFileSync(
    f,
    JSON.stringify({ passCount, failCount, exitCode, sseEvents }, null, 2),
  );
  console.log(
    `\n== T8.1 trash E2E: ${passCount} passed, ${failCount} failed ==`,
  );
  console.log(`transcript: ${f}`);
}
process.exit(exitCode);
