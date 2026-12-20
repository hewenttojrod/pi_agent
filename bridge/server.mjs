/**
 * server.mjs — pi_agent bridge HTTP+SSE server (zero dependencies, Node >= 22).
 *
 * Translates a plain HTTP/SSE surface into the pi RPC protocol (docs/rpc.md)
 * and owns the pi child processes. The pvrd module (P2) talks to this API
 * through the Django proxy; the browser never sees stdio.
 *
 *   GET    /health
 *   GET    /api/sessions
 *   POST   /api/sessions                    {name?, cwd?, model?, provider?}
 *   GET    /api/sessions/:id
 *   DELETE /api/sessions/:id
 *   POST   /api/sessions/:id/command        {command, fields?, timeoutMs?}
 *   POST   /api/sessions/:id/prompt         {message, systemPrompt?}  (generation-gated)
 *   GET    /api/sessions/:id/events?since=N (SSE)
 *   POST   /api/sessions/:id/ui             {id, confirmed?/value?/cancelled?}
 *   GET    /api/sessions/:id/history        render-ready history from the persisted JSONL
 *   GET    /api/sessions/:id/export         export_html → the session as a downloadable .html
 *   GET    /api/lock                        LM Studio run lock status
 *   GET    /api/models                      via any ready session
 *   GET    /api/capabilities                manifest: endpoints + panels + tooling inventory (Idea #14)
 *   GET    /api/panels/:id                  one panel's data { panel, data } (id = a /api/visibility key)
 *
 * Env: PI_BRIDGE_HOST (127.0.0.1), PI_BRIDGE_PORT (8080), PI_BIN,
 *      PI_BRIDGE_SETTLED_MS, LM_LOCK_PATH, LM_LOCK_STALE_SECS
 *
 * Security: local-first by default (binds 127.0.0.1). In compose it runs with
 * network_mode: host + PI_BRIDGE_HOST=0.0.0.0 (required so other compose services
 * can reach it via host.docker.internal) — i.e. reachable on all host interfaces.
 * The browser path is auth-gated: production traffic goes 5173→8000 (Django, pvrd
 * auth) → this bridge via the proxy. The bridge itself has no auth (trusted
 * internal service) — never expose it publicly.
 */
import { createServer } from "node:http";
import { readFile, unlink } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SessionManager } from "./session.mjs";
import * as lmlock from "./lmlock.mjs";
import { getVisibility } from "./visibility.mjs";
import { getCapabilities } from "./capabilities.mjs";

const HOST = process.env.PI_BRIDGE_HOST || "127.0.0.1";
const PORT = Number(process.env.PI_BRIDGE_PORT || 8080);
const BODY_LIMIT = 256 * 1024;

const manager = new SessionManager();

/** P5.5 (24h fix): on bridge start, kill orphaned `pi --mode rpc` processes left
 * behind by a prior crashed instance (they'd otherwise accumulate for days,
 * holding open LM Studio sockets). We're in the container's own PID namespace and
 * this bridge just started (no sessions yet), so ANY such process is an orphan. */
function cleanupOrphans() {
  let killed = 0;
  let dirs;
  try {
    dirs = readdirSync("/proc");
  } catch {
    return 0; // /proc unavailable (non-Linux) — skip
  }
  for (const d of dirs) {
    if (!/^\d+$/.test(d)) continue;
    const pid = Number(d);
    if (pid === process.pid) continue;
    let cmdline;
    try {
      cmdline = readFileSync(`/proc/${d}/cmdline`, "utf8");
    } catch {
      continue; // process vanished or unreadable
    }
    const args = cmdline.split("\0").filter(Boolean);
    const isPiRpc =
      args.some((a) => a === "pi" || a.endsWith("/pi")) &&
      args.includes("--mode") &&
      args.includes("rpc");
    if (isPiRpc) {
      try {
        // kill the whole group (pi + its children) — same as P5.2
        process.kill(-pid, "SIGKILL");
        killed += 1;
      } catch {
        try {
          process.kill(pid, "SIGKILL");
          killed += 1;
        } catch {
          /* already gone */
        }
      }
    }
  }
  return killed;
}
const log = (msg) => console.log(`[pi-bridge] ${msg}`);

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(new Error(`invalid JSON body: ${e.message}`));
      }
    });
    req.on("error", reject);
  });
}

function sse(res, session, since) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
    "Access-Control-Allow-Origin": "*",
  });
  res.write(": pi-bridge event stream\n\n");
  const send = (entry) => {
    res.write(`id: ${entry.seq}\n`);
    res.write(`data: ${JSON.stringify(entry.rec)}\n\n`);
  };
  const unsub = session.subscribe(send, since);
  const hb = setInterval(() => {
    res.write(": hb\n\n");
  }, 15_000);
  res.on("close", () => {
    unsub();
    clearInterval(hb);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  let p = url.pathname;
  // Layout aliases: the client uses ONE path structure (/health, /lock,
  // /sessions, /models) served identically by the Django proxy (prod) and, via
  // these aliases, by this bridge directly (dev, when the browser talks to the
  // host loopback). /health is already at the root.
  if (p === "/lock") p = "/api/lock";
  else if (p === "/models") p = "/api/models";
  else if (p === "/visibility") p = "/api/visibility";
  else if (p === "/capabilities") p = "/api/capabilities";
  else if (p === "/panels" || p.startsWith("/panels/")) p = "/api" + p;
  else if (p === "/sessions" || p.startsWith("/sessions/")) p = "/api" + p;
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, cors);
    return res.end();
  }

  // ---- static / meta ----
  if (req.method === "GET" && p === "/health")
    return json(res, 200, {
      ok: true,
      sessions: manager.list().length,
      // P5.4 (24h fix): per-session liveness — "up" is not the same as "sessions
      // are healthy"; surface whether each session's pi process is actually alive.
      sessions_detail: manager.summary(),
      lock: lmlock.status(),
    });
  if (req.method === "GET" && p === "/api/lock") {
    const st = lmlock.status();
    // Arbitration signal: is the whole stack idle enough to allow a run that
    // SWITCHES LM Studio's loaded model? Lock-free alone is NOT sufficient — a
    // host/TUI or other-endpoint session may be mid-generation without holding
    // the lock. Synthesize busy from recent pi-session JSONL activity.
    let idle = null;
    try {
      const { gatherSignals } = await import("./idle.mjs");
      const sig = await gatherSignals({
        lockFree: !!st.free,
        fetchModel: true,
      });
      idle = {
        busy:
          !sig.lockFree ||
          (Number.isFinite(sig.sessionAgeSec) && sig.sessionAgeSec < 120),
        recentActivitySecs: Number.isFinite(sig.sessionAgeSec)
          ? Math.round(sig.sessionAgeSec)
          : null,
        activeModel: sig.activeModel ?? null,
      };
    } catch {
      idle = { busy: false, recentActivitySecs: null, activeModel: null };
    }
    return json(res, 200, { ...st, arbitration: idle });
  }

  // ---- visibility dashboard (P3): aggregate harness state ----
  if (req.method === "GET" && p === "/api/visibility") {
    try {
      const data = await getVisibility(manager, lmlock);
      return json(res, 200, data);
    } catch (e) {
      return json(res, 500, { error: String(e?.message || e) });
    }
  }

  // ---- capabilities manifest (Idea #14): the self-describing surface ----
  // The client discovers endpoints + panels + installed tooling from here
  // instead of hard-coding each new system (see capabilities.mjs).
  if (req.method === "GET" && p === "/api/capabilities") {
    try {
      const visibility = await getVisibility(manager, lmlock);
      return json(res, 200, getCapabilities(visibility, manager));
    } catch (e) {
      return json(res, 500, { error: String(e?.message || e) });
    }
  }

  // ---- one panel's data (Idea #14): id = a /api/visibility key ----
  const pm = p.match(/^\/api\/panels\/([^/]+)$/);
  if (pm && req.method === "GET") {
    try {
      const visibility = await getVisibility(manager, lmlock);
      const id = decodeURIComponent(pm[1]);
      if (!(id in visibility)) {
        return json(res, 404, {
          error: `unknown panel: ${id}`,
          validPanels: Object.keys(visibility).sort(),
        });
      }
      return json(res, 200, { panel: id, data: visibility[id] });
    } catch (e) {
      return json(res, 500, { error: String(e?.message || e) });
    }
  }

  // ---- sessions collection ----
  if (p === "/api/sessions" && req.method === "GET")
    return json(res, 200, { sessions: manager.list() });

  if (p === "/api/sessions" && req.method === "POST") {
    const body = await readBody(req);
    if (!body.cwd) {
      // default session cwd: repo root (bridge runs with cwd = repo root)
      body.cwd = process.cwd();
    }
    const s = await manager.create(body);
    return json(res, 200, {
      session: s.info(),
      initialState: s.initialState ?? null,
    });
  }

  // ---- models (convenience): prefer a ready session's listing; fall back to
  // querying LM Studio directly (/v1/models) so the workflow-editor model
  // dropdown works even when no pi session is ready. Read-only GET — never
  // switches the loaded model, safe under the batch rule.
  if (p === "/api/models" && req.method === "GET") {
    const ready = [...manager.sessions.values()].find(
      (s) => s.status === "ready" || s.status === "idle",
    );
    if (!ready) {
      try {
        const base = process.env.LM_STUDIO_URL || "http://localhost:1234";
        const r = await fetch(`${base}/v1/models`);
        if (r.ok) {
          const j = await r.json();
          return json(res, 200, {
            success: true,
            models: (j.data ?? []).map((m) => m.id),
          });
        }
      } catch {
        /* fall through to the session-based path below */
      }
    }
    const ready2 = [...manager.sessions.values()].find(
      (s) => s.status === "ready" || s.status === "idle",
    );
    if (!ready2)
      return json(res, 409, { error: "no ready session — create one first" });
    const r = await ready2.sendCommand("get_available_models", {}, 30_000);
    return json(res, r.success ? 200 : 502, r);
  }

  // ---- session item ----
  const m = p.match(
    /^\/api\/sessions\/([^/]+)(\/(command|prompt|events|ui|history|export|resume))?$/,
  );
  if (m) {
    const id = decodeURIComponent(m[1]);
    const s = manager.get(id);
    if (!s) return json(res, 404, { error: "no such session" });
    const sub = m[3];

    if (sub === undefined && req.method === "GET")
      return json(res, 200, s.info());
    if (sub === undefined && req.method === "DELETE") {
      await manager.remove(id);
      return json(res, 200, { removed: true });
    }
    if (sub === "resume" && req.method === "POST") {
      // P4.7: resume a stopped session (re-spawn pi with `--session`). If the
      // session is already alive, resume() is a no-op ({already:true}).
      try {
        return json(res, 200, await s.resume());
      } catch (e) {
        return json(res, 500, { error: String(e) });
      }
    }
    if (sub === "command" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.command) return json(res, 400, { error: "command required" });
      const r = await s.sendCommand(
        body.command,
        body.fields || {},
        body.timeoutMs || 60_000,
      );
      // Keep the bridge's display name in sync with pi's session name
      // (set_session_name updates pi's internal name; the spawn-time --name is
      // already fixed, so post-spawn we only refresh the info() value).
      if (
        r?.success &&
        body.command === "set_session_name" &&
        body.fields?.name
      ) {
        s.name = String(body.fields.name);
      }
      return json(res, 200, r);
    }
    if (sub === "prompt" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.message) return json(res, 400, { error: "message required" });
      const r = await s.promptGated(body.message, body.systemPrompt);
      return json(res, r.ok ? 200 : 423, r);
    }
    if (sub === "events" && req.method === "GET") {
      const since = Number(url.searchParams.get("since") || 0);
      sse(res, s, Number.isFinite(since) ? since : 0);
      return;
    }
    if (sub === "history" && req.method === "GET")
      return json(res, 200, s.history());
    if (sub === "ui" && req.method === "POST") {
      const body = await readBody(req);
      if (!body.id)
        return json(res, 400, {
          error: "id (of the extension_ui_request) required",
        });
      const answer = {};
      if (body.confirmed !== undefined) answer.confirmed = !!body.confirmed;
      if (body.value !== undefined) answer.value = body.value;
      if (body.cancelled !== undefined) answer.cancelled = !!body.cancelled;
      const r = s.answerUI(body.id, answer);
      return json(res, r.ok ? 200 : 409, r);
    }
    if (sub === "export" && req.method === "GET") {
      // export_html writes the rendered session to outputPath in the bridge's
      // filesystem and returns that path (P0 spike). We can't hand the browser
      // a container path, so read the file back and stream it as a download.
      const outPath = path.join(tmpdir(), `pi-export-${id}-${Date.now()}.html`);
      let r;
      try {
        r = await s.sendCommand("export_html", { outputPath: outPath }, 60_000);
      } catch (e) {
        return json(res, 502, { error: `export failed: ${e.message}` });
      }
      if (!r?.success) {
        return json(res, 400, {
          error: r?.error ?? "nothing to export yet — send a message first",
          detail: r?.data ?? null,
        });
      }
      const file = r?.data?.path || outPath;
      let html;
      try {
        html = await readFile(file, "utf8");
      } catch (e) {
        return json(res, 500, {
          error: `could not read exported file: ${e.message}`,
          detail: r?.error ?? r?.data ?? null,
        });
      }
      const safeName = (s.name || "session")
        .replace(/[^\w.-]+/g, "-")
        .slice(0, 60);
      const filename = `pi-session-${safeName}.html`;
      unlink(outPath).catch(() => {});
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Access-Control-Allow-Origin": "*",
      });
      res.end(html);
      return;
    }
  }

  return json(res, 404, { error: "not found", path: p });
}

const server = createServer((req, res) => {
  handle(req, res).catch((e) => {
    log(`error: ${e.message}`);
    if (!res.headersSent) json(res, 500, { error: e.message });
    else res.end();
  });
});

const shutdown = async (sig) => {
  log(`${sig} — shutting down, stopping sessions`);
  server.close();
  await manager.stopAll();
  process.exit(0);
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.listen(PORT, HOST, () => {
  log(
    `listening on http://${HOST}:${PORT} (pi: ${process.env.PI_BIN || "default"} )`,
  );
  log(`lock path: ${lmlock.LOCK_PATH}`);
  // P5.5 (24h fix): kill orphans from a prior crashed instance + start the P5.4
  // dead-session reaper so a long-lived bridge never accumulates dead state.
  const orphans = cleanupOrphans();
  if (orphans)
    log(`startup orphan-scan killed ${orphans} stale pi process(es)`);
  manager.startReaper();
});
