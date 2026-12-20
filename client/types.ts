/**
 * pi_agent module — client types (mirror the bridge contract, bridge/README.md).
 */

export type SessionStatus =
  "starting" | "ready" | "idle" | "terminated" | "error";

export interface UIRequest {
  id: string;
  method: "confirm" | "select" | "input" | "editor" | string;
  params: Record<string, unknown>;
  // pi places these at the TOP level of the extension_ui_request event
  // (e.g. guard confirm: {id, method, title, message}); also accept them
  // under `params` for other emitters.
  title?: string;
  message?: string;
  command?: string;
  args?: unknown;
  options?: { label?: string; value?: unknown }[];
}

export interface Session {
  id: string;
  name: string;
  cwd: string;
  model: string | null;
  provider: string | null;
  status: SessionStatus;
  createdAt: string;
  lastActivityAt?: string;
  lastError?: string | null;
  uiPending?: UIRequest[];
  /** P4.7: is the pi process alive? false = stopped (crash/exit) — resume it. */
  alive?: boolean;
  /** P4.7: number of messages in the conversation (from pi get_state). */
  messageCount?: number;
}

export interface Block {
  type: "text" | "thinking" | "toolCall";
  text?: string;
  toolCallId?: string;
  name?: string;
  arguments?: unknown;
}

export interface HistoryEntry {
  role: "user" | "assistant" | "toolResult";
  text?: string;
  blocks?: Block[];
  toolCallId?: string;
  name?: string;
  isError?: boolean;
}

export interface LockHolder {
  runId: string;
  source: string;
  pid: number;
  startedAt: number;
  heartbeat: number;
  heartbeatAgeSec: number;
}

export interface LockState {
  free: boolean;
  fresh: boolean;
  holder?: LockHolder;
}

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  contextWindow?: number;
  reasoning?: boolean;
}

export interface Health {
  ok: boolean;
  sessions: number;
  lock: LockState;
}

// ---------------------------------------------------------------------------
// Visibility dashboard (P3) — mirrors bridge/visibility.mjs.
// ---------------------------------------------------------------------------

export interface VisBridge {
  ok: boolean;
  node: string;
  pid: number;
  cwd: string;
  sessionCount: number;
}

export interface VisSession {
  id: string;
  name: string;
  cwd: string;
  model: string | null;
  provider: string | null;
  status: string;
  createdAt: number;
  seq: number;
  pid: number | null;
  uiPending: UIRequest[];
  exitInfo: unknown;
  stderrTail: string | null;
  sessionFile: string | null;
}

export interface VisLmModel {
  id: string;
  state: "loaded" | "not-loaded" | string;
  type: string | null;
  arch: string | null;
  quantization: string | null;
  maxContext: number | null;
  loadedContext: number | null;
  capabilities: string[];
}

export interface VisLmStudio {
  reachable: boolean;
  url?: string;
  activeModel: string | null;
  modelCount: number;
  loadedCount?: number;
  models: VisLmModel[];
  httpStatus?: number;
  error?: string;
}

export interface VisBgTask {
  id: string;
  name: string | null;
  kind: string | null;
  status: string | null;
  startedAt: number | null;
  endedAt: number | null;
  lastExitCode: number | null;
  lastSignal: string | null;
  cwd: string | null;
  command: string;
}

export interface VisBgTasks {
  count: number;
  active: number;
  tasks: VisBgTask[];
}

export interface VisSync {
  configured: boolean;
  version?: number | null;
  activeSyncSetup?: string | null;
  onSwitch?: string | null;
  storage?: { type: string; remote: string } | null;
  automatic?: boolean;
  include?: string[];
  branch?: string | null;
  lastBackup?: string | null;
  health?: {
    localCommits: number | null;
    lastSnapshotAgeDays: number | null;
    includeHasImprovements: boolean | null;
    extImportsImprovements: boolean | null;
    remoteReachable: boolean | null;
    verdict?: "pass" | "warn" | "fail" | "skip";
    reason?: string;
    suggestedAction?: string | null;
    doctorAsOf?: string | null;
    remoteNote?: string;
  } | null;
  healthNote?: string | null;
}

export interface VisLoopPolice {
  enabled: boolean;
  configPath?: string;
  thresholds?: Record<string, number>;
  hookLogConfigured?: boolean;
  hookCmdConfigured?: boolean;
  detections?: VisLoopPoliceDetections;
  note?: string;
}

/** One loop-police detection (HOOK_LOG JSONL line, loop-police `LoopDetection` schema). */
export interface VisLoopPoliceDetection {
  event: string;
  timestamp?: string | null;
  model?: {
    id?: string | null;
    name?: string | null;
    provider?: string | null;
  } | null;
  sessionId?: string | null;
  sessionFile?: string | null;
  cwd?: string | null;
  turnIndex?: number;
  consecutiveLoops?: number;
  details?: Record<string, unknown>;
}

/** Persistent detection-log summary (bridge `loopPolice().detections`). */
export interface VisLoopPoliceDetections {
  configured: boolean;
  logPath?: string | null;
  count: number;
  byEvent?: Record<string, number>;
  recent?: VisLoopPoliceDetection[];
}

/** One doc-dup candidate sample in the RAG store audit (bridge `ragStore().docDups.samples`). */
export interface VisRagStoreDocDup {
  id: string;
  terms?: string[];
  text?: string;
}

/** One duplicate-cluster sample (keep/drop, id8 prefixes). */
export interface VisRagStoreCluster {
  keep: string;
  drop?: string[];
}

/** Live RAG memory-store state (bridge `ragStore()` — same audit as /rag-recall audit). */
export interface VisRagStore {
  available: boolean;
  note?: string;
  dbPath?: string;
  count?: number;
  dedupThreshold?: number;
  violations?: {
    transient: number;
    choice: number;
    date: number;
    entity: number;
  };
  flagged?: Record<string, string[]>;
  docDups?: { count: number; samples?: VisRagStoreDocDup[]; note?: string };
  clusters?: { count: number; samples?: VisRagStoreCluster[] };
}

export interface VisComparison {
  file: string;
  mtime: string;
  models?: string[];
}

export interface VisComparisons {
  count: number;
  recent: VisComparison[];
}

// ---------------------------------------------------------------------------
// Offloads (win-tower offload calls). Mirrors ~/.pi/agent/offloads/offloads.json
// (written by ~/.pi/agent/bin/offload-run) and the bridge's offloads() section.
// ---------------------------------------------------------------------------

export interface VisOffload {
  ts: string | null;
  role: string | null;
  target: string | null;
  instance: string | null;
  model: string | null;
  status: string | null;
  elapsed_s: number | null;
  tok_per_s: number | null;
  attempts: number | null;
  reason: string | null;
}

export interface VisOffloads {
  count: number;
  recent: VisOffload[];
}

// ---------------------------------------------------------------------------
// Guard auto-approve audit (P4.5). Mirrors the JSONL entries appended by
// extensions/guard.ts (engine: improvements/guard-approve-policy.ts).
// ---------------------------------------------------------------------------

export interface VisGuardAuditEntry {
  ts: string;
  action: "auto_approved" | "auto_approve_blocked_by_never";
  command: string;
  gate: string;
  rule?: string;
  reason?: string;
  neverRule?: string;
  policyFile?: string;
}

export interface VisGuardAudit {
  logPath: string;
  policyPath: string;
  count: number;
  autoApproved: number;
  blockedByNever: number;
  policy: {
    autoApproveRules: number;
    neverRules: number;
  } | null;
  recent: VisGuardAuditEntry[];
}

export interface VisFileAuditSessionFile {
  path: string;
  count: number;
  lastTs?: string | null;
  tools?: Record<string, number>;
}

export interface VisFileAuditSession {
  cwd: string;
  startedAt?: string | null;
  endedAt: string;
  sizeBytes: number;
  totalFiles?: number;
  toolChanges?: { edit: number; write: number; trash: number };
  files?: VisFileAuditSessionFile[];
  truncated?: boolean;
  cached?: boolean;
  error?: string;
}

export interface VisFileAudit {
  generatedAt: string;
  totalScanned?: number;
  sessionCount: number;
  sessions?: VisFileAuditSession[];
}

export interface VisTraceEntry {
  ts?: string | null;
  name: string;
  args?: string;
  durationMs?: number | null;
  result: "ok" | "error" | "pending";
}

export interface VisTraceSession {
  cwd: string;
  startedAt?: string | null;
  endedAt: string;
  sizeBytes: number;
  totalCalls: number;
  errorCount: number;
  truncated?: boolean;
  focused?: boolean;
  parseError?: string;
  timeline?: VisTraceEntry[];
}

export interface VisTrace {
  generatedAt: string;
  totalScanned?: number;
  sessionCount: number;
  sessions?: VisTraceSession[];
}

export interface VisRetentionFile {
  path: string;
  cwd?: string | null;
  name?: string | null;
  ageDays: number;
  sizeMB: number;
  tier: string;
}

export interface VisRetentionTier {
  count: number;
  bytes: number;
  files?: VisRetentionFile[];
}

export interface VisRetention {
  available?: boolean;
  note?: string;
  generatedAt: string;
  sessionsDir: string;
  windowDays: number;
  policy: string;
  totals: { files: number; bytes: number; mb: number };
  tiers: Record<string, VisRetentionTier>;
  active: { count: number; note?: string };
  removal: string;
}
export interface Visibility {
  bridge: VisBridge;
  sessions: VisSession[];
  lock: LockState;
  lmStudio: VisLmStudio;
  bgTasks: VisBgTasks;
  sync: VisSync;
  loopPolice: VisLoopPolice;
  ragStore: VisRagStore;
  fileAudit: VisFileAudit;
  trace: VisTrace;
  retention: VisRetention;
  guardAudit: VisGuardAudit;
  comparisons: VisComparisons;
  offloads: VisOffloads;
}

// ---------------------------------------------------------------------------
// Capabilities manifest (P0/P1). Mirrors bridge/capabilities.mjs.
// The dashboard is driven by this manifest — it is generic, not hardcoded.
// ---------------------------------------------------------------------------

export interface CapEndpoint {
  method: string;
  path: string;
  description?: string;
}

export interface CapPanel {
  id: string;
  title: string;
  description?: string;
  refresh?: number;
  source?: string;
  emptyMessage?: string;
  schema?: Record<string, unknown>;
  since?: string;
}

/**
 * Tooling inventory from the bridge capabilities manifest — a categorized
 * object (NOT a flat array). Each category is a list of items.
 */
export interface CapTooling {
  extensions: { name: string; kind?: string; mtime?: string }[];
  npmPackages: { name: string; version?: string }[];
  mcpServers: { name: string; description?: string; command?: string }[];
  skills: { name: string; hasSkillMd?: boolean }[];
  agents: { name: string }[];
  policies: {
    name: string;
    path?: string;
    present?: boolean;
    mtime?: string;
  }[];
}

export interface Capabilities {
  schemaVersion: number;
  name: string;
  version?: string;
  generatedAt: string;
  endpoints: CapEndpoint[];
  panels: CapPanel[];
  tooling: CapTooling;
}

// ---------------------------------------------------------------------------
// Idea scratch pad (Phase 1: save + view). Mirrors the `idea` Django model
// (modules/pi_agent/server/models.py). `status`/`source`/`work_item`/`context_json`
// are end-goal fields, present now for future harness integration.
// ---------------------------------------------------------------------------

export interface Idea {
  idea_id: number;
  title: string;
  body: string;
  status: string;
  source: string;
  work_item: string;
  context_json: Record<string, unknown>;
  created_at: string | null;
  updated_at: string | null;
}

// ---------------------------------------------------------------------------
// Idea workspace (P4.8c+). The idea, its saved clarification chat, and its
// granular plan are SEPARATE entities; progress is derived from plan steps.
// Mirrors modules/pi_agent/server/api/ideas_api.py.
// ---------------------------------------------------------------------------

export type IdeaMessageRole = "user" | "agent" | "system";
export type IdeaStepStatus = "pending" | "in_progress" | "done" | "blocked";

export interface IdeaMessage {
  idea_message_id: number;
  role: IdeaMessageRole;
  content: string;
  created_at: string | null;
  parent_id?: number; // links an answer/follow-up to its question root (#26)
}

export interface IdeaPlanStep {
  idea_plan_step_id: number;
  order: number;
  title: string;
  description: string;
  status: IdeaStepStatus;
}

export interface IdeaProgress {
  total: number;
  done: number;
  pending: number;
  in_progress: number;
  blocked: number;
  pct: number;
}

export interface IdeaDetail {
  idea: Idea;
  messages: IdeaMessage[];
  plan: IdeaPlanStep[];
  progress: IdeaProgress;
}

// ---------------------------------------------------------------------------
// Workflow engine (multi-workflow background execution). Mirrors
// modules/pi_agent/server/api/workflow_api.py.
// ---------------------------------------------------------------------------

export interface WorkflowStep {
  workflow_step_id: number;
  order: number;
  name: string;
  stage_key: string;
  prompt_template: string;
  tool_whitelist: string;
}

export interface IdeaWorkflow {
  workflow_id: number;
  name: string;
  description: string;
  is_default: boolean;
  edit_lock: boolean; // per-workflow template lock (#25)
  lm_model: string; // default LM Studio model override for this workflow
  steps: WorkflowStep[];
}

export type QueueItemStatus =
  "queued" | "running" | "waiting_input" | "done" | "failed" | "cancelled";

export interface WorkflowQueueItem {
  workflow_item_id: number;
  idea_id: number;
  idea_title: string;
  status: QueueItemStatus;
  current_step_order: number;
  last_completed_step: string;
  notes?: string;
  waiting_input_questions: string;
  retries_on_current_step: number;
  turns_run: number;
  workflow_id: number | null;
  workflow_name: string;
  session_id?: string;
  progress: { done: number; total: number };
}

export interface SchedulerStatus {
  status: "running" | "stopped";
  alive: boolean;
  consecutive_failures: number;
  current_item_id: number | null;
  last_tick_at: string;
  items: WorkflowQueueItem[];
  queued_count: number;
  waiting_input_count: number;
}
