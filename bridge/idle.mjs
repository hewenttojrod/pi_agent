/**
 * ⚠️ DEPRECATED (2026-10-26) — part of the P5 bridge autopilot (see
 *    autopilot.mjs). Not active; kept for future research.
 *
 * idle.mjs — composite idle predicate for the P5 autopilot watcher.
 *
 * The system is "idle" when ALL of:
 *   1. The LM Studio run lock is free (no generation in flight).
 *   2. No recent pi activity (newest session file older than IDLE_SECS).
 *   3. A text model is loaded in LM Studio (the duty model = the loaded one).
 *   4. No active background tasks.
 *
 * `isIdle()` is pure (takes pre-gathered signals) for unit tests.
 * `gatherSignals()` collects them from real sources (I/O-injectable).
 */
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import os from "node:os";

export const DEFAULT_IDLE_SECS = 120;

/**
 * Pure idle predicate.
 * @param {{lockFree:boolean, sessionAgeSec:number, activeModel:string|null, activeBgTasks:number}} signals
 * @param {{idleSecs?:number}} [opts]
 * @returns {{idle:boolean, reasons:string[], signals:object}}
 */
export function isIdle(signals, opts = {}) {
  const idleSecs = opts.idleSecs ?? DEFAULT_IDLE_SECS;
  const reasons = [];

  if (!signals.lockFree) reasons.push("lm_lock_held");
  if (signals.sessionAgeSec <= idleSecs)
    reasons.push(`recent_activity(${signals.sessionAgeSec.toFixed(0)}s)`);
  if (!signals.activeModel) reasons.push("no_model_loaded");
  if (signals.activeBgTasks > 0)
    reasons.push(`active_bg_tasks(${signals.activeBgTasks})`);

  return {
    idle: reasons.length === 0,
    reasons,
    signals: {
      lockFree: !!signals.lockFree,
      sessionAgeSec: signals.sessionAgeSec,
      activeModel: signals.activeModel ?? null,
      activeBgTasks: signals.activeBgTasks ?? 0,
    },
  };
}

/**
 * Gather idle signals from real sources (I/O-injectable for tests).
 * @param {object} [deps]
 * @param {boolean} [deps.lockFree] — pre-fetched lock state (skips lmlock import).
 * @param {string} [deps.sessionsDir] — pi sessions root (default ~/.pi/agent/sessions).
 * @param {string} [deps.lmStudioUrl] — LM Studio base URL.
 * @param {number} [deps.activeBgTasks] — pre-counted active bg tasks.
 * @param {number} [deps.nowMs] — injectable clock.
 * @param {boolean} [deps.fetchModel] — whether to fetch LM Studio (default true; set false to skip).
 * @param {string} [deps.activeModel] — pre-fetched model ID (skips LM Studio fetch entirely).
 * @returns {Promise<{lockFree:boolean, sessionAgeSec:number, activeModel:string|null, activeBgTasks:number}>}
 */
export async function gatherSignals(deps = {}) {
  const nowMs = deps.nowMs ?? Date.now();

  // 1) Lock state
  let lockFree = false;
  if (deps.lockFree !== undefined) {
    lockFree = !!deps.lockFree;
  } else {
    try {
      const lmlock = await import("./lmlock.mjs");
      lockFree = !!lmlock.status().free;
    } catch {
      lockFree = false;
    }
  }

  // 2) Newest session activity (scan all .jsonl under sessions/)
  let newestMs = 0;
  const sessionsDir =
    deps.sessionsDir ?? path.join(os.homedir(), ".pi", "agent", "sessions");
  try {
    const walk = (dir) => {
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (e.name.endsWith(".jsonl")) {
          try {
            const st = statSync(full);
            if (st.mtimeMs > newestMs) newestMs = st.mtimeMs;
          } catch {
            /* file vanished */
          }
        }
      }
    };
    walk(sessionsDir);
  } catch {
    /* no sessions dir */
  }
  const sessionAgeSec = newestMs > 0 ? (nowMs - newestMs) / 1000 : Infinity;

  // 3) Active model (LM Studio /api/v0/models, or pre-injected)
  let activeModel = null;
  if (deps.activeModel !== undefined) {
    activeModel = deps.activeModel;
  } else if (deps.fetchModel !== false) {
    try {
      const base = (
        deps.lmStudioUrl ??
        process.env.LM_STUDIO_URL ??
        "http://localhost:1234"
      ).replace(/\/+$/, "");
      const res = await fetch(`${base}/api/v0/models`, {
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        const body = await res.json();
        const models = body?.data ?? [];
        const loaded = models.find((m) => m.state === "loaded");
        activeModel = loaded?.id ?? null;
      }
    } catch {
      /* unreachable → no model */
    }
  }

  // 4) Active bg tasks
  const activeBgTasks = deps.activeBgTasks ?? 0;

  return { lockFree, sessionAgeSec, activeModel, activeBgTasks };
}
