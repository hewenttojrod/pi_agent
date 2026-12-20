/**
 * Workflow-item display status — SINGLE source of truth.
 *
 * The same derivation is used by EVERY screen (Workflows overview, idea-page
 * Workflow tab) so the state never differs between them (#16). "running" means
 * exactly one thing: there IS an active queued item for that workflow —
 * i.e. its DB status is `queued` or `running`. A parked (`waiting_input`)
 * item is awaiting input; done/failed/cancelled are terminal.
 *
 * No screen may override this (e.g. from session liveness) — the queue-item
 * DB state IS authoritative, and every surface must agree on it.
 */

export type WorkflowItemStatus =
  "queued" | "running" | "waiting_input" | "done" | "failed" | "cancelled";

export const WORKFLOW_STATUS_TONE: Record<string, string> = {
  queued: "bg-amber-400",
  running: "bg-sky-500 animate-pulse",
  waiting_input: "bg-violet-500",
  done: "bg-emerald-500",
  failed: "bg-red-500",
  cancelled: "bg-slate-400",
};

export const WORKFLOW_STATUS_LABEL: Record<string, string> = {
  queued: "queued",
  running: "running…",
  waiting_input: "awaiting input",
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
};

/** True iff the item is actively in the queue (being processed / waiting to be). */
export function isActiveQueued(status?: string): boolean {
  return status === "queued" || status === "running";
}

/** Display key for a DB status — running ONLY when there's an active queued item. */
export function displayStatus(status: string | undefined): WorkflowItemStatus {
  if (status === "queued" || status === "running")
    return status as WorkflowItemStatus;
  const s = status ?? "";
  if (
    s === "waiting_input" ||
    s === "done" ||
    s === "failed" ||
    s === "cancelled"
  ) {
    return s as WorkflowItemStatus;
  }
  return "queued";
}
