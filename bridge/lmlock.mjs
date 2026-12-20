/**
 * lmlock.mjs — Node port of the LM Studio run lock protocol (bit-compatible).
 *
 * The canonical implementation is ~/.pi/agent/bin/lm-lock (Python). Both
 * implementations speak the same on-disk protocol so the pi_agent bridge,
 * /multi-model-run batch runs, and ad-hoc `lm-lock wait` callers all coordinate
 * on one lock:
 *
 *   Lock file : ~/.pi/agent/locks/lmstudio-run.lock (or $LM_LOCK_PATH)
 *   Payload   : { runId, source, pid, startedAt, heartbeat }  (heartbeat = epoch s)
 *   Stale     : holder DEAD (pid gone / pid reused) OR heartbeat older than
 *               STALE_SECS (default 1800) => treated as free. Liveness takes
 *               priority over heartbeat so a crashed holder with a still-fresh
 *               heartbeat does not block everyone for up to STALE_SECS.
 *   Acquire   : O_CREAT|O_EXCL write; on EEXIST, active -> refused, stale -> take over
 *
 * Rule this enforces (AGENTS.md "Batch LM Studio jobs"): never overlap an
 * assistant/agent generation with a model switch. Exactly one generation owner
 * at a time; everything else waits or is refused.
 */
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const LOCK =
  process.env.LM_LOCK_PATH ||
  path.join(homedir(), ".pi", "agent", "locks", "lmstudio-run.lock");
const STALE_SECS = Number(process.env.LM_LOCK_STALE_SECS || 1800);

function read() {
  try {
    return JSON.parse(readFileSync(LOCK, "utf8"));
  } catch {
    return null;
  }
}
function fresh(d) {
  if (!d) return false;
  try {
    return Date.now() / 1000 - Number(d.heartbeat) < STALE_SECS;
  } catch {
    return false;
  }
}

// Is the process with this pid currently alive? true=alive, false=dead,
// null=unknown (e.g. non-POSIX). EPERM means alive-but-not-ours.
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === "ESRCH") return false;
    if (e.code === "EPERM") return true;
    return null;
  }
}

// Process start time in epoch seconds (Linux /proc), or null if unavailable.
function procStartTimeSec(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const paren = stat.lastIndexOf(")");
    const fields = stat.slice(paren + 2).split(" ");
    // Field 22 (starttime, clock ticks since boot) is index 19 after ")".
    const starttimeTicks = Number(fields[19]);
    const clkTck = Number(process.config?.variables?.clk_tck) || 100;
    const btimeLine = readFileSync("/proc/stat", "utf8")
      .split("\n")
      .find((l) => l.startsWith("btime"));
    const btime = Number(btimeLine ? btimeLine.split(/\s+/)[1] : 0) || 0;
    return btime + Math.floor(starttimeTicks / clkTck);
  } catch {
    return null;
  }
}

// Is this lock considered ACTIVE (must be respected)? Liveness of the holder
// pid takes priority; heartbeat freshness is the fallback for legacy locks
// (no pid) or when liveness is indeterminate.
function active(d) {
  if (!d) return false;
  if (Number.isInteger(d.pid) && d.pid > 0) {
    const alive = pidAlive(d.pid);
    if (alive === false) return false; // holder process is gone -> free
    if (alive === true) {
      // pid-reuse guard: if the live pid started well after the lock was
      // created, it is a different process that reused the number -> holder gone.
      const start = procStartTimeSec(d.pid);
      if (
        start !== null &&
        typeof d.startedAt === "number" &&
        start > d.startedAt + 5
      ) {
        return false;
      }
      return true; // holder alive -> active
    }
    // alive === null (indeterminate) -> fall back to heartbeat freshness.
    return fresh(d);
  }
  return fresh(d); // legacy lock without pid
}
function writeExcl(payload) {
  mkdirSync(path.dirname(LOCK), { recursive: true });
  const fd = openSync(LOCK, "wx", 0o644);
  try {
    writeFileSync(fd, JSON.stringify(payload));
  } finally {
    closeSync(fd);
  }
}

export const status = () => {
  const d = read();
  if (!d) return { free: true, holder: null };
  const age = Math.floor(Date.now() / 1000 - Number(d.heartbeat));
  const act = active(d);
  return {
    free: false,
    fresh: act,
    active: act,
    holder: { ...d, heartbeatAgeSec: age },
  };
};

export const acquire = (source) => {
  if (active(read()))
    return {
      ok: false,
      error: "REFUSED: active multi-model run — hold until it ends",
    };
  const payload = {
    runId: `${Math.floor(Date.now() / 1000)}-${process.pid}-${source}`,
    source,
    pid: process.pid,
    startedAt: Math.floor(Date.now() / 1000),
    heartbeat: Math.floor(Date.now() / 1000),
  };
  try {
    writeExcl(payload);
    return { ok: true, runId: payload.runId };
  } catch (e) {
    if (e.code === "EEXIST") {
      if (active(read()))
        return { ok: false, error: "REFUSED: lock taken concurrently" };
      unlinkSync(LOCK);
      writeExcl(payload);
      return { ok: true, runId: payload.runId };
    }
    throw e;
  }
};

export const touch = (runId) => {
  const d = read();
  if (!d) return { ok: false, error: "no lock to touch" };
  if (runId && d.runId !== runId)
    return { ok: false, error: "not the lock owner" };
  d.heartbeat = Math.floor(Date.now() / 1000);
  writeFileSync(LOCK, JSON.stringify(d));
  return { ok: true };
};

export const release = (runId) => {
  const d = read();
  if (!d) return { ok: true, alreadyFree: true };
  if (runId && d.runId !== runId)
    return { ok: false, error: "not the lock owner — left in place" };
  unlinkSync(LOCK);
  return { ok: true };
};

export const waitForFree = (pollMs = 15_000, timeoutMs = 7_200_000) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  return (async () => {
    const start = Date.now();
    for (;;) {
      const d = read();
      if (!d) return { free: true, reason: "absent" };
      if (!active(d)) return { free: true, reason: "stale" };
      if (Date.now() - start > timeoutMs)
        return { free: false, reason: "timeout", holder: d };
      await sleep(pollMs);
    }
  })();
};

export { LOCK as LOCK_PATH };
