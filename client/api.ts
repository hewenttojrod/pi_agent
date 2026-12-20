/**
 * pi_agent module — API client.
 *
 * Base URL is configurable so the same UI works against:
 *   - the Django proxy (`/api/pi_agent`, the P2 default — auth-gated, one entry point), or
 *   - the bridge directly (`http://127.0.0.1:8080`, CORS open) while the
 *     container→host network path on the dev box is being fixed.
 * Override with VITE_PI_AGENT_BASE.
 */

import type {
  Health,
  ModelInfo,
  Session,
  HistoryEntry,
  Idea,
  LockState,
  Visibility,
  IdeaDetail,
  IdeaMessage,
  IdeaMessageRole,
  IdeaPlanStep,
  IdeaStepStatus,
  Capabilities,
  IdeaWorkflow,
  WorkflowQueueItem,
  SchedulerStatus,
} from "./types";

/** Input shape for creating/updating a plan step (all optional except where noted). */
export interface IdeaPlanStepInput {
  title?: string;
  description?: string;
  status?: IdeaStepStatus;
  order?: number;
}

/** Autopilot run progress (derived from the idea's plan steps). */
// ---------------------------------------------------------------------------
// Autopilot (server-side, idea-driven run-to-completion). Mirrors
// modules/pi_agent/server/api/pi_agent_api.py (autopilot group);
// service = server/autopilot.py + server/autopilot_db.py.
// ---------------------------------------------------------------------------

export interface AutopilotProgress {
  done: number;
  total: number;
  blocked: number;
  status: string;
}

export interface AutopilotRun {
  idea_id: number;
  status: string;
  iterations: number;
  max_iterations: number;
  progress: AutopilotProgress;
  last_run: Record<string, unknown>;
  terminal_reason: string | null;
  created_at: string;
  updated_at: string;
  stop_at: string | null;
}

export interface AutopilotStatus {
  enabled: boolean;
  queued: number[];
  queued_count: number;
  runs: Record<string, AutopilotRun>;
}

// ---------------------------------------------------------------------------
// Workflow engine (multi-workflow background execution). Mirrors
// modules/pi_agent/server/api/workflow_api.py.
// ---------------------------------------------------------------------------

export interface WorkflowStepInput {
  name?: string;
  prompt_template?: string;
  order?: number | null;
  stage_key?: string;
  tool_whitelist?: string;
}

export interface WorkflowCreateInput {
  name: string;
  description?: string;
  is_default?: boolean;
  edit_lock?: boolean; // starts unlocked by default (#25)
  lm_model?: string; // default LM Studio model override
  steps?: WorkflowStepInput[];
}

const env =
  (import.meta as unknown as { env?: Record<string, string | undefined> })
    .env ?? {};

export const PI_BASE = (env.VITE_PI_AGENT_BASE ?? "/api/pi_agent").replace(
  /\/+$/,
  "",
);

export class ApiError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown) {
    const detail =
      typeof body === "object" && body !== null
        ? (body as { detail?: string }).detail
        : undefined;
    super(detail ? `${status}: ${detail}` : `pi_agent API ${status}`);
    this.status = status;
    this.body = body;
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(PI_BASE + path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
  } catch (e) {
    throw new ApiError(0, { detail: `network: ${(e as Error).message}` });
  }
  const text = await res.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { detail: text.slice(0, 300) };
    }
  }
  if (!res.ok) {
    throw new ApiError(res.status, body);
  }
  return body as T;
}

const q = (id: string) => encodeURIComponent(id);

export const pi = {
  base: PI_BASE,

  health: () => req<Health>("/health"),
  lock: () => req<LockState>("/lock"),
  visibility: () => req<Visibility>("/visibility"),
  /** Capabilities manifest (endpoints + panels + tooling). Drives the dashboard. */
  capabilities: () => req<Capabilities>("/capabilities"),
  /** A single panel's data (manifest-driven, generic). */
  panel: (id: string) => req<Record<string, unknown>>(`/panels/${q(id)}`),
  models: (id: string) =>
    req<{ models: ModelInfo[] }>(`/sessions/${q(id)}/command`, {
      method: "POST",
      body: JSON.stringify({ command: "get_available_models" }),
    }).then(
      (r) => (r as { data?: { models: ModelInfo[] } }).data?.models ?? [],
    ),
  thinkingLevels: (id: string) =>
    req<{ levels: string[] }>(`/sessions/${q(id)}/command`, {
      method: "POST",
      body: JSON.stringify({ command: "get_available_thinking_levels" }),
    }).then((r) => (r as { data?: { levels: string[] } }).data?.levels ?? []),
  state: (id: string) =>
    req<Record<string, unknown>>(`/sessions/${q(id)}/command`, {
      method: "POST",
      body: JSON.stringify({ command: "get_state" }),
    }).then((r) => (r as { data?: Record<string, unknown> }).data ?? {}),

  sessions: () =>
    req<{ sessions: Session[] }>("/sessions").then((r) => r.sessions),
  createSession: (body: { name: string; cwd?: string }) =>
    req<{ session: Session; initialState?: Record<string, unknown> }>(
      "/sessions",
      { method: "POST", body: JSON.stringify(body) },
    ),
  session: (id: string) => req<Session>(`/sessions/${q(id)}`),
  deleteSession: (id: string) =>
    req<{ ok: boolean }>(`/sessions/${q(id)}`, { method: "DELETE" }),
  /** P4.7: resume a stopped session (re-spawns pi with its conversation). */
  resumeSession: (id: string) =>
    req<{ ok: boolean; messageCount?: number; error?: string }>(
      `/sessions/${q(id)}/resume`,
      { method: "POST", body: "{}" },
    ),
  history: (id: string) =>
    req<{ count: number; entries: HistoryEntry[] }>(
      `/sessions/${q(id)}/history`,
    ),

  prompt: (id: string, message: string) =>
    req<Record<string, unknown>>(`/sessions/${q(id)}/prompt`, {
      method: "POST",
      body: JSON.stringify({ message }),
    }),
  command: (id: string, command: string, fields?: Record<string, unknown>) =>
    req<{ ok: boolean; data?: unknown }>(`/sessions/${q(id)}/command`, {
      method: "POST",
      body: JSON.stringify({ command, fields }),
    }),
  ui: (id: string, answer: Record<string, unknown>) =>
    req<{ ok: boolean }>(`/sessions/${q(id)}/ui`, {
      method: "POST",
      body: JSON.stringify(answer),
    }),

  /** Export a session as a downloadable .html (triggers a browser download).
   *  The bridge runs `export_html` and streams the file back; we blob-download it. */
  exportSession: async (id: string, filename?: string): Promise<string> => {
    const res = await fetch(`${PI_BASE}/sessions/${q(id)}/export`);
    if (!res.ok) {
      const text = await res.text();
      let detail = text.slice(0, 300);
      try {
        detail = JSON.parse(text).detail ?? detail;
      } catch {
        /* keep raw */
      }
      throw new ApiError(res.status, { detail });
    }
    const cd = res.headers.get("Content-Disposition");
    const m = /filename="?([^";]+)"?/.exec(cd ?? "");
    const name = filename ?? m?.[1] ?? `pi-session-${id}.html`;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    return name;
  },

  // --- Idea scratch pad (full CRUD) ---------------------------------------
  ideas: () => req<Idea[]>("/ideas"),
  getIdea: (ideaId: number) => req<Idea>(`/ideas/${ideaId}`),
  createIdea: (body: string, title?: string) =>
    req<Idea>("/ideas", {
      method: "POST",
      body: JSON.stringify(title ? { body, title } : { body }),
    }),
  updateIdea: (
    ideaId: number,
    patch: {
      title?: string;
      body?: string;
      status?: string;
      work_item?: string;
      context_json?: Record<string, unknown>;
    },
  ) =>
    req<Idea>(`/ideas/${ideaId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteIdea: (ideaId: number) =>
    req<{ ok: boolean }>(`/ideas/${ideaId}`, { method: "DELETE" }),

  // --- Idea workspace (P4.8c+): messages, plan, progress ------------------
  getIdeaDetail: (ideaId: number) => req<IdeaDetail>(`/ideas/${ideaId}/detail`),
  listMessages: (ideaId: number) =>
    req<IdeaMessage[]>(`/ideas/${ideaId}/messages`),
  addMessage: (
    ideaId: number,
    content: string,
    role: IdeaMessageRole = "user",
  ) =>
    req<IdeaMessage>(`/ideas/${ideaId}/messages`, {
      method: "POST",
      body: JSON.stringify({ content, role }),
    }),
  listPlan: (ideaId: number) => req<IdeaPlanStep[]>(`/ideas/${ideaId}/plan`),
  setPlan: (ideaId: number, steps: IdeaPlanStepInput[]) =>
    req<IdeaPlanStep[]>(`/ideas/${ideaId}/plan`, {
      method: "POST",
      body: JSON.stringify({ steps }),
    }),
  appendStep: (ideaId: number, step: IdeaPlanStepInput) =>
    req<IdeaPlanStep>(`/ideas/${ideaId}/plan/append`, {
      method: "POST",
      body: JSON.stringify(step),
    }),
  patchStep: (ideaId: number, stepId: number, patch: IdeaPlanStepInput) =>
    req<IdeaPlanStep>(`/ideas/${ideaId}/plan/${stepId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteStep: (ideaId: number, stepId: number) =>
    req<{ ok: boolean }>(`/ideas/${ideaId}/plan/${stepId}`, {
      method: "DELETE",
    }),

  // --- Autopilot (server-side, idea-driven run-to-completion) ---
  autopilotStatus: () => req<AutopilotStatus>("/autopilot/status"),
  autopilotEnqueue: (
    ideaId: number,
    maxIterations?: number | null,
    stopAt?: string | null,
  ) =>
    req<AutopilotRun>("/autopilot/enqueue", {
      method: "POST",
      body: JSON.stringify({
        idea_id: ideaId,
        max_iterations: maxIterations ?? null,
        stop_at: stopAt ?? null,
      }),
    }),
  autopilotCancel: (ideaId: number) =>
    req<AutopilotRun>("/autopilot/cancel", {
      method: "POST",
      body: JSON.stringify({ idea_id: ideaId }),
    }),
  autopilotReset: () =>
    req<{ ok: boolean }>("/autopilot/reset", { method: "POST" }),
  autopilotSetEnabled: (enabled: boolean) =>
    req<{ enabled: boolean }>("/autopilot/set_enabled", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),

  // --- Workflow engine (workflows CRUD + scheduler + queue) ---------------
  listModels: () =>
    req<{ success?: boolean; models?: string[]; error?: string }>("/models"),
  workflows: () => req<IdeaWorkflow[]>("/workflows"),
  getWorkflow: (id: number) => req<IdeaWorkflow>(`/workflows/${id}`),
  createWorkflow: (body: WorkflowCreateInput) =>
    req<IdeaWorkflow>("/workflows", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  updateWorkflow: (
    id: number,
    patch: {
      name?: string;
      description?: string;
      is_default?: boolean;
      edit_lock?: boolean; // per-workflow template lock toggle (#25)
      lm_model?: string; // default model override for this workflow
    },
  ) =>
    req<IdeaWorkflow>(`/workflows/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteWorkflow: (id: number) =>
    req<{ ok: boolean }>(`/workflows/${id}`, { method: "DELETE" }),
  addWorkflowStep: (
    workflowId: number,
    step: WorkflowStepInput & { name: string; prompt_template: string },
  ) =>
    req<IdeaWorkflow>(`/workflows/${workflowId}/steps`, {
      method: "POST",
      body: JSON.stringify(step),
    }),
  updateWorkflowStep: (
    workflowId: number,
    stepId: number,
    patch: WorkflowStepInput,
  ) =>
    req<IdeaWorkflow>(`/workflows/${workflowId}/steps/${stepId}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteWorkflowStep: (workflowId: number, stepId: number) =>
    req<IdeaWorkflow>(`/workflows/${workflowId}/steps/${stepId}`, {
      method: "DELETE",
    }),

  schedulerStatus: () => req<SchedulerStatus>("/scheduler"),
  schedulerStart: () =>
    req<{ status: string; started?: boolean }>("/scheduler/start", {
      method: "POST",
    }),
  enqueueWorkflowItem: (ideaId: number, workflowId?: number | null) =>
    req<{ ok: boolean; item_id?: number }>("/enqueue-workflow-item", {
      method: "POST",
      body: JSON.stringify({
        idea_id: ideaId,
        workflow_id: workflowId ?? null,
      }),
    }),
  listWorkflowItems: () => req<WorkflowQueueItem[]>("/workflow-items"),
  getWorkflowItem: (id: number) =>
    req<WorkflowQueueItem>(`/workflow-items/${id}`),
  answerWorkflowItem: (id: number, answer: string) =>
    req<{ ok: boolean; item_id?: number }>(`/workflow-items/${id}/answer`, {
      method: "POST",
      body: JSON.stringify({ answer }),
    }),
  cancelWorkflowItem: (id: number) =>
    req<{ ok: boolean; item_id?: number }>(`/workflow-items/${id}/cancel`, {
      method: "POST",
    }),
  sendChat: (itemId: number, message: string) =>
    req<{ ok: boolean; persisted?: boolean; error?: string }>(
      `/workflow-items/${itemId}/chat-send`,
      {
        method: "POST",
        body: JSON.stringify({ message }),
      },
    ),
  answerQuestion: (ideaId: number, qMsgId: number, content: string) =>
    req<{
      ok: boolean;
      resumed?: boolean;
      persisted?: boolean;
      error?: string;
    }>(`/ideas/${ideaId}/questions/${qMsgId}/answer`, {
      method: "POST",
      body: JSON.stringify({ content }),
    }),

  // --- Edit-lock / read-only mode ------------------------------------------

  /** SSE stream URL (EventSource-compatible). `since` = lastSeenId. */
  eventsUrl: (id: string, since = 0) =>
    `${PI_BASE}/sessions/${q(id)}/events?since=${since}`,
};
