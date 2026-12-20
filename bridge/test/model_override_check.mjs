#!/usr/bin/env node
/**
 * Model-override E2E research probe (B5 — per-session model override in the GUI).
 *
 * Starts its OWN bridge on PI_TEST_BRIDGE_PORT (default 8098; deliberately NOT
 * PI_BRIDGE_PORT, which is 8080 inside the bridge container) with a scratch cwd,
 * then exercises every layer of the model-override path:
 *
 *   T1  spawn-time override      POST /sessions {model} → pi get_state.model
 *   T2  available-model surface  GET /api/models (what a client must send back)
 *   T3  mid-session switch       POST /:id/command set_model
 *   T4  pi-side truth            get_state.model (+thinkingLevel) after the switch
 *   T5  bridge-side truth        info().model — in sync? (split-brain probe)
 *   T6  error surface            unknown provider/modelId → actionable error
 *   T7  bogus spawn-time model   unresolvable --model → pi exits 1, phantom row
 *   T8  transcript materialization  first prompt → JSONL + model_change entries
 *   T9  persistence              stop (SIGKILL pi) + resume → which model wins?
 *   T10 lock interaction         is set_model generation-gated like /prompt?
 *   T11 SSE visibility           does a switch appear on the event stream at all?
 *   T12 exec door on /command    RPC `bash` — guard-gated or not?
 *
 * SAFETY: the ONLY prompt sent uses PI_TEST_MODEL (default qwen/qwen3.8-27b = the
 * model the operator's own session is using), so LM Studio never loads a different
 * model. Cross-model SWITCHES are state-only (set_model makes no LLM call). What
 * this probe deliberately does NOT do: verify that a switched model is actually
 * SERVED by LM Studio — that would load another model while the operator generates
 * (AGENTS.md batch rule), so it needs an explicit operator decision.
 *
 * Run: node test/model_override_check.mjs        (exit code = number of FAILs)
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as lmlock from "../lmlock.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PORT = Number(process.env.PI_TEST_BRIDGE_PORT || 8098);
const BASE = `http://127.0.0.1:${PORT}`;
const MODEL_A = process.env.PI_TEST_MODEL || "qwen/qwen3.8-27b";
const SCRATCH = mkdtempSync(path.join(tmpdir(), "model-e2e-"));

let pass = 0,
  fail = 0,
  gap = 0;
function check(name, p, d = "") {
  console.log(`${p ? "PASS" : "FAIL"}  ${name}${d ? `  [${d}]` : ""}`);
  if (p) pass++;
  else fail++;
}
function note(name, d = "") {
  gap++;
  console.log(`GAP   ${name}  [${d}]`);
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

async function pathExists(p) {
  if (!p) return false;
  try {
    readFileSync(p);
    return true;
  } catch {
    return false;
  }
}

const bridgeLog = [];
const bridge = spawn("node", ["server.mjs"], {
  cwd: ROOT,
  env: {
    ...process.env,
    PI_BRIDGE_PORT: String(PORT),
    PI_BRIDGE_HOST: "127.0.0.1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
bridge.stdout.on("data", (d) => bridgeLog.push(d.toString()));
bridge.stderr.on("data", (d) => bridgeLog.push(d.toString()));

async function waitBridge() {
  for (let i = 0; i < 60; i++) {
    if (bridge.exitCode != null) return false; // our bridge died (EADDRINUSE?)
    try {
      const r = await fetch(`${BASE}/health`);
      if (r.ok) return true;
    } catch {}
    await sleep(250);
  }
  return false;
}

async function state(id) {
  const r = await j("POST", `/api/sessions/${id}/command`, {
    command: "get_state",
    fields: {},
    timeoutMs: 15_000,
  });
  return r.data?.data ?? null;
}

/** POST /prompt (generation-gated) and wait for agent_settled on the SSE feed. */
async function promptAndWaitForSettle(id, message, timeoutMs = 240_000) {
  const res = await fetch(`${BASE}/api/sessions/${id}/events`);
  const reader = res.body.getReader();
  const started = await j("POST", `/api/sessions/${id}/prompt`, { message });
  if (started.status !== 200) {
    reader.cancel().catch(() => {});
    return {
      ok: false,
      reason: `prompt refused HTTP ${started.status}`,
      data: started.data,
    };
  }
  const t0 = Date.now();
  let text = null;
  while (Date.now() - t0 < timeoutMs) {
    const { value, done } = await reader.read();
    if (done) break;
    for (const line of Buffer.from(value).toString("utf8").split("\n")) {
      if (!line.startsWith("data: ")) continue;
      let rec;
      try {
        rec = JSON.parse(line.slice(6));
      } catch {}
      if (
        rec?.type === "assistant_message" ||
        rec?.message?.role === "assistant"
      )
        text = JSON.stringify(rec).slice(0, 240);
      if (rec?.type === "agent_settled") {
        reader.cancel().catch(() => {});
        return { ok: true, text };
      }
    }
  }
  reader.cancel().catch(() => {});
  return { ok: false, reason: `no agent_settled within ${timeoutMs}ms` };
}

async function main() {
  if (!(await waitBridge())) {
    console.log(
      "FATAL our bridge did not start:",
      bridgeLog.join("").slice(0, 400),
    );
    process.exit(1);
  }
  console.log(`own bridge on :${PORT}, scratch cwd ${SCRATCH}`);

  // ---- T1: spawn-time override (fuzzy pattern "qwen/qwen3.8-27b") ----
  const s1 = await j("POST", "/api/sessions", {
    name: "model-e2e-a",
    cwd: SCRATCH,
    model: MODEL_A,
  });
  const idA = s1.data?.session?.id;
  check(
    "T1 create with model override → session ready",
    !!idA && s1.status === 200,
  );
  const st1 = await state(idA);
  check(
    "T1 pi resolves the CLI --model pattern to provider/modelId",
    st1?.model?.provider === "lmstudio" &&
      String(st1?.model?.id).includes("qwen3.8-27b"),
    `state.model=${st1?.model?.provider}/${st1?.model?.id} thinkingLevel=${st1?.thinkingLevel}`,
  );
  check(
    "T1 bridge info().model echoes the spawn override (provider stays null)",
    s1.data?.session?.model === MODEL_A && s1.data?.session?.provider == null,
    `info.model=${s1.data?.session?.model} provider=${s1.data?.session?.provider}`,
  );

  // ---- T2: available-model surface (what a client must send to set_model) ----
  const models = await j("GET", "/api/models");
  const list = models.data?.data?.models ?? [];
  check(
    "T2 GET /api/models returns provider-qualified Model objects (set_model needs provider+modelId)",
    list.length > 1 && list.every((m) => m.provider && m.id),
    `total=${list.length} providers=[${[...new Set(list.map((m) => m.provider))].join(",")}]`,
  );
  const other = list.find((m) => m.id !== st1?.model?.id);

  // ---- T3: mid-session switch over the generic /command pass-through ----
  const setRes = await j("POST", `/api/sessions/${idA}/command`, {
    command: "set_model",
    fields: { provider: other.provider, modelId: other.id },
    timeoutMs: 20_000,
  });
  check(
    "T3 set_model works through /command with NO bridge change",
    setRes.data?.success === true && setRes.data?.data?.id === other.id,
    `→ ${other.provider}/${other.id}`,
  );

  // ---- T4: pi-side truth after the switch (+ thinking-level side effect) ----
  const st2 = await state(idA);
  check(
    "T4 get_state.model reflects the switch (pi is source of truth)",
    st2?.model?.id === other.id && st2?.model?.provider === other.provider,
    `state.model=${st2?.model?.provider}/${st2?.model?.id} thinkingLevel=${st1?.thinkingLevel}→${st2?.thinkingLevel}`,
  );

  // ---- T5: bridge-side truth after the switch (split-brain probe) ----
  const infoAfter = await j("GET", `/api/sessions/${idA}`);
  if (infoAfter.data?.model === st2?.model?.id) {
    check("T5 bridge info().model stays in sync with pi after set_model", true);
  } else {
    note(
      "bridge info().model is STALE after set_model (spawn-time only; only set_session_name is synced)",
      `info.model=${infoAfter.data?.model} vs pi=${st2?.model?.provider}/${st2?.model?.id}`,
    );
  }

  // ---- T6: error surface for an unknown model ----
  const bad = await j("POST", `/api/sessions/${idA}/command`, {
    command: "set_model",
    fields: { provider: "lmstudio", modelId: "no-such-model-xyz" },
    timeoutMs: 20_000,
  });
  check(
    "T6 unknown set_model → success:false + actionable error (client can surface it)",
    bad.data?.success === false && /not found/i.test(bad.data?.error ?? ""),
    `error=${bad.data?.error}`,
  );

  // ---- T7: bogus spawn-time model — what does the GUI see? ----
  const s2 = await j("POST", "/api/sessions", {
    name: "model-e2e-bad",
    cwd: SCRATCH,
    model: "no-such-model-xyz",
  });
  const idBad = s2.data?.session?.id;
  await sleep(3000); // pi exits(1) on an unresolvable --model pattern
  const badInfo = (await j("GET", `/api/sessions/${idBad}`)).data;
  check(
    "T7 bogus --model → pi dies (exit 1), session row shows terminated + exitInfo",
    badInfo?.status !== "ready" && badInfo?.exitInfo?.code === 1,
    `status=${badInfo?.status} exitInfo=${JSON.stringify(badInfo?.exitInfo)}`,
  );
  const listed = await j("GET", "/api/sessions");
  check(
    "T7 bogus session still appears in GET /api/sessions (phantom row for the GUI)",
    (listed.data?.sessions ?? []).some((x) => x.id === idBad),
    `rows=${(listed.data?.sessions ?? []).length}`,
  );

  // ---- T8: transcript materialization. pi writes the JSONL only once a real
  // conversation message exists; RPC bash / model_change alone leave it absent. ----
  const stPre = await state(idA);
  if (!pathExists(stPre?.sessionFile ?? "")) {
    note(
      "get_state.sessionFile points at a file that does NOT exist yet (no message sent)",
      stPre?.sessionFile,
    );
  }
  // switch BACK to the operator's model so the seed prompt loads nothing new
  await j("POST", `/api/sessions/${idA}/command`, {
    command: "set_model",
    fields: { provider: other.provider, modelId: MODEL_A.replace("qwen/", "") },
    timeoutMs: 20_000,
  }).catch(() => {});
  const backToA = await state(idA);
  if (backToA?.model?.id !== st1?.model?.id) {
    // fall back to the exact id pi reported at spawn
    await j("POST", `/api/sessions/${idA}/command`, {
      command: "set_model",
      fields: { provider: st1.model.provider, modelId: st1.model.id },
      timeoutMs: 20_000,
    });
  }
  const settled = await promptAndWaitForSettle(
    idA,
    "Reply with exactly: MODEL-E2E-OK",
    240_000,
  );
  check(
    "T8 seed prompt settles through /prompt (lock + SSE path)",
    settled.ok,
    `settled=${settled.ok} ${JSON.stringify(settled.reason ?? settled.text ?? null).slice(0, 90)}`,
  );
  const stSeed = await state(idA);
  check(
    "T8 model actually used for the prompt is the spawn override",
    stSeed?.model?.id === st1?.model?.id,
    `state.model=${stSeed?.model?.provider}/${stSeed?.model?.id}`,
  );
  let sawModelEntry = null;
  const file = stSeed?.sessionFile;
  if (file && pathExists(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (rec.type === "model_change") sawModelEntry = rec;
      } catch {}
    }
  } else {
    note("sessionFile still missing after a settled prompt", String(file));
  }
  check(
    "T8 transcript records model_change entries (history + resume can restore them)",
    !!sawModelEntry,
    `entry=${JSON.stringify(sawModelEntry)?.slice(0, 170)}`,
  );

  // ---- T9: persistence across stop + resume (stale --model probe) ----
  const sw = await j("POST", `/api/sessions/${idA}/command`, {
    command: "set_model",
    fields: { provider: other.provider, modelId: other.id },
    timeoutMs: 20_000,
  });
  check(
    "T9a switch to a different model after messages exist",
    sw.data?.success === true,
    `→ ${other.id}`,
  );
  const pidA = (await j("GET", `/api/sessions/${idA}`)).data?.pid;
  try {
    process.kill(-pidA, "SIGKILL");
  } catch {}
  await sleep(3000);
  const resumed = await j("POST", `/api/sessions/${idA}/resume`, {});
  check(
    "T9 resume of the killed session ok",
    resumed.data?.ok === true,
    JSON.stringify(resumed.data),
  );
  const st3 = await state(idA);
  console.log(
    `      post-resume pi model=${st3?.model?.provider}/${st3?.model?.id} (switched to ${other.id}, spawn override was ${MODEL_A}) messageCount=${st3?.messageCount}`,
  );
  if (st3?.model?.id === other.id) {
    check(
      "T9 resume restores the SWITCHED model (transcript wins over stale --model)",
      true,
    );
  } else {
    note(
      "resume REVERTS to the spawn-time --model, losing the mid-session switch",
      `pi=${st3?.model?.provider}/${st3?.model?.id} switchedTo=${other.id} spawn=${MODEL_A} (bridge re-passes its stale this.model as --model on resume)`,
    );
  }

  // ---- T10: is set_model generation-gated like /prompt? (hold the lock ourselves) ----
  const held = lmlock.acquire("model-e2e-probe");
  if (!held.ok) {
    note(
      "LM run lock already held by someone else — cannot demo T10 deterministically",
      String(held.error),
    );
  } else {
    const swUnderLock = await j("POST", `/api/sessions/${idA}/command`, {
      command: "set_model",
      fields: { provider: other.provider, modelId: other.id },
      timeoutMs: 20_000,
    });
    const pr = await j("POST", `/api/sessions/${idA}/prompt`, {
      message: "should be refused",
    });
    if (swUnderLock.data?.success === true && pr.status === 423) {
      note(
        "set_model is NOT generation-gated while /prompt IS (HTTP 423 refusal)",
        `switch=ok under held lock; prompt=${pr.status} ${JSON.stringify(pr.data?.error ?? "")}`,
      );
    } else {
      check(
        "T10 set_model respects the LM run lock",
        swUnderLock.data?.success !== true,
        JSON.stringify(swUnderLock.data),
      );
    }
    lmlock.release(held.runId);
  }

  // ---- T11: does a switch appear on the SSE event stream? ----
  {
    const res = await fetch(`${BASE}/api/sessions/${idA}/events`);
    const reader = res.body.getReader();
    j("POST", `/api/sessions/${idA}/command`, {
      command: "set_model",
      fields: { provider: other.provider, modelId: other.id },
      timeoutMs: 20_000,
    }).catch(() => {});
    const seen = [];
    const stopAt = Date.now() + 4000;
    while (Date.now() < stopAt) {
      const { value, done } = await reader.read();
      if (done) break;
      seen.push(Buffer.from(value).toString("utf8"));
    }
    reader.cancel().catch(() => {});
    const streamText = seen.join("");
    if (/model/i.test(streamText)) {
      check(
        "T11 a model switch is observable on the SSE event stream",
        true,
        `saw=${streamText.match(/\{[^\n]*model[^\n]*/i)?.[0]?.slice(0, 120)}`,
      );
    } else {
      note(
        "a model switch emits NOTHING on the SSE stream (client learns only from the response / get_state)",
        `streamBytes=${streamText.length} types=[${[...new Set(streamText.match(/"type":"([^"]+)"/g) ?? [])].join(",")}]`,
      );
    }
  }

  // ---- T12: exec door on the same /command path — RPC `bash`, guard-gated or not? ----
  const marker = path.join(SCRATCH, "exec-marker.txt");
  const bashRes = await j("POST", `/api/sessions/${idA}/command`, {
    command: "bash",
    fields: { command: `touch ${marker}`, excludeFromContext: true },
    timeoutMs: 15_000,
  });
  if (await pathExists(marker)) {
    note(
      "RPC `bash` through /command executes UNGATED (guard hooks tool_call; pi RPC bash = user_bash, which guard.ts deliberately does not gate)",
      `marker created without any dialog: resp=${JSON.stringify(bashRes.data).slice(0, 140)}`,
    );
  } else if (/blocked|denied|guard/i.test(JSON.stringify(bashRes.data ?? ""))) {
    check(
      "T12 RPC bash via /command is guard-gated",
      true,
      JSON.stringify(bashRes.data?.error ?? "").slice(0, 120),
    );
  } else {
    note("T12 inconclusive", JSON.stringify(bashRes.data).slice(0, 200));
  }

  // ---- cleanup ----
  for (const id of [idA, idBad]) await j("DELETE", `/api/sessions/${id}`);
  bridge.kill("SIGTERM");
  console.log(`\n${pass} PASS / ${fail} FAIL / ${gap} GAP`);
  return fail;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.log("FATAL", e?.stack ?? e);
    bridge.kill("SIGTERM");
    process.exit(1);
  });
