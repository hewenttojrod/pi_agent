/**
 * Pi Agent — Workflows (overview).
 *
 * 1. Worker status     — running/stopped, consecutive failures, Restart.
 * 2. Queue             — queued/running chat sessions for workflows (pending /
 *                        processing). Each row opens the idea page to review +
 *                        interact with its chat session in-frame.
 * 3. Active Workflows  — current workflow instances (any non-terminal status),
 *                        shown separately from the queue.
 *
 * Step/workflow editing lives on a dedicated screen ("Edit workflows →").
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { pi } from "./api";
import type { IdeaWorkflow, SchedulerStatus, WorkflowQueueItem } from "./types";
import {
  WORKFLOW_STATUS_LABEL,
  WORKFLOW_STATUS_TONE,
} from "./workflow-status.ts";

export function PiAgentWorkflows() {
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [items, setItems] = useState<WorkflowQueueItem[]>([]);
  const [workflows, setWorkflows] = useState<IdeaWorkflow[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [sched, itms, wfs] = await Promise.all([
        pi.schedulerStatus(),
        pi.listWorkflowItems(),
        pi.workflows(),
      ]);
      setScheduler(sched);
      setItems(itms);
      setWorkflows(wfs);
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const active =
    scheduler?.status === "running" ||
    items.some((i) => i.status === "queued" || i.status === "running");
  useEffect(() => {
    if (!active) return;
    const iv = setInterval(() => void load(), 4000);
    return () => clearInterval(iv);
  }, [active, load]);

  async function onRestartWorker() {
    setBusy(true);
    setActionError(null);
    try {
      await pi.schedulerStart();
      await load();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onDeleteWorkflow(wf: IdeaWorkflow) {
    if (!window.confirm(`Delete workflow "${wf.name}"?`)) return;
    setBusy(true);
    setActionError(null);
    try {
      await pi.deleteWorkflow(wf.workflow_id);
      await load();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onToggleLock(wf: IdeaWorkflow) {
    setBusy(true);
    setActionError(null);
    try {
      await pi.updateWorkflow(wf.workflow_id, { edit_lock: !wf.edit_lock });
      await load();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const workerRunning = scheduler?.status === "running";

  // Queue = queued/running chat sessions for workflows (#3).
  const queueItems = items.filter(
    (i) => i.status === "queued" || i.status === "running",
  );
  // Active Workflows = current workflow instances, separate list.
  const activeWorkflows = items.filter((i) =>
    ["waiting_input", "done", "failed"].includes(i.status),
  );

  return (
    <div className="space-y-4">
      {/* header */}
      <div>
        <h1 className="text-lg font-semibold">Workflows</h1>
        <p className="text-xs text-muted">
          One worker queues the next step per workflow-item when LM Studio is
          free. Review + chat with each idea's session on its page; edit
          workflows and steps in the editor.
        </p>
      </div>

      {loadError && <div className="error-banner">{loadError}</div>}
      {actionError && (
        <div className="error-banner">
          {actionError}{" "}
          <button
            className="ml-2 underline"
            onClick={() => setActionError(null)}
          >
            dismiss
          </button>
        </div>
      )}

      {/* worker status */}
      <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold">Worker</h2>
        {scheduler && (
          <>
            <div className="flex flex-wrap items-center gap-3">
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-medium ${
                  workerRunning
                    ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300"
                    : "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300"
                }`}
              >
                {workerRunning ? "running" : "stopped"}
              </span>
              <button
                className="btn-secondary text-xs"
                disabled={busy || workerRunning}
                onClick={() => void onRestartWorker()}
              >
                Restart worker
              </button>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              {[
                [
                  "Consecutive failures",
                  String(scheduler.consecutive_failures),
                ],
                [
                  "Last tick",
                  scheduler.last_tick_at
                    ? new Date(scheduler.last_tick_at).toLocaleTimeString()
                    : "—",
                ],
                ["Queued items", String(scheduler.queued_count)],
                ["Awaiting input", String(scheduler.waiting_input_count)],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3">
                  <span className="shrink-0 text-muted">{k}</span>
                  <span className="font-mono text-xs">{v}</span>
                </div>
              ))}
            </dl>
          </>
        )}
      </section>

      {/* queue (queued/running chat sessions) */}
      <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold">
          Queue <span className="text-muted">({queueItems.length})</span>
        </h2>
        {!queueItems.length && (
          <p className="text-xs text-muted">
            No queued or running sessions. Start one from any draft idea.
          </p>
        )}
        <ul className="space-y-2">
          {queueItems.map((item) => {
            const tone = WORKFLOW_STATUS_TONE[item.status] ?? "bg-slate-400";
            return (
              <li
                key={item.workflow_item_id}
                className="rounded border border-slate-100 p-3 dark:border-slate-700"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    #{item.idea_id} — {item.idea_title || "untitled"}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] ${tone} bg-opacity-20 text-slate-700 dark:text-slate-200`}
                  >
                    {WORKFLOW_STATUS_LABEL[item.status]}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                  <span>workflow: {item.workflow_name || "default"}</span>
                  <span>
                    step{" "}
                    {Math.min(
                      item.current_step_order + 1,
                      (() => {
                        const wf = workflows.find(
                          (w) => w.workflow_id === item.workflow_id,
                        );
                        return wf ? wf.steps.length : Infinity;
                      })(),
                    )}{" "}
                    {item.last_completed_step &&
                      `(after: ${item.last_completed_step})`}
                  </span>
                  <span>turns: {item.turns_run}</span>
                </div>
                <Link
                  to={`/pi-agent/ideas/${item.idea_id}`}
                  className="hyperlink mt-2 inline-block text-xs"
                >
                  Open idea →
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      {/* active workflows (separate list) */}
      <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-semibold">
          Active Workflows{" "}
          <span className="text-muted">({activeWorkflows.length})</span>
        </h2>
        {!activeWorkflows.length && (
          <p className="text-xs text-muted">
            No ideas currently going through a workflow.
          </p>
        )}
        <ul className="space-y-2">
          {activeWorkflows.map((item) => {
            const tone = WORKFLOW_STATUS_TONE[item.status] ?? "bg-slate-400";
            return (
              <li
                key={item.workflow_item_id}
                className="rounded border border-slate-100 p-3 dark:border-slate-700"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">
                    #{item.idea_id} — {item.idea_title || "untitled"}
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] ${tone} bg-opacity-20 text-slate-700 dark:text-slate-200`}
                  >
                    {WORKFLOW_STATUS_LABEL[item.status]}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                  <span>workflow: {item.workflow_name || "default"}</span>
                  <span>
                    step{" "}
                    {Math.min(
                      item.current_step_order + 1,
                      (() => {
                        const wf = workflows.find(
                          (w) => w.workflow_id === item.workflow_id,
                        );
                        return wf ? wf.steps.length : Infinity;
                      })(),
                    )}{" "}
                  </span>
                  <span>turns: {item.turns_run}</span>
                  <span>
                    plan {item.progress.done}/{item.progress.total} done
                  </span>
                </div>
                {item.status === "waiting_input" && (
                  <p className="mt-1 text-xs">
                    Needs input — answer on the idea page.
                  </p>
                )}
                <Link
                  to={`/pi-agent/ideas/${item.idea_id}`}
                  className="hyperlink mt-2 inline-block text-xs"
                >
                  Open idea →
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Manage: the workflow templates themselves (#28). Each row links to a
          single-workflow editor screen; lock is per-template (#25). */}
      <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold">Manage</h2>
          <Link
            to="/pi-agent/workflow-editor/new"
            className="btn-secondary text-xs"
          >
            + Add workflow
          </Link>
        </div>
        {!workflows.length && (
          <p className="text-xs text-muted">No workflows defined yet.</p>
        )}
        <ul className="space-y-2">
          {workflows.map((wf) => (
            <li
              key={wf.workflow_id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-100 p-3 dark:border-slate-700"
            >
              <div>
                <span className="text-sm font-medium">
                  {wf.name}{" "}
                  {wf.is_default && (
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300">
                      default
                    </span>
                  )}
                </span>
                {wf.lm_model && (
                  <span className="ml-2 font-mono text-[11px] text-muted">
                    model: {wf.lm_model}
                  </span>
                )}
                {wf.description && (
                  <p className="mt-0.5 text-xs text-muted">{wf.description}</p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  className={`text-[11px] underline ${
                    wf.edit_lock ? "text-red-600 dark:text-red-400" : ""
                  }`}
                  disabled={busy}
                  onClick={() => void onToggleLock(wf)}
                >
                  {wf.edit_lock
                    ? "🔒 read-only (running model can't edit files)"
                    : "unlocked"}
                </button>
                <Link
                  to={`/pi-agent/workflow-editor/${wf.workflow_id}`}
                  className="text-[11px] underline"
                >
                  Edit →
                </Link>
                <button
                  className="text-[11px] underline text-red-600 dark:text-red-400"
                  disabled={busy}
                  onClick={() => void onDeleteWorkflow(wf)}
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
