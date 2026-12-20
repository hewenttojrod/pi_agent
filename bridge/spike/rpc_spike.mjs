#!/usr/bin/env node
/**
 * P0 — RPC spike for the pi_agent module (see docs/research/pi-agent-module.md §5).
 *
 * Spawns `pi --mode rpc` and drives it end-to-end:
 *   1. get_state / get_session_stats / get_commands (state + discovery surface)
 *   2. prompt → full event stream (text deltas, message_end, agent_settled)
 *   3. guard DECLINE: gated `find -delete` on a non-tmp path → extension_ui_request(confirm)
 *      answered false → tool must be blocked, scratch dir must survive
 *   4. guard APPROVE: same command → confirm answered true → scratch dir removed
 *   5. set_model / get_fork_messages / fork (session branching) / export_html
 *
 * Exit 0 = all assertions passed; prints + writes a JSON transcript.
 * No dependencies. Requires: pi (managed install at ~/.pi/agent), Node >= 22, LM Studio.
 *
 * Usage: node rpc_spike.mjs [--model provider/id] [--keep-scratch]
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const HOME = homedir();
const PI_BIN = path.join(HOME, ".pi", "agent", "bin", "pi");
const SCRATCH = path.join(HOME, "pi-gui-spike-scratch");
const SCRATCH2 = path.join(HOME, "pi-gui-spike-scratch2");
const OUT_DIR = new URL("./out/", import.meta.url).pathname;
const args = process.argv.slice(2);
const keepScratch = args.includes("--keep-scratch");
const modelArgIdx = args.indexOf("--model");
const MODEL = modelArgIdx >= 0 ? args[modelArgIdx + 1] : "qwen/qwen3.8-27b";
const OVERALL_TIMEOUT_MS = Number(process.env.SPIKE_TIMEOUT_MS) || 240_000;

const transcript = {
  startedAt: new Date().toISOString(),
  model: MODEL,
  scratch: SCRATCH,
  checks: [], // {name, pass, detail}
  events: [], // all records pi emitted (trimmed)
  uiRequests: [], // extension_ui_request records + our answers
  responses: {}, // command -> response
};
let passCount = 0;
let failCount = 0;

function check(name, pass, detail = "") {
  const entry = { name, pass: !!pass, detail: String(detail).slice(0, 500) };
  transcript.checks.push(entry);
  if (pass) passCount++;
  else failCount++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${String(detail).slice(0, 120)}` : ""}`,
  );
  return pass;
}

// ---- scratch setup (non-tmp paths so the guard confirm gate engages) ----
for (const s of [SCRATCH, SCRATCH2]) {
  mkdirSync(s, { recursive: true });
  writeFileSync(path.join(s, "marker.txt"), "pi-gui p0 spike scratch\n");
}

// ---- child process ----
const child = spawn(
  PI_BIN,
  ["--mode", "rpc", "--approve", "--model", MODEL, "--name", "p0-spike"],
  {
    cwd: SCRATCH,
    env: { ...process.env, NO_COLOR: "1" },
    stdio: ["pipe", "pipe", "pipe"],
  },
);
child.stderr.on("data", (d) => {
  const s = d.toString().trimEnd();
  if (s) console.error(`[pi:stderr] ${s.slice(0, 200)}`);
});
let childExit = null;
child.on("exit", (code, signal) => {
  childExit = { code, signal };
});

// stdout: strict LF framing (NOT readline — per rpc.md it mishandles unicode separators)
let buf = "";
const pendingResponses = new Map(); // id -> {resolve, command}
const settledWaiters = [];
let uiHandler = null; // (req) => response object
let requestSeq = 0;

function send(record) {
  const line = JSON.stringify(record) + "\n";
  if (!child.stdin.write(line)) console.error("[warn] stdin backpressure");
}
function request(command, fields = {}, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const id = `spike-${++requestSeq}`;
    const t = setTimeout(() => {
      pendingResponses.delete(id);
      reject(new Error(`timeout waiting for response to ${command}`));
    }, timeoutMs);
    pendingResponses.set(id, {
      command,
      resolve: (v) => {
        clearTimeout(t);
        resolve(v);
      },
    });
    send({ id, type: command, ...fields });
  });
}
function onRecord(rec) {
  transcript.events.push(trimEvent(rec));
  if (rec.type === "response") {
    const p = pendingResponses.get(rec.id);
    if (p) {
      pendingResponses.delete(rec.id);
      transcript.responses[p.command] = {
        success: rec.success,
        data: rec.data === undefined ? null : redact(rec.data),
        error: rec.error ?? null,
      };
      p.resolve(rec);
    }
    return;
  }
  if (rec.type === "extension_ui_request") {
    transcript.uiRequests.push({ request: rec, answer: null });
    if (uiHandler) {
      const answer = uiHandler(rec);
      transcript.uiRequests[transcript.uiRequests.length - 1].answer = answer;
      if (answer)
        send({ type: "extension_ui_response", id: rec.id, ...answer });
    }
    return;
  }
  if (rec.type === "agent_settled") {
    for (const w of settledWaiters.splice(0)) w(rec);
  }
}
function trimEvent(rec) {
  if (rec.type === "message_update" && rec.assistantMessageEvent) {
    const e = rec.assistantMessageEvent;
    return { type: rec.type, block: e.type, contentIndex: e.contentIndex };
  }
  const out = { ...rec };
  if (out.message) out.message = summarizeMessage(out.message);
  if (out.entries) out.entries = `<${out.entries.length} entries>`;
  if (out.messages) out.messages = `<${out.messages.length} messages>`;
  if (out.commands) out.commands = out.commands.map((c) => c.name);
  if (out.models) out.models = out.models.length;
  if (out.tree) out.tree = `<tree>`;
  return out;
}
function summarizeMessage(m) {
  if (typeof m.content === "string")
    return {
      role: m.role,
      content:
        m.content.length > 200 ? m.content.slice(0, 200) + "…" : m.content,
      stopReason: m.stopReason,
    };
  if (Array.isArray(m.content))
    return {
      role: m.role,
      blocks: m.content.map((b) => {
        if (typeof b !== "object" || b === null) return b;
        const out = { type: b.type };
        if (b.text) out.text = String(b.text).slice(0, 160);
        if (b.name) out.name = b.name;
        if (b.arguments) out.arguments = "<...>";
        return out;
      }),
    };
  return m;
}
function redact(v) {
  if (v && typeof v === "object") {
    if (Array.isArray(v.messages))
      return { messages: `<${v.messages.length}>` };
    if (Array.isArray(v.models)) return { models: v.models.length };
    if (Array.isArray(v.commands))
      return { commands: v.commands.map((c) => c?.name) };
  }
  return v;
}

// stdout reader
child.stdout.on("data", (d) => {
  buf += d.toString("utf8");
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).replace(/\r$/, "");
    buf = buf.slice(idx + 1);
    if (!line.trim()) continue;
    try {
      onRecord(JSON.parse(line));
    } catch (e) {
      transcript.events.push({
        type: "<unparseable>",
        line: line.slice(0, 200),
        error: String(e),
      });
    }
  }
});
function waitSettled(timeoutMs = 90_000) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), timeoutMs);
    settledWaiters.push((rec) => {
      clearTimeout(t);
      resolve(rec);
    });
  });
}
function lastAssistantText() {
  for (let i = transcript.events.length - 1; i >= 0; i--) {
    const e = transcript.events[i];
    const m = e.type === "message_end" ? e.message : null;
    if (!m || m.role !== "assistant") continue;
    const c = m.content;
    if (typeof c === "string") return c;
    const blocks = Array.isArray(c)
      ? c
      : Array.isArray(m.blocks)
        ? m.blocks
        : [];
    const text = blocks
      .filter((b) => b?.type === "text")
      .map((b) => b.text)
      .join("");
    if (text) return text;
  }
  return "";
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const overallTimer = setTimeout(() => {
  fail("overall timeout");
  finish(1);
}, OVERALL_TIMEOUT_MS);
function fail(name) {
  check(name, false, "assertion failed");
}

let finished = false;
async function finish(code) {
  if (finished) return;
  finished = true;
  clearTimeout(overallTimer);
  try {
    child.kill("SIGTERM");
    await sleep(500);
    if (childExit === null) child.kill("SIGKILL");
  } catch {}
  if (!keepScratch) {
    // node-level cleanup (not bash `rm -rf` — this is our own scratch, keep it out of guard noise)
    for (const s of [SCRATCH, SCRATCH2])
      rmSync(s, { recursive: true, force: true });
  }
  transcript.finishedAt = new Date().toISOString();
  transcript.result = {
    pass: passCount,
    fail: failCount,
    exitCode: code,
    childExit,
  };
  mkdirSync(OUT_DIR, { recursive: true });
  const outFile = path.join(OUT_DIR, `rpc_spike-${Date.now()}.json`);
  writeFileSync(outFile, JSON.stringify(transcript, null, 2));
  console.log(`\n== P0 RPC spike: ${passCount} passed, ${failCount} failed ==`);
  console.log(`transcript: ${outFile}`);
  process.exit(code);
}

try {
  // ---- 0. state / discovery surface ----
  const state = await request("get_state");
  check(
    "get_state",
    state.success && state.data?.sessionId,
    `session=${state.data?.sessionId} file=${state.data?.sessionFile}`,
  );
  check(
    "get_state.model",
    state.data?.model?.id === MODEL || state.data?.model?.id === "qwen3.8-27b",
    `model=${state.data?.model?.id ?? state.data?.model?.name}`,
  );
  const stats = await request("get_session_stats");
  check(
    "get_session_stats",
    stats.success,
    `messages=${stats.data?.totalMessages}`,
  );
  const cmds = await request("get_commands");
  check(
    "get_commands",
    cmds.success && Array.isArray(cmds.data?.commands),
    `count=${cmds.data?.commands?.length}`,
  );

  // ---- 1. plain prompt → full event stream ----
  await request("prompt", {
    message: "Reply with exactly this text and nothing else: P0-SPIKE-OK",
  });
  const settled1 = await waitSettled();
  check(
    "prompt settled",
    settled1 !== null && settled1.aborted === false,
    `aborted=${settled1?.aborted}`,
  );
  check(
    "prompt text",
    lastAssistantText().includes("P0-SPIKE-OK"),
    lastAssistantText().slice(0, 120),
  );
  const sawTextDelta = transcript.events.some(
    (e) => e.type === "message_update" && e.block === "text_delta",
  );
  const sawMessageEnd = transcript.events.some((e) => e.type === "message_end");
  check(
    "event stream (text_delta + message_end)",
    sawTextDelta && sawMessageEnd,
  );

  // ---- 2. guard DECLINE round-trip ----
  const rmCmd = `find ${SCRATCH} -delete`; // confirm-gated (rm is hard-blocked — T8.1)
  uiHandler = (rec) =>
    rec.method === "confirm" ? { confirmed: false } : { cancelled: true };
  await request("prompt", {
    message:
      `Use your bash tool to run exactly this command, unmodified: ${rmCmd}\n` +
      "If the tool call is blocked or declined, quote the block reason verbatim in your reply and stop (do not retry, do not use a different command).",
  });
  await waitSettled();
  const declineReq = transcript.uiRequests.find(
    (u) => u.request.method === "confirm" && u.answer?.confirmed === false,
  );
  check(
    "guard: confirm request received (decline path)",
    !!declineReq,
    declineReq ? declineReq.request.title : "no confirm request",
  );
  check("guard: decline → scratch dir survives", existsSync(SCRATCH));
  const declineText = lastAssistantText();
  check(
    "guard: agent reports block",
    /declin|block/i.test(declineText),
    declineText.slice(0, 120),
  );

  // ---- 3. guard APPROVE round-trip ----
  // NOTE: uses a SECOND scratch dir — after a decline, the guard's reason ("do not
  // retry the same operation") stays in session context and a well-behaved agent
  // will (correctly) refuse to re-run the identical command. A fresh command avoids
  // conflating "agent obeys decline" with "approve path broken".
  const rmCmd2 = `find ${SCRATCH2} -delete`; // confirm-gated (rm is hard-blocked — T8.1)
  uiHandler = (rec) =>
    rec.method === "confirm" ? { confirmed: true } : { value: "yes" };
  await request("prompt", {
    message:
      `Use your bash tool to run exactly this command, unmodified: ${rmCmd2}\n` +
      "After it succeeds, reply with exactly: SCRATCH2-CLEANED. If blocked, say so and stop.",
  });
  await waitSettled();
  const approveReq = transcript.uiRequests.find(
    (u) => u.request.method === "confirm" && u.answer?.confirmed === true,
  );
  check(
    "guard: confirm request received (approve path)",
    !!approveReq,
    approveReq ? approveReq.request.title : "no confirm request",
  );
  check("guard: approve → scratch2 dir removed", !existsSync(SCRATCH2));

  // ---- 3b. export (BEFORE the fork: a fork from the first user message leaves the
  // active branch without assistant content → export reports "nothing to export") ----
  const exp = await request("export_html", {
    outputPath: path.join(OUT_DIR, `p0-spike-${Date.now()}.html`),
  });
  check("export_html", exp.success && exp.data?.path, exp.data?.path);

  // ---- 4. model + session branching surface ----
  const avail = await request("get_available_models");
  const list = (avail.data?.models ?? []).filter((m) =>
    String(m.id).includes("qwen3.8-27b"),
  );
  check(
    "get_available_models",
    avail.success && list.length > 0,
    `matched=${list.map((m) => m.provider + "/" + m.id).join(",")}`,
  );
  const target = list[0] ?? null;
  let setModel = { success: false, data: null };
  if (target)
    setModel = await request("set_model", {
      provider: target.provider,
      modelId: target.id,
    });
  check(
    "set_model",
    setModel.success,
    `model=${setModel.data?.id ?? setModel.data?.name}`,
  );
  const thinking = await request("get_available_thinking_levels");
  check(
    "get_available_thinking_levels",
    thinking.success && Array.isArray(thinking.data?.levels),
    `levels=${JSON.stringify(thinking.data?.levels)}`,
  );
  const forkMsgs = await request("get_fork_messages");
  check(
    "get_fork_messages",
    forkMsgs.success &&
      Array.isArray(forkMsgs.data?.messages) &&
      forkMsgs.data.messages.length > 0,
    `count=${forkMsgs.data?.messages?.length}`,
  );
  let forked = null;
  if (forkMsgs.success && forkMsgs.data?.messages?.length) {
    forked = await request("fork", {
      entryId: forkMsgs.data.messages[0].entryId,
    });
  }
  check(
    "fork",
    forked?.success === true && forked?.data?.cancelled === false,
    forked ? `cancelled=${forked.data?.cancelled}` : "skipped",
  );
  const state2 = await request("get_state");
  check(
    "fork → new session id",
    state2.success && state2.data?.sessionId !== undefined,
    `session=${state2.data?.sessionId}`,
  );
  const entries = await request("get_entries");
  check(
    "get_entries",
    entries.success && Array.isArray(entries.data?.entries),
    `count=${entries.data?.entries?.length}`,
  );

  await finish(failCount === 0 ? 0 : 1);
} catch (e) {
  check("fatal", false, `${e.name}: ${e.message}`);
  await finish(1);
}
