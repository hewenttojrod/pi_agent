/**
 * autopilot-time.ts — pure time helpers for the autopilot "stop at" deadline.
 * No React, no I/O — unit-testable with plain Node (see test/autopilot-time.test.mjs).
 */

/**
 * Convert a `<input type="datetime-local">` value (e.g. "2026-10-23T21:45")
 * — interpreted as LOCAL time — into an ISO-8601 UTC string (the wire format
 * the server expects). Returns null for empty/invalid input.
 */
export function localInputToUtcIso(value: string): string | null {
  if (!value) return null;
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return null;
  return dt.toISOString();
}

/** Format an ISO timestamp as a short local wall-clock label ("7:45:12 PM"). */
export function stopAtLabel(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Human "time left" for a deadline ISO string.
 *   > 1h  → "2h 14m"
 *   > 1m  → "23m 12s"
 *   > 0s  → "45s"
 *   else  → "now" (already at/past the deadline)
 */
export function timeLeftLabel(iso: string, nowMs: number = Date.now()): string {
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return "";
  let ms = target - nowMs;
  if (ms <= 0) return "now";
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}
