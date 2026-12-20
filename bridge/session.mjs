/**
 * session.mjs — pi RPC session manager for the pi_agent bridge.
 *
 * Owns one or more `pi --mode rpc` child processes and exposes:
 *   - sendCommand()      one-shot RPC commands (state, models, fork, ...)
 *   - promptGated()      prompt + generation gate (lm-lock) + wait for settled
 *   - subscribe()        event fan-out (SSE-ready) with seq + replay
 *   - answerUI()         resolve pending extension_ui_request dialogs
 *   - status/stop        lifecycle
 *
 * Protocol notes (docs/rpc.md, verified in P0 spike):
 *   - stdout is LF-framed JSON (NOT readline-safe) — split on \n manually
 *   - responses correlate by `id`; dialog methods emit `extension_ui_request`
 *   - `agent_settled` ends a turn; `aborted:true` on stop/abort
 */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import * as lmlock from "./lmlock.mjs";

const PI_BIN =
  process.env.PI_BIN || path.join(homedir(), ".pi", "agent", "bin", "pi");
const BUFFER_LIMIT = 500;
const PROMPT_SETTLED_TIMEOUT_MS =
  Number(process.env.PI_BRIDGE_SETTLED_MS) || 600_000;
// Dialog methods that block the agent until the client answers (docs/
// rpc-extension-ui.md). Everything else (notify/setStatus/setWidget) is
// fire-and-forget.
const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

class Session {
  constructor(opts) {
    this.id = `s-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
    this.name = opts.name || "bridge-session";
    this.cwd = opts.cwd || process.cwd();
    this.model = opts.model || null;
    this.provider = opts.provider || null;
    // #25 locked workflow → READ-ONLY session: mutating built-in tools excluded,
    // so the running model can prompt/respond/research but never edit files or
    // mutate the project. Questions + plan output are worker-side, unaffected.
    this.readOnly = !!opts.readOnly;
    this.createdAt = new Date().toISOString();
    this.status = "starting";
    this.exitInfo = null;
    this.seq = 0;
    this.buffer = []; // {seq, rec}
    this.subscribers = new Set(); // fn({seq, rec})
    this.uiPending = new Map(); // id -> record
    this.pendingResponses = new Map(); // id -> {resolve, reject, command, timer}
    this.settledWaiters = []; // fn(rec|null)
    this.reqSeq = 0;
    this.stderrTail = "";
    this.spawned = null;
    this.sessionFile = null; // absolute path of THIS session's JSONL (from get_state)
  }

  spawnArgs(resume) {
    const args = ["--mode", "rpc", "--approve", "--name", this.name];
    if (this.model) args.push("--model", this.model);
    // READ-ONLY session (#25): exclude the mutation-capable built-in tools
    // (write/edit/bash — bash can run arbitrary mutating commands). Reading/
    // research stays available: read/grep/find/ls + MCP fetch/search/tavily/context7.
    if (this.readOnly) {
      const excl = process.env.PI_READONLY_EXCLUDE_TOOLS || "write,edit,bash";
      args.push("--exclude-tools", excl);
      args.push(
        "--append-system-prompt",
        "You are in READ-ONLY research mode. You may read files, search, fetch web" +
          " docs, reason, respond to prompts, ask clarifying questions (NEEDS_INPUT)," +
          " and produce plan output — but you must NEVER edit/create/delete files or" +
          " run any command that changes the project. Prompt/response only.",
      );
    }
    if (resume && this.sessionFile) args.push("--session", this.sessionFile);
    return args;
  }

  spawnOpts() {
    return {
      cwd: this.cwd,
      env: { ...process.env, NO_COLOR: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      // P5.2 (24h fix): make pi a process-group leader so stop()/shutdown can kill
      // the WHOLE tree (pi + its bash commands, subagents, bg tasks) — not just the
      // direct child, which previously orphaned pi's children (the core leak).
      detached: true,
    };
  }

  spawn() {
    const child = (this.spawned = spawn(
      PI_BIN,
      this.spawnArgs(false),
      this.spawnOpts(),
    ));
    this.wireChild(child);
    return this;
  }

  wireChild(child) {
    child.stderr.on("data", (d) => {
      this.stderrTail = (this.stderrTail + d.toString()).slice(-4000);
    });
    child.on("exit", (code, signal) => {
      this.exitInfo = { code, signal, at: new Date().toISOString() };
      this.setStatus(code === 0 ? "idle" : "terminated");
      this.broadcast({ type: "session_exited", code, signal, id: this.id });
      for (const w of this.settledWaiters.splice(0)) w(null);
      for (const p of [...this.pendingResponses.values()]) {
        clearTimeout(p.timer);
        p.reject(new Error("session ended"));
      }
      this.pendingResponses.clear();
    });
    child.on("error", (e) => {
      this.setStatus("error");
      this.exitInfo = { error: String(e), at: new Date().toISOString() };
    });
    let buf = "";
    child.stdout.on("data", (d) => {
      buf += d.toString("utf8");
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, "");
        buf = buf.slice(idx + 1);
        if (!line.trim()) continue;
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          this.broadcast({ type: "<unparseable>", line: line.slice(0, 200) });
          continue;
        }
        this.onRecord(rec);
      }
    });
  }

  /** P4.7: resume a STOPPED session — re-spawn pi with `--session <this.sessionFile>`
   * so it re-loads the persisted conversation. De-risked by spike: `--session <file>`
   * works in RPC mode and `get_state` reports the loaded `messageCount`. Identity
   * (id/name/cwd/model/sessionFile/subscribers) is preserved; per-process state
   * (buffer, pending, exitInfo) is reset. */
  async resume() {
    if (this.isAlive())
      return {
        ok: true,
        already: true,
        messageCount: this.initialState?.messageCount ?? null,
      };
    if (!this.sessionFile)
      throw new Error(
        "no session file captured for this session — cannot resume",
      );
    this.exitInfo = null;
    this.stderrTail = "";
    this.buffer = [];
    this.uiPending = new Map();
    for (const p of [...this.pendingResponses.values()]) {
      clearTimeout(p.timer);
      p.reject(new Error("session resumed"));
    }
    this.pendingResponses = new Map();
    this.settledWaiters = [];
    this.status = "starting";
    this.spawned = spawn(PI_BIN, this.spawnArgs(true), this.spawnOpts());
    this.wireChild(this.spawned);
    let state = null;
    for (let i = 0; i < 25; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try {
        state = await this.sendCommand("get_state", {}, 6000);
        if (state?.success) break;
      } catch {
        /* not ready yet — retry */
      }
    }
    if (state?.success) {
      this.initialState = state;
      if (state?.data?.sessionFile) this.sessionFile = state.data.sessionFile;
      this.status = "ready";
      this.broadcast({
        type: "session_resumed",
        id: this.id,
        messageCount: state.data.messageCount,
      });
      return { ok: true, messageCount: state.data.messageCount };
    }
    this.status = "error";
    return { ok: false, error: "resume: pi did not become ready (12s)" };
  }

  setStatus(s) {
    this.status = s;
    this.broadcast({ type: "session_status", status: s, id: this.id });
  }

  onRecord(rec) {
    if (rec.type === "response") {
      const p = this.pendingResponses.get(rec.id);
      if (p) {
        this.pendingResponses.delete(rec.id);
        clearTimeout(p.timer);
        p.resolve(rec);
      }
      return; // responses are per-request, not part of the event feed
    }
    if (rec.type === "extension_ui_request") {
      // Only dialog methods block the agent awaiting a client answer. The
      // fire-and-forget methods (notify/setStatus/setWidget) are broadcast
      // but must NOT be tracked as pending — they never receive a response
      // (docs/rpc-extension-ui.md), so tracking them makes uiPending grow
      // without bound and breaks "pending dialogs" semantics.
      if (rec.id && DIALOG_METHODS.has(rec.method))
        this.uiPending.set(rec.id, rec);
      this.broadcast(rec);
      return;
    }
    if (rec.type === "extension_ui_response" && rec.id) {
      if (this.uiPending.delete(rec.id)) return;
      this.broadcast(rec);
      return;
    }
    if (rec.type === "agent_settled") {
      const waiters = this.settledWaiters.splice(0);
      this.broadcast(rec);
      for (const w of waiters) w(rec);
      return;
    }
    this.broadcast(rec);
  }

  broadcast(rec) {
    const entry = { seq: ++this.seq, rec };
    this.buffer.push(entry);
    if (this.buffer.length > BUFFER_LIMIT)
      this.buffer.splice(0, this.buffer.length - BUFFER_LIMIT);
    for (const fn of this.subscribers) {
      try {
        fn(entry);
      } catch {
        /* subscriber errors must not kill the session */
      }
    }
  }

  subscribe(fn, since = 0) {
    this.subscribers.add(fn);
    for (const entry of this.buffer) if (entry.seq > since) fn(entry);
    return () => this.subscribers.delete(fn);
  }

  sendCommand(command, fields = {}, timeoutMs = 60_000) {
    if (!this.isAlive())
      return Promise.reject(new Error("session is stopped — resume it first"));
    return new Promise((resolve, reject) => {
      const id = `${this.id}-req-${++this.reqSeq}`;
      const timer = setTimeout(() => {
        this.pendingResponses.delete(id);
        reject(new Error(`timeout waiting for ${command} response`));
      }, timeoutMs);
      this.pendingResponses.set(id, { resolve, reject, command, timer });
      const ok = this.spawned?.stdin?.write(
        JSON.stringify({ id, type: command, ...fields }) + "\n",
      );
      if (!ok) this.stderrTail += "\n[warn] stdin backpressure";
    });
  }

  /**
   * Generation-gated prompt (T7.1). Acquires the LM Studio run lock (refused
   * while a batch run is active), sends the prompt, and returns IMMEDIATELY
   * with disposition "started". The lock is held until `agent_settled` (or
   * session death / timeout), so the bridge never overlaps a generation with a
   * model switch.
   *
   * Non-blocking on purpose: a guard-gated prompt cannot settle until the
   * client answers the confirm dialog, and the client can only do that after
   * this call returns. The GUI watches SSE for `agent_settled` +
   * `extension_ui_request` and answers the dialog out-of-band.
   */
  async promptGated(message, systemPrompt) {
    if (!this.isAlive())
      return { ok: false, error: "session is stopped — resume it first" };
    const acquired = lmlock.acquire("pi-bridge");
    if (!acquired.ok)
      return { ok: false, error: `generation refused: ${acquired.error}` };
    const runId = acquired.runId;
    let released = false;
    const heartbeat = setInterval(() => lmlock.touch(runId), 60_000);
    heartbeat.unref?.();
    const release = () => {
      if (released) return;
      released = true;
      clearInterval(heartbeat);
      lmlock.release(runId);
    };
    // Safety net: release even if settled never fires (session dies mid-turn).
    const safety = setTimeout(release, PROMPT_SETTLED_TIMEOUT_MS);
    safety.unref?.();
    const settledWaiter = () => {
      clearTimeout(safety);
      release();
    };
    this.settledWaiters.push(settledWaiter);
    const removeWaiter = () => {
      const i = this.settledWaiters.indexOf(settledWaiter);
      if (i !== -1) this.settledWaiters.splice(i, 1);
    };
    const fields = { message };
    if (systemPrompt) fields.systemPrompt = systemPrompt;
    const started = await this.sendCommand("prompt", fields, 30_000);
    if (started.success === false) {
      removeWaiter();
      clearTimeout(safety);
      release();
      return { ok: false, error: started.error ?? "prompt not accepted" };
    }
    const disposition = started.data?.disposition ?? "started";
    if (disposition === "handled") {
      // Extension command consumed the prompt (e.g. /handoff): no agent run
      // started, so `agent_settled` will never fire and waiting would hold
      // the LM lock for the full safety timeout. Release immediately.
      // (docs/rpc-commands.md; pi rpc-client.js: "if the disposition is
      // 'handled', ... don't wait for agent_settled.")
      removeWaiter();
      clearTimeout(safety);
      release();
    }
    return { ok: true, runId, disposition };
  }

  answerUI(id, answer) {
    if (!this.uiPending.has(id))
      return { ok: false, error: "no pending UI request with that id" };
    this.uiPending.delete(id);
    const line =
      JSON.stringify({ type: "extension_ui_response", id, ...answer }) + "\n";
    this.spawned.stdin.write(line);
    return { ok: true };
  }

  listUI() {
    return [...this.uiPending.values()];
  }

  /**
   * History for the GUI: replay THIS session's persisted JSONL (source of
   * truth; the SSE buffer is capped at 500 entries) into render-ready entries.
   *
   * File resolution: pi reports its own sessionFile in `get_state` (the exact
   * JSONL it uses). NOTE: do NOT resolve by "newest JSONL in the cwd dir" —
   * pi creates the file lazily on the first message, so a fresh session would
   * resolve to a PREVIOUS session's file (or none) and cross-leak history.
   */
  history() {
    const file = this.sessionFile;
    if (!file) return { entries: [], error: "sessionFile unknown" };
    let raw;
    try {
      raw = readFileSync(file, "utf8");
    } catch {
      return {
        entries: [],
        error: "session file not written yet (no messages)",
      };
    }
    const entries = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (rec.type !== "message" || !rec.message) continue;
      const m = rec.message;
      if (m.role === "user") {
        entries.push({ role: "user", text: textOf(m.content) });
      } else if (m.role === "assistant") {
        const blocks = [];
        for (const b of m.content ?? []) {
          if (b.type === "text" && b.text)
            blocks.push({ type: "text", text: b.text });
          else if (b.type === "thinking" && b.thinking)
            blocks.push({ type: "thinking", text: b.thinking });
          else if (b.type === "toolCall")
            blocks.push({
              type: "toolCall",
              id: b.id,
              name: b.name,
              args: b.arguments ?? {},
            });
        }
        if (blocks.length) entries.push({ role: "assistant", blocks });
      } else if (m.role === "toolResult") {
        entries.push({
          role: "toolResult",
          toolCallId: m.toolCallId,
          name: m.name ?? null,
          isError: Boolean(m.isError),
          text: textOf(m.content),
        });
      }
    }
    return { entries };
  }

  /** P5.2 (24h fix): kill the whole pi process group (pi + its children), not just
   * the direct child. The group id equals the child's pid (set by detached:true).
   * Falls back to a direct kill if the group signal fails (group already gone). */
  killGroup(signal) {
    const pid = this.spawned?.pid;
    if (pid == null) return;
    try {
      process.kill(-pid, signal);
    } catch {
      try {
        this.spawned.kill(signal);
      } catch {
        /* already gone */
      }
    }
  }

  /** P5.4: is the pi child still alive? */
  isAlive() {
    return (
      this.spawned != null &&
      this.spawned.exitCode == null &&
      this.spawned.signalCode == null
    );
  }

  async stop() {
    if (!this.spawned || this.exitInfo) return;
    this.killGroup("SIGTERM");
    await new Promise((r) => setTimeout(r, 1500));
    if (!this.exitInfo) this.killGroup("SIGKILL");
  }

  info() {
    return {
      id: this.id,
      name: this.name,
      cwd: this.cwd,
      model: this.model,
      provider: this.provider,
      readOnly: !!this.readOnly,
      status: this.status,
      createdAt: this.createdAt,
      seq: this.seq,
      pid: this.spawned?.pid ?? null,
      uiPending: this.listUI(),
      exitInfo: this.exitInfo,
      stderrTail: this.stderrTail.slice(-800) || null,
      sessionFile: this.sessionFile,
    };
  }
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content))
    return content
      .map((b) => (typeof b === "string" ? b : (b?.text ?? "")))
      .join("");
  return "";
}

export class SessionManager {
  constructor() {
    this.sessions = new Map();
  }

  async create(opts) {
    const s = new Session(opts);
    this.sessions.set(s.id, s);
    s.spawn();
    // Initial state fetch (best-effort; pi takes ~1-3s to boot)
    try {
      await new Promise((r) => setTimeout(r, 1200));
      const state = await s.sendCommand("get_state", {}, 15_000);
      s.initialState = state;
      // Authoritative path of this session's JSONL (pi creates the file
      // lazily on the first message — it may not exist yet).
      if (state?.success && state?.data?.sessionFile) {
        s.sessionFile = state.data.sessionFile;
      }
      s.setStatus(state.success ? "ready" : "starting");
    } catch {
      s.initialState = null;
    }
    return s;
  }

  get(id) {
    return this.sessions.get(id) ?? null;
  }
  list() {
    return [...this.sessions.values()].map((s) => s.info());
  }
  async remove(id) {
    const s = this.sessions.get(id);
    if (!s) return false;
    await s.stop();
    this.sessions.delete(id);
    return true;
  }
  async stopAll() {
    await Promise.all([...this.sessions.values()].map((s) => s.stop()));
  }

  /** P5.4 (P4.7-adjusted): release the event buffer of sessions whose pi process
   * died (exitInfo set) — a dead session's buffer stops growing but would otherwise
   * linger in memory over long runs. We KEEP the session in the map so it stays
   * RESUMABLE: the old behavior (delete the whole session after ~30s) broke P4.7
   * resume, because resume needs the session's id/cwd/model/sessionFile, which the
   * reaper would have discarded. Returns the count of buffers released. */
  reapDead() {
    let n = 0;
    for (const s of this.sessions.values()) {
      if (s.exitInfo && s.buffer.length > 0) {
        s.buffer.length = 0;
        n += 1;
      }
    }
    return n;
  }

  /** P5.4: start a periodic reaper that cleans up dead sessions (unref'd so it
   * doesn't hold the process open). */
  startReaper(intervalMs = 30_000) {
    if (this._reaper) return;
    this._reaper = setInterval(() => {
      try {
        this.reapDead();
      } catch {
        /* never let the reaper throw */
      }
    }, intervalMs);
    this._reaper.unref?.();
  }

  /** P5.4: per-session liveness for /health (status + whether pi is alive + buffer). */
  summary() {
    const out = {};
    for (const [key, s] of this.sessions) {
      out[key] = {
        status: s.status,
        alive: s.isAlive(),
        buffer: s.buffer.length,
      };
    }
    return out;
  }
}
