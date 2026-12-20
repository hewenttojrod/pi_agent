/**
 * Pi Agent — idea detail (P4.8c+ workspace).
 *
 * One idea, with its three SEPARATE entities:
 *   - the Idea itself (body, status, work item) — always visible in the header,
 *   - the Clarification chat (saved long-lived back-and-forth), and
 *   - the granular Plan (steps with per-step status + derived progress).
 *
 * Progress is derived from plan steps (done / total) and shown as a bar so the
 * state of an idea is visible at a glance. Styling follows ideas.tsx.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { ChatMarkdown } from "./markdown.tsx";
import {
  displayStatus,
  WORKFLOW_STATUS_LABEL,
  WORKFLOW_STATUS_TONE,
} from "./workflow-status.ts";
import { pi } from "./api";
import type {
  HistoryEntry,
  IdeaDetail,
  IdeaMessage,
  IdeaStepStatus,
  IdeaWorkflow,
  WorkflowQueueItem,
} from "./types";

const IDEA_STATUSES = [
  "draft",
  "clarifying",
  "ready",
  "converted",
  "dismissed",
] as const;

const STEP_STATUSES: IdeaStepStatus[] = [
  "pending",
  "in_progress",
  "done",
  "blocked",
];

const STEP_STATUS_LABEL: Record<IdeaStepStatus, string> = {
  pending: "pending",
  in_progress: "in progress",
  done: "done",
  blocked: "blocked",
};

const STEP_STATUS_STYLE: Record<IdeaStepStatus, string> = {
  pending: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  in_progress:
    "bg-amber-100 text-amber-700 dark:bg-amber-900 dark:text-amber-300",
  done: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900 dark:text-emerald-300",
  blocked: "bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300",
};

function fmtWhen(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

export function PiAgentIdeaDetail() {
  const { ideaId = "" } = useParams();
  const id = Number(ideaId);
  const [detail, setDetail] = useState<IdeaDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // Idea-level editing is NOT lock-gated: edit-lock is per workflow template
  // (#25), so idea mutation stays unlocked here. Controls are always enabled.
  const readOnly = false;
  const [tab, setTab] = useState<"chat" | "clarify" | "plan" | "workflow">(
    "chat",
  );
  const [actionError, setActionError] = useState<string | null>(null);

  // clarification input
  const [msg, setMsg] = useState("");
  const [sending, setSending] = useState(false);

  // plan step input
  const [stepTitle, setStepTitle] = useState("");
  const [stepDesc, setStepDesc] = useState("");
  const [addingStep, setAddingStep] = useState(false);

  const refresh = useCallback(async () => {
    if (!id || Number.isNaN(id)) {
      setLoadError("invalid idea id");
      return;
    }
    try {
      setDetail(await pi.getIdeaDetail(id));
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [id]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function onIdeaStatus(status: string) {
    setActionError(null);
    try {
      await pi.updateIdea(id, { status });
      await refresh();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  async function onSend() {
    if (!msg.trim() || sending) return;
    setSending(true);
    setActionError(null);
    try {
      await pi.addMessage(id, msg.trim(), "user");
      setMsg("");
      await refresh();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function onAppendStep() {
    if (!stepTitle.trim() || addingStep) return;
    setAddingStep(true);
    setActionError(null);
    try {
      await pi.appendStep(id, {
        title: stepTitle.trim(),
        ...(stepDesc.trim() ? { description: stepDesc.trim() } : {}),
      });
      setStepTitle("");
      setStepDesc("");
      await refresh();
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setAddingStep(false);
    }
  }

  async function onStepStatus(stepId: number, status: IdeaStepStatus) {
    setActionError(null);
    try {
      await pi.patchStep(id, stepId, { status });
      await refresh();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  async function onDeleteStep(stepId: number) {
    if (!window.confirm("Delete this plan step?")) return;
    setActionError(null);
    try {
      await pi.deleteStep(id, stepId);
      await refresh();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  if (loadError) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <Link to="/pi-agent/ideas" className="hyperlink text-sm">
          ← Back to ideas
        </Link>
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
          {loadError}
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <Link to="/pi-agent/ideas" className="hyperlink text-sm">
          ← Back to ideas
        </Link>
        <p className="text-sm text-muted">Loading idea…</p>
      </div>
    );
  }

  const { idea, messages, plan, progress } = detail;
  const tabBtn = (active: boolean) =>
    `rounded-md px-3 py-1.5 text-sm ${
      active
        ? "bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900"
        : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
    }`;

  return (
    <div className="mx-auto max-w-4xl space-y-5 p-6">
      <header className="space-y-1">
        <Link to="/pi-agent/ideas" className="hyperlink text-sm">
          ← Back to ideas
        </Link>
      </header>

      {/* Idea header: identity + status + progress */}
      <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold">
              {idea.title || "(untitled idea)"}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
              <span>{idea.source}</span>
              <span>created {fmtWhen(idea.created_at)}</span>
              {idea.work_item && (
                <span className="rounded bg-sky-100 px-1.5 py-0.5 text-sky-700 dark:bg-sky-900 dark:text-sky-300">
                  work item: {idea.work_item}
                </span>
              )}
            </div>
          </div>
          <select
            className="form text-xs"
            value={idea.status}
            disabled={readOnly}
            title="Idea status"
            onChange={(e) => onIdeaStatus(e.target.value)}
          >
            {IDEA_STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed">
          {idea.body}
        </p>

        {/* derived progress */}
        <div className="mt-4">
          <div className="mb-1 flex items-center justify-between text-xs text-muted">
            <span>
              Progress · {progress.done}/{progress.total} steps done
              {progress.in_progress > 0
                ? ` · ${progress.in_progress} in progress`
                : ""}
              {progress.blocked > 0 ? ` · ${progress.blocked} blocked` : ""}
            </span>
            <span className="font-medium">{progress.pct}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all"
              style={{ width: `${progress.pct}%` }}
            />
          </div>
        </div>
      </section>

      {actionError && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
          {actionError}
        </div>
      )}

      {/* tabs — chat session first (#17) */}
      <div className="flex gap-2">
        <button
          className={tabBtn(tab === "chat")}
          onClick={() => setTab("chat")}
        >
          Chat session
        </button>
        <button
          className={tabBtn(tab === "clarify")}
          onClick={() => setTab("clarify")}
        >
          Clarification ({messages.length})
        </button>
        <button
          className={tabBtn(tab === "plan")}
          onClick={() => setTab("plan")}
        >
          Plan ({plan.length})
        </button>
        <button
          className={tabBtn(tab === "workflow")}
          onClick={() => setTab("workflow")}
        >
          Workflow
        </button>
      </div>

      {tab === "clarify" ? (
        <ClarificationTab
          ideaId={id}
          readOnly={readOnly}
          messages={messages}
          onSend={() => void onSend()}
          value={msg}
          onChange={setMsg}
          sending={sending}
        />
      ) : tab === "plan" ? (
        <PlanTab
          readOnly={readOnly}
          plan={plan}
          onStepStatus={(stepId, status) => onStepStatus(stepId, status)}
          onDeleteStep={(stepId) => void onDeleteStep(stepId)}
          onAppend={() => void onAppendStep()}
          stepTitle={stepTitle}
          onStepTitle={setStepTitle}
          stepDesc={stepDesc}
          onStepDesc={setStepDesc}
          adding={addingStep}
        />
      ) : tab === "workflow" ? (
        <WorkflowTab
          readOnly={readOnly}
          ideaId={id}
          ideaStatus={idea.status}
          onMutated={() => void refresh()}
        />
      ) : (
        <ChatSessionTab readOnly={readOnly} ideaId={id} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Clarification chat (#26): per-question mini-chat threads.
// ---------------------------------------------------------------------------

function isQuestionLike(m: IdeaDetail["messages"][number]): boolean {
  return m.content.includes("?");
}

/** One answerable question thread — the root + its nested answers/follow-ups. */
function QuestionThread({
  ideaId,
  readOnly,
  root,
  replies,
}: {
  ideaId: number;
  readOnly: boolean;
  root: IdeaDetail["messages"][number];
  replies: IdeaMessage[];
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  async function send() {
    if (!draft.trim()) return;
    setSending(true);
    try {
      await pi.answerQuestion(ideaId, root.idea_message_id, draft.trim());
      setDraft("");
    } finally {
      setSending(false);
    }
  }
  return (
    <li className="rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/60">
      {/* the question root */}
      <div className="mb-1 flex items-center justify-between text-xs text-muted">
        <span className="font-medium uppercase tracking-wide">pi asked</span>
        <span>{fmtWhen(root.created_at)}</span>
      </div>
      <div className="text-sm leading-relaxed">
        <ChatMarkdown text={root.content} />
      </div>

      {/* nested answers / follow-ups under the SAME question */}
      {replies.length > 0 && (
        <ul className="mt-2 space-y-2 border-l pl-3 dark:border-slate-700">
          {replies.map((r) => (
            <li key={r.idea_message_id}>
              <div className="mb-1 flex items-center justify-between text-[11px] text-muted">
                <span className="font-medium uppercase tracking-wide">
                  {r.role}
                </span>
                <span>{fmtWhen(r.created_at)}</span>
              </div>
              <div
                className={
                  r.role === "agent"
                    ? "text-sm leading-relaxed text-slate-700 dark:text-slate-300"
                    : "text-sm leading-relaxed text-emerald-800 dark:text-emerald-200"
                }
              >
                <ChatMarkdown text={r.content} />
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* per-question answer box */}
      {!readOnly && (
        <div className="mt-3 flex items-end gap-2">
          <textarea
            className="form min-h-[48px] flex-1 resize-y"
            placeholder={"Answer this question (or add a follow-up)…"}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void send();
            }}
          />
          <button
            className="btn-primary text-sm"
            disabled={sending || !draft.trim()}
            onClick={() => void send()}
          >
            {sending ? "Sending…" : "Answer"}
          </button>
        </div>
      )}
    </li>
  );
}

function ClarificationTab({
  ideaId,
  readOnly,
  messages,
  onSend,
  value,
  onChange,
  sending,
}: {
  ideaId: number;
  readOnly: boolean;
  messages: IdeaDetail["messages"];
  onSend: () => void;
  value: string;
  onChange: (v: string) => void;
  sending: boolean;
}) {
  // Build threads: roots are question-like or have replies; everything with a
  // `parent_id` nests under its root. The rest stays in the flat general chat.
  const byParent = new Map<number, typeof messages>();
  for (const m of messages) {
    if (m.parent_id != null) {
      const arr = byParent.get(m.parent_id) ?? [];
      arr.push(m);
      byParent.set(m.parent_id, arr);
    }
  }
  const roots: typeof messages = [];
  const general: typeof messages = [];
  for (const m of messages) {
    if (m.parent_id != null) continue;
    const hasReplies = byParent.has(m.idea_message_id);
    if (isQuestionLike(m) || hasReplies) roots.push(m);
    else general.push(m);
  }

  return (
    <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      {messages.length === 0 && (
        <p className="mb-3 text-sm text-muted">
          No clarification yet — start the back-and-forth below.
        </p>
      )}

      {/* per-question mini-chat threads */}
      {roots.length > 0 && (
        <div className="mb-4 space-y-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
            Questions ({roots.length})
          </h4>
          <ol className="space-y-3">
            {roots.map((root) => (
              <QuestionThread
                key={root.idea_message_id}
                ideaId={ideaId}
                readOnly={readOnly}
                root={root}
                replies={(byParent.get(root.idea_message_id) ?? []).sort(
                  (a, b) =>
                    String(a.created_at || "").localeCompare(
                      String(b.created_at || ""),
                    ) || a.idea_message_id - b.idea_message_id,
                )}
              />
            ))}
          </ol>
        </div>
      )}

      {/* remaining general chat (non-question notes) */}
      {general.length > 0 && (
        <div className="mb-4 space-y-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">
            General
          </h4>
          <ol className="space-y-3">
            {general.map((m) => (
              <li
                key={m.idea_message_id}
                className={
                  m.role === "agent"
                    ? "rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/60"
                    : "rounded-md border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950/40"
                }
              >
                <div className="mb-1 flex items-center justify-between text-xs text-muted">
                  <span className="font-medium uppercase tracking-wide">
                    {m.role}
                  </span>
                  <span>{fmtWhen(m.created_at)}</span>
                </div>
                <div className="text-sm leading-relaxed">
                  <ChatMarkdown text={m.content} />
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* general chat input (notes / new questions) */}
      <div className="mt-4 flex items-end gap-2">
        <textarea
          className="form min-h-[64px] flex-1 resize-y"
          disabled={readOnly}
          placeholder="Ask a question or add a note to this idea…"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") onSend();
          }}
        />
        <button
          className="btn-primary text-sm"
          disabled={readOnly || sending || !value.trim()}
          onClick={onSend}
        >
          {sending ? "Sending…" : "Send"}
        </button>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Granular plan
// ---------------------------------------------------------------------------

function PlanTab({
  readOnly,
  plan,
  onStepStatus,
  onDeleteStep,
  onAppend,
  stepTitle,
  onStepTitle,
  stepDesc,
  onStepDesc,
  adding,
}: {
  readOnly: boolean;
  plan: IdeaDetail["plan"];
  onStepStatus: (stepId: number, status: IdeaStepStatus) => void;
  onDeleteStep: (stepId: number) => void;
  onAppend: () => void;
  stepTitle: string;
  onStepTitle: (v: string) => void;
  stepDesc: string;
  onStepDesc: (v: string) => void;
  adding: boolean;
}) {
  return (
    <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      {plan.length === 0 ? (
        <p className="mb-3 text-sm text-muted">
          No plan yet — add the first step below.
        </p>
      ) : (
        <ol className="space-y-2">
          {plan.map((s) => (
            <li
              key={s.idea_plan_step_id}
              className="flex items-start gap-3 rounded-md border border-slate-200 p-3 dark:border-slate-700"
            >
              <span
                className={`mt-0.5 shrink-0 rounded px-2 py-0.5 text-xs font-medium ${STEP_STATUS_STYLE[s.status]}`}
              >
                {STEP_STATUS_LABEL[s.status]}
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{s.title}</p>
                {s.description && (
                  <p className="mt-0.5 whitespace-pre-wrap text-xs text-muted">
                    {s.description}
                  </p>
                )}
              </div>
              <select
                className="form text-xs"
                value={s.status}
                disabled={readOnly}
                title="Step status"
                onChange={(e) =>
                  onStepStatus(
                    s.idea_plan_step_id,
                    e.target.value as IdeaStepStatus,
                  )
                }
              >
                {STEP_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {STEP_STATUS_LABEL[st]}
                  </option>
                ))}
              </select>
              <button
                className="btn-secondary text-xs text-red-600 dark:text-red-400"
                disabled={readOnly}
                onClick={() => onDeleteStep(s.idea_plan_step_id)}
              >
                Delete
              </button>
            </li>
          ))}
        </ol>
      )}

      <div className="mt-4 space-y-2 border-t border-slate-200 pt-4 dark:border-slate-700">
        <label className="block text-xs font-medium uppercase tracking-wide text-muted">
          Add a step
        </label>
        <input
          className="form w-full"
          type="text"
          disabled={readOnly}
          placeholder="Step title (e.g. Research the existing tool)"
          value={stepTitle}
          maxLength={200}
          onChange={(e) => onStepTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onAppend();
          }}
        />
        <textarea
          className="form min-h-[48px] w-full resize-y"
          disabled={readOnly}
          placeholder="Optional details…"
          value={stepDesc}
          onChange={(e) => onStepDesc(e.target.value)}
        />
        <div className="flex items-center gap-3">
          <button
            className="btn-primary text-sm"
            disabled={readOnly || adding || !stepTitle.trim()}
            onClick={onAppend}
          >
            {adding ? "Adding…" : "Add step"}
          </button>
          <span className="text-xs text-muted">
            Tip: the harness can also set a full plan at once.
          </span>
        </div>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Workflow queue (per idea) — review + answer parked steps, or start fresh.
// Status display is the SHARED single source of truth (workflow-status.ts):
// running ONLY when there's an active queued item (#16). No screen overrides it.
// ---------------------------------------------------------------------------

function WorkflowTab({
  readOnly,
  ideaId,
  ideaStatus,
  onMutated,
}: {
  readOnly: boolean;
  ideaId: number;
  ideaStatus: string;
  onMutated: () => void;
}) {
  const [items, setItems] = useState<WorkflowQueueItem[]>([]);
  const [workflows, setWorkflows] = useState<IdeaWorkflow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [answerText, setAnswerText] = useState("");

  const load = useCallback(async () => {
    try {
      const [itms, wfs] = await Promise.all([
        pi.listWorkflowItems(),
        pi.workflows(),
      ]);
      setItems(itms);
      setWorkflows(wfs);
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, []);

  const thisItem = items.find((i) => i.idea_id === ideaId) ?? null;

  // Poll while the item is active (queued/running/waiting_input). Status comes
  // from the shared single source of truth — no session-liveness override (#16).
  const active =
    !!thisItem &&
    ["queued", "running", "waiting_input"].includes(thisItem.status);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!active) return;
    const iv = setInterval(() => void load(), 4000);
    return () => clearInterval(iv);
  }, [active, load]);

  async function startWorkflow() {
    setBusy(true);
    setErr(null);
    try {
      await pi.enqueueWorkflowItem(ideaId);
      await load();
      onMutated();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function answer() {
    if (!answerText.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await pi.answerWorkflowItem(
        thisItem!.workflow_item_id,
        answerText.trim(),
      );
      setAnswerText("");
      await load();
      onMutated();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!window.confirm("Cancel this queued/parked workflow item?")) return;
    setBusy(true);
    setErr(null);
    try {
      await pi.cancelWorkflowItem(thisItem!.workflow_item_id);
      await load();
      onMutated();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const wfTotal = thisItem?.workflow_id
    ? (workflows.find((w) => w.workflow_id === thisItem!.workflow_id)?.steps
        .length ?? Infinity)
    : (() => {
        const def = workflows.find((w) => w.is_default);
        return def ? def.steps.length : Infinity;
      })();
  // Display status: single source of truth — running ONLY when an active queued
  // item exists; DB state is authoritative (#16).
  const displayKey = thisItem ? thisItem.status : "queued";
  const tone =
    WORKFLOW_STATUS_TONE[displayStatus(displayKey)] ?? "bg-slate-400";

  return (
    <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      {err && <p className="mb-2 text-xs text-red-600">{err}</p>}

      {!thisItem ? (
        ideaStatus === "draft" ? (
          <div>
            <p className="text-sm text-muted">
              This draft idea isn't running a workflow yet. Start one to queue
              its steps (Research → Clarify → Plan → Verify) in the background.
            </p>
            <button
              className="btn-primary mt-3 text-sm"
              disabled={readOnly || busy}
              onClick={() => void startWorkflow()}
            >
              {busy ? "Starting…" : "Start workflow"}
            </button>
          </div>
        ) : (
          <p className="text-sm text-muted">No workflow item for this idea.</p>
        )
      ) : (
        <div className="space-y-3">
          {/* status + step */}
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] ${tone} bg-opacity-20 text-slate-700 dark:text-slate-200`}
            >
              {WORKFLOW_STATUS_LABEL[thisItem.status] ?? thisItem.status}
            </span>
            <span className="text-sm font-medium">
              workflow: {thisItem.workflow_name || "default"}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-muted">step</span>
              <span className="font-mono">
                {Math.min(thisItem.current_step_order + 1, wfTotal)} /{" "}
                {wfTotal === Infinity ? "?" : wfTotal}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted">turns run</span>
              <span className="font-mono">{thisItem.turns_run}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted">plan progress</span>
              <span className="font-mono">
                {thisItem.progress.done}/{thisItem.progress.total}
              </span>
            </div>
          </dl>

          {/* parked → answer box (resume always reachable while awaiting input) */}
          {thisItem.status === "waiting_input" && (
            <div className="rounded bg-violet-50 p-3 dark:bg-slate-800">
              <p className="mb-2 whitespace-pre-wrap text-xs">
                {thisItem.waiting_input_questions ||
                  thisItem.notes ||
                  "This step needs your input."}
              </p>
              <textarea
                className="form min-h-[56px] w-full resize-y"
                disabled={readOnly}
                placeholder="Your answer… (saved to chat, resumes into the idea's session)"
                value={answerText}
                onChange={(e) => setAnswerText(e.target.value)}
                onKeyDown={(ev) => {
                  if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter")
                    void answer();
                }}
              />
              <button
                className="btn-primary mt-2 text-sm"
                disabled={readOnly || busy || !answerText.trim()}
                onClick={() => void answer()}
              >
                {busy ? "Resuming…" : "Answer & resume"}
              </button>
            </div>
          )}

          {/* cancel */}
          {(thisItem.status === "queued" ||
            thisItem.status === "waiting_input") && (
            <button
              className="text-xs underline text-red-600 dark:text-red-400"
              disabled={readOnly || busy}
              onClick={() => void cancel()}
            >
              Cancel item
            </button>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Chat session (per idea's workflow) — view + interact in-frame.
// ---------------------------------------------------------------------------

function renderHistoryText(entry: HistoryEntry): string {
  if (entry.text) return entry.text;
  const blocks = entry.blocks ?? [];
  return blocks
    .filter((b) => b.type === "text" && b.text)
    .map((b) => b.text)
    .join("\n");
}

function ChatSessionTab({
  readOnly,
  ideaId,
}: {
  readOnly: boolean;
  ideaId: number;
}) {
  // Durable per-idea chat (#22/23): the persisted idea_message thread is the
  // source of truth — survives bridge-session GC. Live history only fills in
  // while nothing has been persisted yet.
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [itemId, setItemId] = useState<number | null>(null);
  const [messages, setMessages] = useState<{ role: string; content: string }[]>(
    [],
  );
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");

  // #19/#20: the transcript scrolls WITHIN this box (tabs stay on-screen),
  // and snaps to bottom by default unless the user has scrolled up.
  const listRef = useRef<HTMLOListElement | null>(null);
  const atBottomRef = useRef(true);

  // Load the idea's workflow item + its durable persisted chat thread.
  const load = useCallback(async () => {
    try {
      const itms = await pi.listWorkflowItems();
      const mine = itms.find((i) => i.idea_id === ideaId);
      setItemId(mine?.workflow_item_id ?? null);
      setSessionId(mine?.session_id ?? null);

      // Persisted messages are authoritative (survive session GC).
      const detail = await pi.getIdeaDetail(ideaId);
      const saved = detail.messages ?? [];
      if (saved.length > 0) {
        setMessages(saved.map((m) => ({ role: m.role, content: m.content })));
      } else if (mine?.session_id) {
        // Nothing persisted yet — mirror the live session so the chat is usable
        // immediately; worker turns get persisted as they happen.
        try {
          const h = await pi.history(mine.session_id);
          setMessages(
            (h.entries ?? [])
              .map((e) => ({ role: e.role, content: renderHistoryText(e) }))
              .filter((m) => m.content.trim()),
          );
        } catch {
          setMessages([]); // session cleaned up — nothing to show yet
        }
      } else {
        setMessages([]);
      }
      setErr(null);
    } catch (e) {
      setErr((e as Error).message);
    }
  }, [ideaId]);

  useEffect(() => {
    void load();
  }, [load]);

  // Snap to the newest message whenever history grows, unless scrolled up (#20).
  const list = listRef.current;
  if (list && atBottomRef.current) {
    list.scrollTop = list.scrollHeight;
  }

  async function onSend() {
    if (!itemId || !msg.trim() || busy) return;
    setBusy(true);
    setErr(null);
    try {
      // Persists the user turn + forwards to the session via Django.
      await pi.sendChat(itemId, msg.trim());
      setMsg("");
      window.setTimeout(() => void load(), 1500);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      {err && <p className="mb-2 text-xs text-red-600">{err}</p>}

      {!sessionId && messages.length === 0 ? (
        <p className="text-sm text-muted">
          No chat yet — it starts when the worker begins this idea's workflow.
        </p>
      ) : null}

      {/* Transcript: fixed-height scroll box (tabs stay on-screen, #19) +
          readable ~60ch column; snaps to bottom unless scrolled up (#20).
          Renders the PERSISTED per-idea thread — survives session GC (#22/23). */}
      {(sessionId || messages.length > 0) && (
        <div
          className="max-w-[62ch] overflow-y-auto pr-1"
          style={{ maxHeight: "min(55vh, 520px)" }}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottomRef.current =
              el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {messages.length === 0 ? (
            <p className="mb-3 text-xs text-muted">Session is empty.</p>
          ) : null}
          <ol className="space-y-2" ref={listRef}>
            {messages.map((m, idx) => {
              if (!m.content.trim()) return null;
              const agent = m.role === "agent";
              return (
                <li
                  key={idx}
                  className={`rounded-md border p-3 ${
                    agent
                      ? "border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/60"
                      : "border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/40"
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between text-xs text-muted">
                    <span className="font-medium uppercase tracking-wide">
                      {m.role}
                    </span>
                  </div>
                  <div className="text-sm leading-relaxed">
                    <ChatMarkdown text={m.content} />
                  </div>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {/* in-frame prompt (stays on the ideas screen), same readable column */}
      <div className="mt-4 max-w-[62ch] flex items-end gap-2">
        <textarea
          className="form min-h-[64px] flex-1 resize-y"
          placeholder={
            itemId
              ? "Ask this idea's chat… (saved per-idea, forwarded to its session)"
              : "No workflow item yet — start the workflow first."
          }
          value={msg}
          disabled={readOnly || !itemId || busy}
          onChange={(e) => setMsg(e.target.value)}
          onKeyDown={(ev) => {
            if ((ev.metaKey || ev.ctrlKey) && ev.key === "Enter") void onSend();
          }}
        />
        <button
          className="btn-primary text-sm"
          disabled={readOnly || !itemId || busy || !msg.trim()}
          onClick={() => void onSend()}
        >
          {busy ? "Sending…" : "Send to session"}
        </button>
      </div>
    </section>
  );
}
