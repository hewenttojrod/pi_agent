/**
 * visibility.mjs — aggregate harness state for the pi_agent visibility
 * dashboard (P3).
 *
 * The bridge mounts the host's ~/.pi at /root/.pi (compose: `~/.pi:/root/.pi`)
 * and runs with network_mode: host, so from inside the bridge:
 *   - `os.homedir()` = /root  →  `~/.pi/agent/...` is the SHARED host tree
 *   - `localhost:1234`        →  the host's LM Studio (loopback-only)
 *
 * Everything here is read-only. Zero dependencies (Node 22: fetch, fs, os).
 * Each source degrades independently: a missing/unreachable source yields a
 * `{reachable:false | count:0, ...}` block rather than failing the whole call.
 */
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

const HOME = homedir(); // /root in the bridge container (mounted host ~/.pi)
const AGENT = path.join(HOME, ".pi", "agent");
const LM_STUDIO_FALLBACK = "http://localhost:1234";

/** Resolve the LM Studio base URL: env → ~/.pi/agent/.env → fallback. */
function lmStudioUrl() {
  if (process.env.LM_STUDIO_URL) return process.env.LM_STUDIO_URL;
  try {
    const env = readFileSync(path.join(AGENT, ".env"), "utf8");
    const m = env.match(/^\s*LM_STUDIO_URL\s*=\s*(\S+)/m);
    if (m && m[1]) return m[1];
  } catch {
    /* no .env — use fallback */
  }
  return LM_STUDIO_FALLBACK;
}

function safeJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** LM Studio: active (loaded) model + full model list with state. */
async function lmStudio() {
  const url = lmStudioUrl();
  try {
    const r = await fetch(`${url}/api/v0/models`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok)
      return {
        reachable: true,
        httpStatus: r.status,
        activeModel: null,
        models: [],
      };
    const d = await r.json();
    const models = (d.data || []).map((m) => ({
      id: m.id,
      state: m.state,
      type: m.type,
      arch: m.arch,
      quantization: m.quantization,
      maxContext: m.max_context_length ?? null,
      loadedContext: m.loaded_context_length ?? null,
      capabilities: m.capabilities ?? [],
    }));
    const active = models.find((m) => m.state === "loaded")?.id ?? null;
    return {
      reachable: true,
      url,
      activeModel: active,
      modelCount: models.length,
      loadedCount: models.filter((m) => m.state === "loaded").length,
      models,
    };
  } catch (e) {
    return {
      reachable: false,
      url,
      activeModel: null,
      modelCount: 0,
      models: [],
      error: String(e?.message || e),
    };
  }
}

/** Background tasks from the shared pi-better-background-tasks registry (tmpdir).
 *  Unified host+bridge view: the pi-bridge container bind-mounts the host's
 *  /tmp/pi-better-background-tasks (docker-compose), so this reads the same
 *  registry the host sessions write (P3.2, closes B8). */
function bgTasks() {
  const base = path.join(tmpdir(), "pi-better-background-tasks", "tasks");
  let ids = [];
  try {
    ids = readdirSync(base);
  } catch {
    return { count: 0, active: 0, tasks: [] };
  }
  const TERMINAL = new Set([
    "succeeded",
    "failed",
    "cancelled",
    "terminated",
    "timed_out",
  ]);
  const tasks = [];
  for (const id of ids) {
    const meta = safeJson(path.join(base, id, "meta.json"));
    if (!meta) continue;
    tasks.push({
      id: meta.id,
      name: meta.name ?? null,
      kind: meta.kind ?? null,
      status: meta.status ?? null,
      startedAt: meta.startedAt ?? null,
      endedAt: meta.endedAt ?? null,
      lastExitCode: meta.lastExitCode ?? null,
      lastSignal: meta.lastSignal ?? null,
      cwd: meta.cwd ?? null,
      command: (meta.command || "").slice(0, 240),
    });
  }
  tasks.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  return {
    count: tasks.length,
    active: tasks.filter((t) => t.status && !TERMINAL.has(t.status)).length,
    tasks: tasks.slice(0, 50),
  };
}

/** RAG memory store: live count + the SAME audit the host `/rag-recall audit`
 *  runs (rule violations, doc-dup candidates, duplicate clusters). Imports the
 *  shared curation module (plain .mjs, Node builtins only) from the harness
 *  tree, so the numbers match the host audit by construction (P3.3).
 *  Report-only — remediation stays explicit (`/rag-recall consolidate`). */
async function ragStore() {
  const modPath = path.join(AGENT, "improvements", "rag-curation.mjs");
  let m;
  try {
    m = await import(modPath);
  } catch {
    return {
      available: false,
      note: `rag-curation.mjs not loadable at ${modPath} (harness move or Node too old).`,
    };
  }
  const dbPath = path.join(AGENT, "rag", "memory-vectors.db");
  let rows;
  try {
    rows = await m.readStore(dbPath);
  } catch {
    return {
      available: false,
      dbPath,
      note: "memory-vectors.db unreadable (missing, corrupt, or node:sqlite unavailable).",
    };
  }
  const flagged = { transient: [], choice: [], date: [], entity: [] };
  for (const r of rows) {
    const v = m.classifyFact(r.text);
    for (const reason of v.reasons) {
      const kind = String(reason).split(":")[0];
      if (kind in flagged)
        flagged[kind].push(
          `${r.id.slice(0, 8)} (${reason}) ${r.text.slice(0, 90)}`,
        );
    }
    const ent = m.entityConflation(r.text);
    if (ent.length > 0)
      flagged.entity.push(
        `${r.id.slice(0, 8)} (${ent.join(",")}) ${r.text.slice(0, 90)}`,
      );
  }
  // Parity with the extension audit: counts are the FULL counts; the payload
  // items array is capped (25/kind) for transport.
  const violations = {
    transient: flagged.transient.length,
    choice: flagged.choice.length,
    date: flagged.date.length,
    entity: flagged.entity.length,
  };
  for (const k of Object.keys(flagged)) flagged[k] = flagged[k].slice(0, 25);
  const clusters = m.findDuplicateClusters(rows);
  const clusterSamples = clusters.slice(0, 10).map((c) => {
    const winner = m.pickWinner(c);
    return {
      keep: winner.id.slice(0, 8),
      drop: c.filter((x) => x.id !== winner.id).map((x) => x.id.slice(0, 8)),
    };
  });
  // Corpus = harness doc tree (the extension's cwd-relative project entries are
  // out of scope — the bridge's cwd is the container's /app, spec §2/§5-R2).
  const docDirs = [
    path.join(AGENT, "improvements"),
    path.join(AGENT, "projects"),
    path.join(AGENT, "skills"),
    path.join(AGENT, "comparisons"),
    path.join(AGENT, "AGENTS.md"),
    path.join(AGENT, "LESSONS_LEARNED.md"),
  ];
  let docDups = { count: 0, samples: [] };
  try {
    const corpus = await m.readDocCorpus(docDirs);
    const found = m.findDocDuplicates(rows, corpus);
    docDups = {
      count: found.length,
      samples: found.slice(0, 15).map((d) => ({
        id: d.id.slice(0, 8),
        terms: d.terms ?? [],
        text: d.text.slice(0, 90),
      })),
    };
  } catch {
    docDups = { count: -1, samples: [], note: "doc-corpus walk failed" };
  }
  return {
    available: true,
    dbPath,
    count: rows.length,
    dedupThreshold: m.DEDUP_THRESHOLD,
    violations,
    flagged,
    docDups,
    clusters: { count: clusters.length, samples: clusterSamples },
  };
}
/** pi-sync: config + most recent backup + health (harness-doctor check 3 —
 *  single source of truth: judgeSync/collectSync). Remote reachability comes
 *  from the doctor's latest report (host-side, real SSH auth) — the container
 *  has no key, so ls-remote here would be a false signal (spec p3-4 R-AUTH). */
async function sync() {
  const cfg = safeJson(path.join(AGENT, "pi-sync.json"));
  if (!cfg) return { configured: false };
  const setup = cfg.syncSetups?.[cfg.activeSyncSetup] ?? null;
  const conn = cfg.storageConnections?.[setup?.storage?.connection] ?? null;
  let lastBackup = null;
  try {
    const files = readdirSync(path.join(AGENT, "pi-sync", "backups"));
    if (files.length) {
      const newest = files
        .map((f) => ({
          f,
          m: statSync(path.join(AGENT, "pi-sync", "backups", f)).mtimeMs,
        }))
        .sort((a, b) => b.m - a.m)[0];
      lastBackup = new Date(newest.m).toISOString();
    }
  } catch {
    /* no backups dir */
  }
  // Health (P3.4): the doctor's own collector (light = no network) + judge;
  // the doctor's latest host-side report carries the remote-aware verdict.
  let health = null;
  let healthNote = null;
  try {
    const doctor = await import(
      path.join(AGENT, "improvements", "harness-doctor.mjs")
    );
    const live = await doctor.collectSync({ agentDir: AGENT, mode: "light" });
    const report =
      safeJson(path.join(AGENT, "logs", "harness-doctor", "latest.json")) ??
      null;
    const results = Array.isArray(report?.results) ? report.results : [];
    const piSync = results.find((r) => r && r.name === "pi-sync") ?? null;
    const fallback = doctor.judgeSync(live);
    health = {
      localCommits: live.localCommits ?? null,
      lastSnapshotAgeDays: live.lastSnapshotAgeDays ?? null,
      includeHasImprovements: live.includeHasImprovements ?? null,
      extImportsImprovements: live.extImportsImprovements ?? null,
      remoteReachable: null,
      verdict: piSync?.status ?? fallback.status,
      reason: piSync?.detail ?? fallback.detail,
      suggestedAction:
        piSync?.suggestedAction ?? fallback.suggestedAction ?? null,
      doctorAsOf: report?.report?.ts ?? null,
      remoteNote:
        "Remote reachability is checked host-side by the doctor (SSH keys live on the host; " +
        "the bridge container has none). Verdict above is the doctor's, as of doctorAsOf.",
    };
  } catch (e) {
    healthNote = `health check unavailable: ${String(e?.message ?? e).slice(0, 120)}`;
  }
  return {
    configured: true,
    version: cfg.version ?? null,
    activeSyncSetup: cfg.activeSyncSetup ?? null,
    onSwitch: cfg.onSwitch ?? null,
    storage: conn ? { type: conn.type, remote: conn.remote } : null,
    automatic: setup?.sync?.automatic ?? false,
    include: setup?.sync?.include ?? [],
    branch: setup?.storage?.branch ?? null,
    lastBackup,
    health,
    healthNote,
  };
}

/** loop-police: enabled flag + key thresholds + persistent detection log.
 *  The detection log (HOOK_LOG) is appended by the pi-loop-police package —
 *  one JSONL line per detection. Read-only here; degrades to count 0 when the
 *  file is absent or a line is malformed (same defensive pattern as guardAudit). */
function loopPolice() {
  const cfgPath = path.join(
    AGENT,
    "npm",
    "node_modules",
    "pi-loop-police",
    "extensions",
    "loop-police.json",
  );
  const cfg = safeJson(cfgPath);
  if (!cfg)
    return {
      enabled: false,
      configPath: cfgPath,
      note: "loop-police.json not found at the package path.",
    };
  const keys = [
    "CONSECUTIVE_LOOP_LIMIT",
    "TOOL_LOOP_BAN",
    "STAGNATION_THRESHOLD",
    "SEMANTIC_THRESHOLD",
    "FILE_SCAN_LIMIT",
    "REREAD_WINDOW",
  ];
  const thresholds = {};
  for (const k of keys) if (k in cfg) thresholds[k] = cfg[k];
  const hookLog = String(cfg.HOOK_LOG ?? "").trim();
  let detections = {
    configured: Boolean(hookLog),
    logPath: hookLog || null,
    count: 0,
    byEvent: {},
    recent: [],
  };
  if (hookLog) {
    // Path resolution: absolute paths used as-is; a relative one is resolved
    // against the harness root. One wrinkle: the configured path is a HOST
    // absolute path (loop-police runs on the host), but this source may run
    // inside the pi-bridge container whose home differs — both see the same
    // shared harness tree mounted at <home>/.pi/agent, so when the literal
    // path is missing we re-anchor it onto this process's AGENT root.
    const marker = ".pi" + path.sep + "agent" + path.sep;
    let logPath = path.isAbsolute(hookLog)
      ? hookLog
      : path.join(AGENT, hookLog);
    if (!existsSync(logPath)) {
      const i = logPath.lastIndexOf(marker);
      if (i !== -1)
        logPath = path.join(AGENT, logPath.slice(i + marker.length));
    }
    let entries = [];
    try {
      const lines = readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean);
      entries = lines.flatMap((l) => {
        try {
          const e = JSON.parse(l);
          return e && typeof e === "object" && typeof e.event === "string"
            ? [e]
            : [];
        } catch {
          return [];
        }
      });
    } catch {
      entries = [];
    }
    const byEvent = {};
    for (const e of entries) byEvent[e.event] = (byEvent[e.event] ?? 0) + 1;
    detections = {
      configured: true,
      logPath,
      count: entries.length,
      byEvent,
      recent: entries.slice(-10).reverse(),
    };
  }
  return {
    enabled: true,
    configPath: cfgPath,
    thresholds,
    hookLogConfigured: detections.configured,
    hookCmdConfigured: Boolean(String(cfg.HOOK_CMD ?? "").trim()),
    detections,
    note: detections.configured
      ? "Detections are appended by pi-loop-police (HOOK_LOG sink); newest first in `recent`."
      : "Live loop detections are per-session and in-memory (emitted to the session bus); " +
        "set HOOK_LOG in loop-police.json to capture a persistent history file.",
  };
}

/**
 * Guard auto-approve audit (P4.5): recent JSONL entries (newest first) + a
 * summary of the policy file. Read-only; degrades to empty when absent.
 * The log is appended by the guard (extensions/guard.ts) in the pi process
 * — same host tree, mounted at /root/.pi here.
 */
function guardAudit() {
  const logPath = path.join(AGENT, "logs", "guard-auto-approve.jsonl");
  const policyPath = path.join(AGENT, "guard-approve-policy.json");
  let entries = [];
  try {
    const lines = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean);
    entries = lines.flatMap((l) => {
      try {
        const e = JSON.parse(l);
        return e && typeof e === "object" && typeof e.action === "string"
          ? [e]
          : [];
      } catch {
        return [];
      }
    });
  } catch {
    entries = [];
  }
  const policy = safeJson(policyPath);
  return {
    logPath,
    policyPath,
    count: entries.length,
    autoApproved: entries.filter((e) => e.action === "auto_approved").length,
    blockedByNever: entries.filter(
      (e) => e.action === "auto_approve_blocked_by_never",
    ).length,
    policy: policy
      ? {
          autoApproveRules: Array.isArray(policy.auto_approve)
            ? policy.auto_approve.length
            : 0,
          neverRules: Array.isArray(policy.never) ? policy.never.length : 0,
        }
      : null,
    recent: entries.slice(-10).reverse(),
  };
}

/** comparisons: count + 5 most recent by mtime. */
function comparisons() {
  const dir = path.join(AGENT, "comparisons");
  let files = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return { count: 0, recent: [] };
  }
  const recent = files
    .map((f) => {
      const m = statSync(path.join(dir, f)).mtimeMs;
      const d = safeJson(path.join(dir, f));
      // comparisons JSON: capture the model ids if the shape has them
      let models = null;
      if (d) {
        const cands =
          d.models ?? d.comparisons ?? d.results ?? d.entries ?? null;
        if (Array.isArray(cands))
          models = cands
            .map((x) =>
              typeof x === "string" ? x : (x?.model ?? x?.id ?? null),
            )
            .filter(Boolean);
      }
      return { file: f, mtime: new Date(m).toISOString(), models };
    })
    .sort((a, b) => (b.mtime > a.mtime ? 1 : -1))
    .slice(0, 5);
  return { count: files.length, recent };
}

/** offloads: count + 20 most recent offload calls.
 *  Source: ~/.pi/agent/offloads/offloads.json (written by ~/.pi/agent/bin/offload-run).
 *  Each record: {ts, role, target, instance, model, status, elapsed_s, tok_per_s, ...}. */
function offloads() {
  const file = path.join(AGENT, "offloads", "offloads.json");
  const d = safeJson(file);
  if (!Array.isArray(d)) return { count: 0, recent: [] };
  const recent = d
    .slice(-20)
    .reverse()
    .map((r) => ({
      ts: r.ts ?? null,
      role: r.role ?? null,
      target: r.target ?? null,
      instance: r.instance ?? null,
      model: r.model ?? null,
      status: r.status ?? null,
      elapsed_s: r.elapsed_s ?? null,
      tok_per_s: r.tok_per_s ?? null,
      attempts: r.attempts ?? null,
      reason: r.reason ?? null,
    }));
  return { count: d.length, recent };
}

/**
 * Aggregate everything for the dashboard.
 * @param {import("./session.mjs").SessionManager} manager
 * @param {{ status: () => object }} lmlock
 */
// ---------- File audit (P3.5) ----------
// Per-session changed-files manifest, parsed from the session transcripts
// (mutating tool calls: edit/write/trash). Transcript-derived (no shell);
// git status is the E2E cross-check, not a live per-poll call (spec R-GIT).
const FILE_AUDIT_SESSIONS = 12; // most recent transcripts to scan
const FILE_AUDIT_MAX_BYTES = 16 * 1024 * 1024; // per-file read cap
const FILE_AUDIT_FILES = 20; // per-session file list cap
const FILE_AUDIT_CACHE_MAX = 200;
const FILE_AUDIT_CACHE = new Map(); // fp -> { key, manifest }
const MUTATING_TOOLS = {
  edit: (a) => (a && a.file ? String(a.file) : null),
  write: (a) => (a && a.path ? String(a.path) : null),
  trash: (a) =>
    a && a.path && (a.action === "put" || a.action === "restore")
      ? String(a.path)
      : null,
};

function parseTranscript(fp, mtimeMs, size) {
  const key = `${fp}:${mtimeMs}:${size}`;
  const hit = FILE_AUDIT_CACHE.get(fp);
  if (hit && hit.key === key) return { ...hit.manifest, cached: true };
  let buf;
  let truncated = false;
  try {
    const fd = openSync(fp, "r");
    const len = Math.min(size, FILE_AUDIT_MAX_BYTES);
    buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, 0);
    closeSync(fd);
    truncated = size > FILE_AUDIT_MAX_BYTES;
  } catch (e) {
    return { error: String(e?.message ?? e).slice(0, 120) };
  }
  const counts = { edit: 0, write: 0, trash: 0 };
  const files = new Map();
  const lines = buf.toString("utf8").split("\n");
  for (const line of lines) {
    if (!line || line.indexOf('"toolCall"') === -1) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue; // non-JSON / partial line — skip
    }
    const content = obj?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const item of content) {
      if (!item || item.type !== "toolCall") continue;
      const extract = MUTATING_TOOLS[item.name];
      if (!extract) continue;
      const fpath = extract(item.arguments ?? {});
      if (!fpath) continue;
      counts[item.name] += 1;
      const ts = typeof obj?.timestamp === "string" ? obj.timestamp : null;
      const cur = files.get(fpath) ?? {
        path: fpath,
        count: 0,
        lastTs: null,
        tools: {},
      };
      cur.count += 1;
      cur.tools[item.name] = (cur.tools[item.name] ?? 0) + 1;
      if (ts && (!cur.lastTs || ts > cur.lastTs)) cur.lastTs = ts;
      files.set(fpath, cur);
    }
  }
  const manifest = {
    totalFiles: files.size,
    toolChanges: counts,
    files: [...files.values()]
      .sort((a, b) => ((b.lastTs ?? "") > (a.lastTs ?? "") ? 1 : -1))
      .slice(0, FILE_AUDIT_FILES),
    truncated,
  };
  if (FILE_AUDIT_CACHE.size > FILE_AUDIT_CACHE_MAX) FILE_AUDIT_CACHE.clear();
  FILE_AUDIT_CACHE.set(fp, { key, manifest });
  return manifest;
}

/** Per-session changed-files manifest (P3.5): the 12 most recent transcripts,
 *  each with tool-change counts + changed files (bounded). Report-only. */
function fileAudit() {
  const entries = listSessionEntries();
  const sessions = entries.slice(0, FILE_AUDIT_SESSIONS).map((e) => {
    const m = parseTranscript(e.fp, e.mtime, e.size);
    // filename: <ts-with-dashes>_<uuid>.jsonl
    const base = path.basename(e.fp, ".jsonl");
    const tsPart = base.split("_")[0] ?? null;
    const mts =
      tsPart &&
      /^(\d{4}-\d{2}-\d{2}T)(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(tsPart);
    return {
      cwd: e.dir.replace(/^--/, "").replace(/--$/, ""),
      startedAt: mts
        ? `${mts[1]}${mts[2]}:${mts[3]}:${mts[4]}.${mts[5]}Z`
        : null,
      endedAt: new Date(e.mtime).toISOString(),
      sizeBytes: e.size,
      ...m,
    };
  });
  return {
    generatedAt: new Date().toISOString(),
    totalScanned: entries.length,
    sessionCount: sessions.length,
    sessions,
  };
}

// ---------- Session trace (P3.6) ----------
// Tool timeline per session (name, args summary, duration, result class),
// paired call<->result by toolCallId. Error = high-precision markers only (R-ERR).
const TRACE_TIMELINE = 100; // focused-session timeline cap
const TRACE_CACHE_MAX = 200;
const TRACE_CACHE = new Map(); // fp -> { key, manifest, timeline }
const ERROR_MARKERS = [
  /\[E_/,
  /Traceback \(most recent call last\)/,
  /\berror TS\d+/,
  /\b(Syntax|Type|Reference|Range)Error:/,
  /TOOL CALL LOOP/,
];
const isErrorResult = (text) =>
  ERROR_MARKERS.some((re) => re.test(typeof text === "string" ? text : ""));

function summarizeArgs(args) {
  if (!args || typeof args !== "object") return "";
  const vals = [];
  for (const v of Object.values(args)) {
    if (typeof v === "string" && v.trim())
      vals.push(v.trim().replace(/\s+/g, " "));
    if (vals.length === 2) break;
  }
  return vals.join(" \u00b7 ").slice(0, 120);
}

function parseTrace(fp, mtimeMs, size) {
  const key = `${fp}:${mtimeMs}:${size}`;
  const hit = TRACE_CACHE.get(fp);
  if (hit && hit.key === key)
    return { manifest: hit.manifest, timeline: hit.timeline, cached: true };
  let buf;
  let truncated = false;
  try {
    const fd = openSync(fp, "r");
    const len = Math.min(size, FILE_AUDIT_MAX_BYTES);
    buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, 0);
    closeSync(fd);
    truncated = size > FILE_AUDIT_MAX_BYTES;
  } catch (e) {
    return {
      manifest: { error: String(e?.message ?? e).slice(0, 120) },
      timeline: [],
    };
  }
  const calls = new Map(); // id -> { ts, name, args }
  const results = new Map(); // callId -> { ts, text }
  for (const line of buf.toString("utf8").split("\n")) {
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue; // non-JSON / partial line — skip
    }
    const msg = obj?.message;
    if (!msg) continue;
    const ts = typeof obj.timestamp === "string" ? obj.timestamp : null;
    if (msg.role === "assistant" && Array.isArray(msg.content)) {
      for (const item of msg.content) {
        if (item && item.type === "toolCall" && item.id)
          calls.set(item.id, {
            ts,
            name: item.name,
            args: summarizeArgs(item.arguments),
          });
      }
    } else if (msg.role === "toolResult" && msg.toolCallId) {
      let text = "";
      for (const c of msg.content ?? [])
        if (c && c.type === "text") {
          text = c.text ?? "";
          break;
        }
      results.set(msg.toolCallId, { ts, text });
    }
  }
  let errorCount = 0;
  const timeline = [];
  for (const [id, call] of calls) {
    const res = results.get(id);
    let result = "pending";
    let durationMs = null;
    if (res) {
      const isError = isErrorResult(res.text);
      if (isError) errorCount += 1;
      result = isError ? "error" : "ok";
      if (call.ts && res.ts) {
        const d = new Date(res.ts) - new Date(call.ts);
        durationMs = d > 0 ? d : 0;
      }
    }
    timeline.push({
      ts: call.ts,
      name: call.name,
      args: call.args,
      durationMs,
      result,
    });
  }
  timeline.sort((a, b) => ((a.ts ?? "") < (b.ts ?? "") ? -1 : 1));
  const manifest = { totalCalls: calls.size, errorCount, truncated };
  if (TRACE_CACHE.size > TRACE_CACHE_MAX) TRACE_CACHE.clear();
  TRACE_CACHE.set(fp, { key, manifest, timeline });
  return { manifest, timeline };
}

/** Per-session tool timeline (P3.6): recent sessions with call/error counts;
 *  the focused (most recent) session carries the last 100 timeline entries. */
function trace() {
  const entries = listSessionEntries();
  const sessions = entries.slice(0, 12).map((e, i) => {
    const { manifest, timeline } = parseTrace(e.fp, e.mtime, e.size);
    const base = path.basename(e.fp, ".jsonl");
    const tsPart = base.split("_")[0] ?? null;
    const mts =
      tsPart &&
      /^(\d{4}-\d{2}-\d{2}T)(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(tsPart);
    const s = {
      cwd: e.dir.replace(/^--/, "").replace(/--$/, ""),
      startedAt: mts
        ? `${mts[1]}${mts[2]}:${mts[3]}:${mts[4]}.${mts[5]}Z`
        : null,
      endedAt: new Date(e.mtime).toISOString(),
      sizeBytes: e.size,
      totalCalls: manifest.totalCalls ?? 0,
      errorCount: manifest.errorCount ?? 0,
      truncated: manifest.truncated ?? false,
      focused: i === 0,
    };
    if (manifest.error) s.parseError = manifest.error;
    if (i === 0) s.timeline = timeline.slice(-TRACE_TIMELINE);
    return s;
  });
  return {
    generatedAt: new Date().toISOString(),
    totalScanned: entries.length,
    sessionCount: sessions.length,
    sessions,
  };
}

// Shared by fileAudit (P3.5) and trace (P3.6): recent transcript entries.
function listSessionEntries() {
  const sessionsRoot = path.join(AGENT, "sessions");
  let dirs = [];
  try {
    dirs = readdirSync(sessionsRoot);
  } catch {
    dirs = [];
  }
  const entries = [];
  for (const d of dirs) {
    const dirPath = path.join(sessionsRoot, d);
    let names = [];
    try {
      names = readdirSync(dirPath, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith(".jsonl"))
        .map((e) => e.name);
    } catch {
      continue;
    }
    for (const n of names) {
      const fp = path.join(dirPath, n);
      try {
        const st = statSync(fp);
        entries.push({ fp, dir: d, mtime: st.mtimeMs, size: st.size });
      } catch {
        /* skip unreadable */
      }
    }
  }
  entries.sort((a, b) => b.mtime - a.mtime);
  return entries;
}

// ---------- Retention (P4-B) ----------
// Single source: the shared policy module (improvements/session-retention.mjs) —
// panel numbers match the host report by construction (P3.3 pattern). The active
// set comes from the live bridge registry (this process knows its own sessions).
async function retention(manager) {
  const modPath = path.join(AGENT, "improvements", "session-retention.mjs");
  let m;
  try {
    m = await import(modPath);
  } catch {
    return {
      available: false,
      note: `session-retention.mjs not loadable at ${modPath} (harness move or Node too old).`,
    };
  }
  const activeSet = new Set(
    (manager?.list?.() ?? [])
      .map((s) => s?.sessionFile)
      .filter((f) => typeof f === "string" && f),
  );
  const report = m.retentionReport({
    sessionsDir: path.join(AGENT, "sessions"),
    windowDays: m.DEFAULT_WINDOW_DAYS,
    activeSet,
  });
  report.active.note = `${activeSet.size} active (bridge registry)`;
  return report;
}

export async function getVisibility(manager, lmlock) {
  const [
    lm,
    syncState,
    loopPoliceState,
    ragState,
    fileAuditState,
    traceState,
    retentionState,
    comps,
    offs,
  ] = await Promise.all([
    lmStudio(),
    Promise.resolve(sync()),
    Promise.resolve(loopPolice()),
    Promise.resolve(ragStore()),
    Promise.resolve(fileAudit()),
    Promise.resolve(trace()),
    Promise.resolve(retention(manager)),
    Promise.resolve(comparisons()),
    Promise.resolve(offloads()),
  ]);
  return {
    bridge: {
      ok: true,
      node: process.version,
      pid: process.pid,
      cwd: process.cwd(),
      sessionCount: manager.list().length,
    },
    sessions: manager.list(),
    lock: lmlock.status(),
    lmStudio: lm,
    bgTasks: bgTasks(),
    sync: syncState,
    loopPolice: loopPoliceState,
    ragStore: ragState,
    fileAudit: fileAuditState,
    trace: traceState,
    retention: retentionState,
    guardAudit: guardAudit(),
    comparisons: comps,
    offloads: offs,
  };
}
