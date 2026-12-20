/**
 * capabilities.mjs — self-describing surface of the pi_agent bridge (Idea #14).
 *
 * Goal: the web UI (pvrd client) must pick up NEW tooling/improvements
 * automatically, without hard-coding each new system into the client.
 *
 * Two endpoints built on this module:
 *
 *   GET /api/capabilities   — the MANIFEST:
 *     - schemaVersion: bump when the manifest shape changes
 *     - endpoints:      every bridge API route (method + path + description)
 *     - panels:         one entry per visibility panel (id/title/description/
 *                       source/endpoint/refreshMs) — see panel() for the
 *                       no-hard-coding guarantee
 *     - tooling:        inventory of the pi harness (extensions, installed
 *                       pi-* npm packages, MCP servers, skills, subagent
 *                       definitions, policy files) — a NEW extension/MCP/skill
 *                       shows up here with ZERO bridge or client changes
 *
 *   GET /api/panels/:id     — ONE panel's data: { panel, data }.
 *     `panels()` is derived from the live /api/visibility keys, and ANY key
 *     not in PANEL_META is auto-promoted to a generic panel entry. So adding
 *     a source to visibility.mjs (e.g. a trash panel, an autopilot panel)
 *     requires no changes anywhere else — the client can render any panel
 *     generically from the manifest + its /api/panels/:id data.
 *
 * Read-only, zero dependencies (Node >= 22). Every scan degrades
 * independently: a missing source yields an empty/flagged block, never a
 * failure of the whole manifest (same convention as visibility.mjs).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const SCHEMA_VERSION = 1;
const AGENT = path.join(homedir(), ".pi", "agent");

/**
 * Bridge API routes — single source of truth for the manifest's `endpoints`.
 * Keep in sync with the handlers in server.mjs (small, stable table).
 */
export const API_ROUTES = [
  {
    method: "GET",
    path: "/health",
    description: "Liveness: ok, session count, LM lock state.",
  },
  {
    method: "GET",
    path: "/api/lock",
    description: "LM Studio run-lock status (free/holder).",
  },
  {
    method: "GET",
    path: "/api/models",
    description: "Available models via any ready session.",
  },
  {
    method: "GET",
    path: "/api/visibility",
    description: "Aggregate harness state (all panels at once).",
  },
  {
    method: "GET",
    path: "/api/capabilities",
    description: "This manifest: endpoints, panels, tooling inventory.",
  },
  {
    method: "GET",
    path: "/api/panels/:id",
    description:
      "One panel's data: { panel, data }. id must be a /api/visibility key.",
  },
  { method: "GET", path: "/api/sessions", description: "List sessions." },
  {
    method: "POST",
    path: "/api/sessions",
    description: "Create session {name?, cwd?, model?, provider?}.",
  },
  { method: "GET", path: "/api/sessions/:id", description: "Session info." },
  {
    method: "DELETE",
    path: "/api/sessions/:id",
    description: "Stop + remove session.",
  },
  {
    method: "POST",
    path: "/api/sessions/:id/command",
    description: "RPC command {command, fields?, timeoutMs?}.",
  },
  {
    method: "POST",
    path: "/api/sessions/:id/prompt",
    description: "LM-locked prompt {message, systemPrompt?}.",
  },
  {
    method: "GET",
    path: "/api/sessions/:id/events",
    description: "SSE event stream ?since=N.",
  },
  {
    method: "POST",
    path: "/api/sessions/:id/ui",
    description: "Answer a UI request {id, confirmed?/value?/cancelled?}.",
  },
  {
    method: "GET",
    path: "/api/sessions/:id/history",
    description: "Render-ready history from the persisted JSONL.",
  },
  {
    method: "GET",
    path: "/api/sessions/:id/export",
    description: "Session as a downloadable .html (export_html).",
  },
];

/**
 * Descriptive metadata for KNOWN visibility panels. Panels not listed here
 * are still exposed — `panels()` auto-promotes them (see below), so a new
 * visibility source needs zero changes here or in the client.
 */
const PANEL_META = {
  bridge: {
    title: "Bridge",
    description: "Bridge process state: node version, pid, cwd, session count.",
    source: "bridge process",
    refreshMs: 30000,
  },
  sessions: {
    title: "Sessions",
    description: "Active pi RPC sessions owned by this bridge.",
    source: "bridge session manager",
    refreshMs: 5000,
  },
  lock: {
    title: "LM Studio lock",
    description: "LM Studio run lock: free or held by a batch/bridge job.",
    source: "lock file (LM_LOCK_PATH)",
    refreshMs: 5000,
  },
  lmStudio: {
    title: "LM Studio",
    description:
      "Local model server: reachability, active (loaded) model, full model list.",
    source: "LM Studio HTTP API (LM_STUDIO_URL)",
    refreshMs: 15000,
  },
  bgTasks: {
    title: "Background tasks",
    description:
      "Unified pi-better-background-tasks registry (host + bridge share it via the container's /tmp bind-mount).",
    source: "tmpdir/pi-better-background-tasks (host registry, shared mount)",
    refreshMs: 10000,
  },
  sync: {
    title: "pi-sync",
    description:
      "pi-sync config + newest backup + health (doctor check 3: snapshot commits, last-snapshot age, remote-aware verdict, include coverage)",
    source:
      "~/.pi/agent/pi-sync.json + pi-sync/backups/ + logs/harness-doctor/latest.json (doctor verdict)",
    refreshMs: 60000,
  },
  loopPolice: {
    title: "Loop police",
    description:
      "pi-loop-police config + persistent detection log (HOOK_LOG): total count, by-event, newest 10.",
    source:
      "npm/node_modules/pi-loop-police/extensions/loop-police.json + ~/.pi/agent/logs/loop-police-detections.jsonl",
    refreshMs: 30000,
  },
  ragStore: {
    title: "RAG store",
    description:
      "Live memory-store state: count + the same audit /rag-recall audit runs (violations, doc-dup candidates, duplicate clusters). Report-only.",
    source:
      "~/.pi/agent/rag/memory-vectors.db + improvements/rag-curation.mjs (shared curation code)",
    refreshMs: 60000,
  },
  fileAudit: {
    title: "File audit",
    description:
      "Per-session changed-files manifest (edit/write/trash tool events from session transcripts)",
    source: "~/.pi/agent/sessions/**/*.jsonl",
    refreshMs: 60000,
  },
  trace: {
    title: "Session trace",
    description:
      "Per-session tool timeline (name, args, duration, result class) from session transcripts; focused session shows the last 100 calls, errors highlighted",
    source: "~/.pi/agent/sessions/**/*.jsonl",
    refreshMs: 60000,
  },
  retention: {
    title: "Session retention",
    description:
      "Retention policy (p4b, 14d window): exempt (active + pi-agent-owned + window) vs archive candidates (scratch discardable / main review); report-only, archiving via the trash tool",
    source: "~/.pi/agent/sessions (shared session-retention.mjs policy module)",
    refreshMs: 60000,
  },
  guardAudit: {
    title: "Guard auto-approve audit",
    description:
      "Guard auto-approve policy summary + recent audit-log entries.",
    source:
      "~/.pi/agent/logs/guard-auto-approve.jsonl + guard-approve-policy.json",
    refreshMs: 30000,
  },
  comparisons: {
    title: "Comparisons",
    description: "Multi-model comparison runs: count + most recent files.",
    source: "~/.pi/agent/comparisons/",
    refreshMs: 60000,
  },
  offloads: {
    title: "Win-tower offloads",
    description:
      "Offload calls: win-tower when up, else host-session fallback. Count + most recent (role, target, model, status, latency).",
    source:
      "~/.pi/agent/offloads/offloads.json (via ~/.pi/agent/bin/offload-run)",
    refreshMs: 15000,
  },
};

function humanize(id) {
  const s = String(id)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/**
 * Panel list derived from the LIVE visibility keys.
 * Known keys get rich metadata; unknown keys are auto-promoted to a generic
 * entry (title from the id). Order: known panels in PANEL_META order first,
 * then unknowns alphabetically — stable, and new panels never break the list.
 */
export function panels(visibility) {
  const keys = Object.keys(visibility || {});
  const known = keys.filter((k) => k in PANEL_META);
  const unknown = keys
    .filter((k) => !(k in PANEL_META))
    .sort((a, b) => (a > b ? 1 : -1));
  const order = [...known, ...unknown];
  return order.map((id) => {
    const meta = PANEL_META[id];
    return {
      id,
      title: meta?.title ?? humanize(id),
      description:
        meta?.description ??
        `(auto-discovered panel — add metadata to capabilities.mjs PANEL_META if desired)`,
      source: meta?.source ?? "visibility.mjs",
      endpoint: `/api/panels/${encodeURIComponent(id)}`,
      refreshMs: meta?.refreshMs ?? 30000,
      known: Boolean(meta),
    };
  });
}

// ---- tooling inventory (all read-only, all degrade independently) ----------

function safeReaddir(dir) {
  try {
    return readdirSync(dir).sort((a, b) => (a > b ? 1 : -1));
  } catch {
    return [];
  }
}

function mtimeIso(p) {
  try {
    return new Date(statSync(p).mtimeMs).toISOString();
  } catch {
    return null;
  }
}

/** ~/.pi/agent/extensions: files are extensions, dirs are extension bundles. */
function extensions() {
  const base = path.join(AGENT, "extensions");
  return safeReaddir(base).map((name) => {
    const p = path.join(base, name);
    let isDir = false;
    try {
      isDir = statSync(p).isDirectory();
    } catch {
      return { name, kind: "unknown" };
    }
    return {
      // clean display name (strip the .ts extension; dirs stay as-is)
      name: !isDir && name.endsWith(".ts") ? name.slice(0, -3) : name,
      kind: isDir ? "extension-dir" : "extension",
      mtime: mtimeIso(p),
    };
  });
}

/** Installed harness packages: pi-* / rpiv-* under npm/node_modules (incl. scoped). */
function npmPackages() {
  const nm = path.join(AGENT, "npm", "node_modules");
  const out = [];
  const consider = (name, dir) => {
    if (!/^(pi-|rpiv-)/.test(name)) return;
    let version = null;
    try {
      version = JSON.parse(
        readFileSync(path.join(dir, "package.json"), "utf8"),
      ).version;
    } catch {
      /* no package.json — still list it */
    }
    out.push({ name, version: version ?? null });
  };
  for (const name of safeReaddir(nm)) {
    if (name.startsWith("@")) {
      for (const sub of safeReaddir(path.join(nm, name)))
        consider(`${name}/${sub}`, path.join(nm, name, sub));
    } else {
      consider(name, path.join(nm, name));
    }
  }
  return out;
}

/** MCP servers from mcp.json (name + description; command redacted to bin). */
function mcpServers() {
  let cfg = null;
  try {
    cfg = JSON.parse(readFileSync(path.join(AGENT, "mcp.json"), "utf8"));
  } catch {
    return [];
  }
  const servers = cfg?.mcpServers;
  if (!servers || typeof servers !== "object") return [];
  return Object.entries(servers).map(([name, s]) => ({
    name,
    description: s?.description ?? null,
    command: typeof s?.command === "string" ? s.command : null,
  }));
}

/** Skills: dirs under skills/ (presence of SKILL.md noted). */
function skills() {
  return safeReaddir(path.join(AGENT, "skills")).map((name) => ({
    name,
    hasSkillMd: (() => {
      try {
        return (
          readFileSync(path.join(AGENT, "skills", name, "SKILL.md"), "utf8")
            .length > 0
        );
      } catch {
        return false;
      }
    })(),
  }));
}

/** Subagent definitions: agents/*.md */
function agents() {
  return safeReaddir(path.join(AGENT, "agents"))
    .filter((f) => f.endsWith(".md"))
    .map((name) => ({ name: name.replace(/\.md$/, "") }));
}

/** Policy files the harness ships (presence + mtime). */
function policies() {
  const names = [
    "guard-approve-policy.json",
    "trash-policy.json",
    "code-quality.json",
  ];
  return names
    .map((name) => ({
      name: name.replace(/\.json$/, ""),
      path: path.join(AGENT, name),
      present: (() => {
        try {
          statSync(path.join(AGENT, name));
          return true;
        } catch {
          return false;
        }
      })(),
    }))
    .map((p) => ({ ...p, mtime: p.present ? mtimeIso(p.path) : null }));
}

/**
 * Build the manifest.
 * @param {object} visibility — the live /api/visibility payload (see visibility.mjs)
 * @param {{ node?: string, pid?: number, cwd?: string }} [bridge] — bridge identity
 */
export function getCapabilities(visibility, bridge = {}) {
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    bridge: {
      node: bridge.node ?? process.version,
      pid: bridge.pid ?? process.pid,
      cwd: bridge.cwd ?? process.cwd(),
    },
    endpoints: API_ROUTES,
    panels: panels(visibility),
    tooling: {
      extensions: extensions(),
      npmPackages: npmPackages(),
      mcpServers: mcpServers(),
      skills: skills(),
      agents: agents(),
      policies: policies(),
    },
  };
}
