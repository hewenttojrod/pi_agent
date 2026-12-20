/**
 * Pi Agent — visibility dashboard (P3 → P1 capability-driven).
 *
 * A live status board of the harness, DRIVEN BY THE MANIFEST: it fetches the
 * bridge's capabilities (GET /api/pi_agent/capabilities) to discover which
 * panels exist, then renders each one. Known panels (LM Studio, sessions,
 * bg tasks, sync, loop police, guard audit, comparisons) get rich renderers;
 * any NEW panel the bridge adds is rendered generically (GenericPanel) with no
 * client change. The tooling section (installed extensions/MCP servers) comes
 * straight from the manifest.
 *
 * Auto-refreshes every 5s (toggleable). Styling follows home.tsx (Tailwind +
 * form/btn/hyperlink/muted).
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useCapabilities } from "./capabilities";
import { GenericPanel } from "./generic-panel";
import type {
  CapTooling,
  VisBgTask,
  VisBgTasks,
  VisComparisons,
  VisOffloads,
  VisGuardAudit,
  VisLoopPolice,
  VisRagStore,
  VisFileAudit,
  VisTrace,
  VisRetention,
  VisLmModel,
  VisLmStudio,
  VisSession,
  VisSync,
} from "./types";

// ---------------------------------------------------------------------------
// small primitives
// ---------------------------------------------------------------------------

function Panel({
  title,
  badge,
  children,
}: {
  title: string;
  badge?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
          {title}
        </h2>
        {badge}
      </div>
      {children}
    </section>
  );
}

function Dot({ className }: { className: string }) {
  return (
    <span
      className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${className}`}
    />
  );
}

function KV({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-0.5 text-sm">
      <span className="shrink-0 text-muted">{k}</span>
      <span className="min-w-0 text-right font-mono text-xs">{children}</span>
    </div>
  );
}

function Chips({ items }: { items: string[] }) {
  if (!items.length) return <span className="text-muted">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {items.map((it, idx) => (
        <span
          key={`${it}-${idx}`}
          className="rounded bg-slate-100 px-1.5 py-0.5 text-xs dark:bg-slate-800"
        >
          {it}
        </span>
      ))}
    </span>
  );
}

const statusTone: Record<string, string> = {
  ready: "bg-emerald-500",
  idle: "bg-slate-400",
  starting: "bg-amber-400 animate-pulse",
  succeeded: "bg-emerald-500",
  failed: "bg-red-500",
  running: "bg-sky-500 animate-pulse",
  watch: "bg-sky-500 animate-pulse",
  spawned: "bg-amber-400 animate-pulse",
  cancelled: "bg-slate-600",
  terminated: "bg-slate-600",
  timeout: "bg-amber-500",
  error: "bg-red-500",
};

const toneOf = (s: string | null | undefined) =>
  statusTone[s ?? ""] ?? "bg-slate-400";

const fmtTime = (ms?: number | null) =>
  ms ? new Date(ms).toLocaleString() : "—";
const fmtCtx = (n?: number | null) => (n ? `${Math.round(n / 1024)}k` : "—");

// ---------------------------------------------------------------------------
// rich renderers (known panels)
// ---------------------------------------------------------------------------

function LmStudioPanel({ v }: { v: VisLmStudio }) {
  if (!v.reachable)
    return (
      <div className="text-sm text-red-600 dark:text-red-400">
        unreachable ({v.url}){v.error ? ` — ${v.error}` : ""}
      </div>
    );
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="inline-flex items-center gap-1.5">
          <Dot className="bg-emerald-500" />
          active:{" "}
          <span className="font-mono text-xs">
            {v.activeModel ?? <em className="text-muted">none loaded</em>}
          </span>
        </span>
        <span className="text-muted">
          {v.modelCount} model(s) · {v.loadedCount ?? 0} loaded
        </span>
      </div>
      <div className="max-h-72 overflow-y-auto rounded border border-slate-200 dark:border-slate-700">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800">
            <tr className="text-muted">
              <th className="px-2 py-1.5 font-medium">model</th>
              <th className="px-2 py-1.5 font-medium">state</th>
              <th className="px-2 py-1.5 font-medium">quant</th>
              <th className="px-2 py-1.5 font-medium">ctx</th>
            </tr>
          </thead>
          <tbody>
            {v.models.map((m: VisLmModel) => (
              <tr
                key={m.id}
                className={`border-t border-slate-100 dark:border-slate-800 ${
                  m.state === "loaded"
                    ? "bg-emerald-50 dark:bg-emerald-950/40"
                    : ""
                }`}
              >
                <td
                  className="max-w-[180px] truncate px-2 py-1.5 font-mono"
                  title={m.id}
                >
                  {m.id}
                </td>
                <td className="px-2 py-1.5">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11px] ${
                      m.state === "loaded"
                        ? "bg-emerald-500 text-white"
                        : "bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300"
                    }`}
                  >
                    {m.state}
                  </span>
                </td>
                <td className="px-2 py-1.5">{m.quantization ?? "—"}</td>
                <td className="px-2 py-1.5">{fmtCtx(m.maxContext)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SessionsPanel({ sessions }: { sessions: VisSession[] }) {
  if (sessions.length === 0)
    return <p className="text-sm text-muted">No bridge sessions.</p>;
  return (
    <div className="space-y-2">
      {sessions.map((s) => (
        <div
          key={s.id}
          className="flex items-center gap-3 rounded border border-slate-200 p-2.5 dark:border-slate-700"
        >
          <Dot className={toneOf(s.status)} />
          <div className="min-w-0 flex-1">
            <Link
              to={`/pi-agent/chat/${s.id}`}
              className="hyperlink font-medium"
            >
              {s.name}
            </Link>
            <div className="truncate text-xs text-muted">
              {s.model ?? "no model"}
              {s.provider ? ` · ${s.provider}` : ""}
            </div>
            {s.uiPending && s.uiPending.length > 0 && (
              <div className="mt-1 inline-flex items-center gap-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-900/60 dark:text-amber-200">
                ⚠ {s.uiPending.length} approval
                {s.uiPending.length > 1 ? "s" : ""} pending
                <Link to={`/pi-agent/chat/${s.id}`} className="hyperlink">
                  Review →
                </Link>
              </div>
            )}
          </div>
          <span className="whitespace-nowrap text-xs text-muted">
            {fmtTime(s.createdAt)}
          </span>
        </div>
      ))}
    </div>
  );
}

function BgTasksPanel({ v }: { v: VisBgTasks }) {
  if (v.count === 0)
    return (
      <p className="text-sm text-muted">
        No background tasks for this bridge (pi-better-background-tasks).
      </p>
    );
  return (
    <div className="space-y-2">
      <div className="flex gap-3 text-xs text-muted">
        <span>{v.count} total</span>
        <span className={v.active ? "text-sky-600 dark:text-sky-400" : ""}>
          {v.active} active
        </span>
      </div>
      {v.tasks.slice(0, 12).map((t: VisBgTask) => (
        <div
          key={t.id}
          className="flex items-start gap-2.5 rounded border border-slate-200 p-2 text-xs dark:border-slate-700"
        >
          <Dot className={`mt-1 ${toneOf(t.status)}`} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">
              {t.name ?? t.id}
              <span className="ml-2 text-muted">
                {t.status}
                {t.lastExitCode != null ? ` (exit ${t.lastExitCode})` : ""}
              </span>
            </div>
            <div className="truncate text-muted" title={t.command}>
              {t.command}
            </div>
            <div className="text-[11px] text-muted">
              {fmtTime(t.startedAt)}
              {t.cwd ? ` · ${t.cwd}` : ""}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function SyncPanel({ v }: { v: VisSync }) {
  if (!v.configured)
    return <p className="text-sm text-muted">pi-sync not configured.</p>;
  return (
    <div className="space-y-1">
      <KV k="active setup">{v.activeSyncSetup ?? "—"}</KV>
      <KV k="storage">
        {v.storage ? `${v.storage.type} · ${v.storage.remote}` : "—"}
      </KV>
      <KV k="branch">{v.branch ?? "—"}</KV>
      <KV k="onSwitch">{v.onSwitch ?? "—"}</KV>
      <KV k="automatic">{v.automatic ? "yes" : "no"}</KV>
      <KV k="last backup">
        {v.lastBackup ? new Date(v.lastBackup).toLocaleString() : "—"}
      </KV>
      <div className="pt-1">
        <div className="mb-1 text-xs text-muted">included paths</div>
        <Chips items={v.include ?? []} />
      </div>
      {v.health && (
        <div className="space-y-1.5 border-t border-slate-200 pt-2 dark:border-slate-700">
          <div className="flex items-center gap-2 text-sm">
            <Dot
              className={
                v.health.verdict === "pass"
                  ? "bg-emerald-500"
                  : v.health.verdict === "warn"
                    ? "bg-amber-500"
                    : v.health.verdict === "fail"
                      ? "bg-red-500"
                      : "bg-slate-500"
              }
            />
            <span className="font-medium">health: {v.health.verdict}</span>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">
            <KV k="snapshot commits">{v.health.localCommits ?? "—"}</KV>
            <KV k="last snapshot">
              {v.health.lastSnapshotAgeDays == null
                ? "no snapshots yet"
                : `${v.health.lastSnapshotAgeDays}d old`}
            </KV>
            <KV k="include coverage">
              {v.health.includeHasImprovements ? "ok" : "MISSING improvements/"}
            </KV>
            <KV k="doctor as of">
              {v.health.doctorAsOf
                ? new Date(v.health.doctorAsOf).toLocaleString()
                : "no report"}
            </KV>
          </div>
          <p className="text-[11px] leading-relaxed text-muted">
            {v.health.reason}
          </p>
          {v.health.suggestedAction && (
            <p className="text-[11px] text-muted">
              action: {v.health.suggestedAction}
            </p>
          )}
          <p className="text-[11px] leading-relaxed text-muted">
            {v.health.remoteNote}
          </p>
        </div>
      )}
      {v.healthNote && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400">
          {v.healthNote}
        </p>
      )}
    </div>
  );
}

function LoopPolicePanel({ v }: { v: VisLoopPolice }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-sm">
        <Dot className={v.enabled ? "bg-emerald-500" : "bg-slate-500"} />
        {v.enabled ? "enabled (package: pi-loop-police)" : "not enabled"}
      </div>
      {v.thresholds && (
        <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">
          {Object.entries(v.thresholds).map(([k, val]) => (
            <KV key={k} k={k.replace(/_/g, " ").toLowerCase()}>
              {String(val)}
            </KV>
          ))}
        </div>
      )}
      {v.detections && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={
                v.detections.count > 0
                  ? "font-semibold text-amber-600 dark:text-amber-400"
                  : "text-muted"
              }
            >
              {v.detections.count} loop detection
              {v.detections.count === 1 ? "" : "s"}
            </span>
            {Object.entries(v.detections.byEvent ?? {}).map(([ev, n]) => (
              <span key={ev} className="text-muted">
                {ev} ×{n}
              </span>
            ))}
          </div>
          {(v.detections.recent ?? []).map((d, i) => (
            <div
              key={i}
              className="rounded border border-amber-200 bg-amber-50/60 p-2 text-xs dark:border-amber-900/60 dark:bg-amber-950/20"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-medium">{d.event}</span>
                {d.timestamp && (
                  <span className="whitespace-nowrap text-muted">
                    {new Date(d.timestamp).toLocaleString()}
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted">
                {typeof d.consecutiveLoops === "number" &&
                  d.consecutiveLoops > 1 && (
                    <span>×{d.consecutiveLoops} consecutive</span>
                  )}
                {d.model?.name ? <span>{d.model.name}</span> : null}
                {d.sessionId ? (
                  <span className="truncate font-mono" title={d.sessionId}>
                    session {String(d.sessionId).slice(0, 8)}
                  </span>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-muted">{v.note}</p>
    </div>
  );
}

function RagStorePanel({ v }: { v: VisRagStore }) {
  if (!v.available)
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-sm">
          <Dot className="bg-slate-500" />
          store unavailable
        </div>
        <p className="text-[11px] leading-relaxed text-muted">{v.note}</p>
      </div>
    );
  const violations = v.violations ?? {
    transient: 0,
    choice: 0,
    date: 0,
    entity: 0,
  };
  const flaggedTotal =
    violations.transient +
    violations.choice +
    violations.date +
    violations.entity;
  const clean = flaggedTotal === 0;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-sm">
        <Dot className={clean ? "bg-emerald-500" : "bg-amber-500"} />
        {v.count} memories ·{" "}
        {clean
          ? "no rule violations"
          : `${flaggedTotal} rule violation${flaggedTotal === 1 ? "" : "s"}`}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">
        {Object.entries(violations).map(([k, val]) => (
          <KV key={k} k={k}>
            {val}
          </KV>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-0.5">
        <KV k="doc-dup candidates">
          {v.docDups && v.docDups.count < 0 ? "n/a" : (v.docDups?.count ?? 0)}
        </KV>
        <KV k="duplicate clusters">{v.clusters?.count ?? 0}</KV>
      </div>
      {flaggedTotal > 0 && v.flagged && (
        <div className="max-h-40 space-y-1 overflow-y-auto rounded border border-amber-200 bg-amber-50/60 p-2 text-[11px] dark:border-amber-900/60 dark:bg-amber-950/20">
          {Object.entries(v.flagged).map(([kind, items]) =>
            items && items.length > 0 ? (
              <div key={kind}>
                <div className="font-semibold uppercase">{kind}</div>
                {items.map((t, i) => (
                  <div key={i} className="truncate" title={t}>
                    {t}
                  </div>
                ))}
              </div>
            ) : null,
          )}
        </div>
      )}
      {(v.clusters?.samples ?? []).length > 0 && (
        <div className="space-y-1">
          {(v.clusters?.samples ?? []).map((c, i) => (
            <div
              key={i}
              className="rounded border border-red-200 bg-red-50/60 p-2 text-xs dark:border-red-900/60 dark:bg-red-950/20"
            >
              <span className="font-mono">keep {c.keep}</span>
              {(c.drop ?? []).length > 0 && (
                <span className="text-muted">
                  , drop {(c.drop ?? []).join(", ")}
                </span>
              )}
            </div>
          ))}
          <p className="text-[11px] text-muted">
            run /rag-recall consolidate to merge
          </p>
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-muted">
        Live audit (same code as /rag-recall audit) · report-only — remediate
        with /rag-recall consolidate or by deleting rows.
      </p>
    </div>
  );
}

function ComparisonsPanel({ v }: { v: VisComparisons }) {
  if (v.count === 0)
    return <p className="text-sm text-muted">No comparison runs recorded.</p>;
  return (
    <div className="space-y-2">
      <div className="text-xs text-muted">{v.count} total</div>
      {v.recent.map((c) => (
        <div
          key={c.file}
          className="rounded border border-slate-200 p-2 text-xs dark:border-slate-700"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="truncate font-mono" title={c.file}>
              {c.file}
            </span>
            <span className="whitespace-nowrap text-muted">
              {new Date(c.mtime).toLocaleDateString()}
            </span>
          </div>
          {c.models && c.models.length > 0 && (
            <div className="mt-1">
              <Chips items={c.models.map((m) => m.split("/").slice(-1)[0])} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function OffloadStatusBadge({ status }: { status: string | null }) {
  if (!status) return null;
  const ok = status === "ok";
  const local = status === "local-fallback";
  const cls = ok
    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
    : local
      ? "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-300"
      : "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300";
  return (
    <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${cls}`}>
      {status}
    </span>
  );
}

function OffloadsPanel({ v }: { v: VisOffloads }) {
  if (v.count === 0)
    return (
      <p className="text-sm text-muted">
        No offload calls recorded. Win-tower offloads (or local fallbacks)
        appear here as they run.
      </p>
    );
  return (
    <div className="space-y-2">
      <div className="text-xs text-muted">
        {v.count} total · win-tower when up, else host-session fallback
      </div>
      {v.recent.map((o, i) => (
        <div
          key={`${o.ts}-${i}`}
          className="rounded border border-slate-200 p-2 text-xs dark:border-slate-700"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <span className="font-medium">{o.role ?? "?"}</span>
              <OffloadStatusBadge status={o.status} />
            </span>
            <span className="whitespace-nowrap text-muted">
              {o.ts ? new Date(o.ts).toLocaleString() : ""}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-muted">
            <span>
              target: {o.target ?? "?"}
              {o.model ? ` · ${String(o.model).split("/").slice(-1)[0]}` : ""}
            </span>
            {o.elapsed_s != null && <span>{o.elapsed_s}s</span>}
            {o.tok_per_s != null && <span>{o.tok_per_s} tok/s</span>}
            {o.attempts != null && o.attempts > 1 && (
              <span>{o.attempts} attempts</span>
            )}
          </div>
          {o.reason && (
            <p className="mt-1 text-[11px] text-muted">{o.reason}</p>
          )}
        </div>
      ))}
    </div>
  );
}

function GuardAuditPanel({ v }: { v: VisGuardAudit }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3 text-xs text-muted">
        <span>
          {v.autoApproved} auto-approved · {v.blockedByNever} blocked by never
        </span>
        <span>
          policy:{" "}
          {v.policy
            ? `${v.policy.autoApproveRules} auto-approve · ${v.policy.neverRules} never rules`
            : "no policy file"}{" "}
          (no match = prompt)
        </span>
      </div>
      {v.recent.length === 0 ? (
        <p className="text-[11px] leading-relaxed text-muted">
          No auto-approvals recorded. Confirm-gate commands (dd if=, shred, git
          reset --hard, ...) always prompt. A rule in{" "}
          <code className="break-all font-mono">guard-approve-policy.json</code>{" "}
          may pre-approve a specific command shape; every such decision is
          appended to the audit log with the rule + its stated reason and shown
          here and as a chat toast.
        </p>
      ) : (
        v.recent.map((e, i) => (
          <div
            key={`${e.ts}-${i}`}
            className="rounded border border-slate-200 p-2 text-xs dark:border-slate-700"
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className={
                  e.action === "auto_approved"
                    ? "rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
                    : "rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300"
                }
              >
                {e.action === "auto_approved"
                  ? "auto-approved"
                  : "blocked by never"}
              </span>
              <span className="whitespace-nowrap text-muted">
                {new Date(e.ts).toLocaleString()}
              </span>
            </div>
            <div
              className="mt-1 truncate font-mono text-[11px]"
              title={e.command}
            >
              {e.command}
            </div>
            <div className="mt-1 text-[11px] leading-relaxed text-muted">
              gate: {e.gate}
              {e.rule ? ` · rule: ${e.rule}` : ""}
              {e.reason ? ` — ${e.reason}` : ""}
              {e.neverRule ? ` · never: ${e.neverRule}` : ""}
            </div>
          </div>
        ))
      )}
    </div>
  );
}

/** Total tooling items across all categories (the manifest's `tooling` is a categorized object). */
function toolingTotal(t: CapTooling | undefined | null): number {
  if (!t) return 0;
  return (
    (t.extensions?.length ?? 0) +
    (t.npmPackages?.length ?? 0) +
    (t.mcpServers?.length ?? 0) +
    (t.skills?.length ?? 0) +
    (t.agents?.length ?? 0) +
    (t.policies?.length ?? 0)
  );
}

/** Tooling inventory (extensions, npm packages, MCP servers, skills, agents, policies) — from the manifest. */
function ToolingPanel({ tooling }: { tooling: CapTooling }) {
  const sections: {
    label: string;
    items: { name: string; sub?: string; present?: boolean }[];
  }[] = [
    {
      label: "Extensions",
      items: (tooling.extensions ?? []).map((e) => ({
        name: e.name,
        sub: e.kind ?? "extension",
      })),
    },
    {
      label: "npm packages",
      items: (tooling.npmPackages ?? []).map((p) => ({
        name: p.name,
        sub: p.version,
      })),
    },
    {
      label: "MCP servers",
      items: (tooling.mcpServers ?? []).map((m) => ({
        name: m.name,
        sub: m.description || m.command,
      })),
    },
    {
      label: "Skills",
      items: (tooling.skills ?? []).map((s) => ({
        name: s.name,
        sub: s.hasSkillMd ? "has SKILL.md" : undefined,
      })),
    },
    {
      label: "Agents",
      items: (tooling.agents ?? []).map((a) => ({ name: a.name })),
    },
    {
      label: "Policies",
      items: (tooling.policies ?? []).map((p) => ({
        name: p.name,
        sub: p.path,
        present: p.present,
      })),
    },
  ];
  if (toolingTotal(tooling) === 0)
    return <p className="text-sm text-muted">No tooling reported.</p>;
  return (
    <div className="space-y-3">
      {sections
        .filter((s) => s.items.length > 0)
        .map((s) => (
          <div key={s.label}>
            <div className="mb-1 text-xs font-semibold text-muted">
              {s.label} · {s.items.length}
            </div>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {s.items.map((it) => (
                <div
                  key={it.name + "|" + (it.sub ?? "")}
                  className="flex items-start gap-2 rounded border border-slate-200 p-1.5 text-xs dark:border-slate-700"
                >
                  <Dot
                    className={
                      it.present === false ? "bg-rose-400" : "bg-emerald-500"
                    }
                  />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{it.name}</div>
                    {it.sub ? (
                      <div
                        className="truncate text-[11px] text-muted"
                        title={it.sub}
                      >
                        {it.sub}
                      </div>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// manifest-driven rich renderer map (known panels → rich component)
// ---------------------------------------------------------------------------

const RICH: Record<string, (data: unknown) => React.ReactNode> = {
  lmstudio: (d) => <LmStudioPanel v={d as VisLmStudio} />,
  sessions: (d) => <SessionsPanel sessions={d as VisSession[]} />,
  bgTasks: (d) => <BgTasksPanel v={d as VisBgTasks} />,
  sync: (d) => <SyncPanel v={d as VisSync} />,
  loopPolice: (d) => <LoopPolicePanel v={d as VisLoopPolice} />,
  ragStore: (d) => <RagStorePanel v={d as VisRagStore} />,
  fileAudit: (d) => <FileAuditPanel v={d as VisFileAudit} />,
  trace: (d) => <TracePanel v={d as VisTrace} />,
  retention: (d) => <RetentionPanel v={d as VisRetention} />,
  guardAudit: (d) => <GuardAuditPanel v={d as VisGuardAudit} />,
  comparisons: (d) => <ComparisonsPanel v={d as VisComparisons} />,
  offloads: (d) => <OffloadsPanel v={d as VisOffloads} />,
};

function panelBadge(data: unknown): React.ReactNode {
  if (Array.isArray(data))
    return <span className="text-xs text-muted">{data.length}</span>;
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    if (typeof o.count === "number")
      return <span className="text-xs text-muted">{o.count}</span>;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// page
// ---------------------------------------------------------------------------

function FileAuditPanel({ v }: { v: VisFileAudit }) {
  if (!v.sessions?.length)
    return <p className="text-sm text-muted">No session transcripts found.</p>;
  return (
    <div className="space-y-3">
      <p className="text-[11px] text-muted">
        {v.sessionCount} of {v.totalScanned ?? "?"} recent sessions · changed
        files from edit/write/trash tool events · bash-driven changes only
        surface via git status
      </p>
      {v.sessions.map((s, i) => (
        <div
          key={i}
          className="space-y-1 border-t border-slate-200 pt-2 first:border-t-0 dark:border-slate-700"
        >
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono text-[11px]">{s.cwd}</span>
            <span className="text-muted">
              {s.startedAt ? new Date(s.startedAt).toLocaleDateString() : "?"} →{" "}
              {new Date(s.endedAt).toLocaleString()}
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            <Chips
              items={Object.entries(s.toolChanges ?? {})
                .filter(([, n]) => (n ?? 0) > 0)
                .map(([t, n]) => `${t} ${n}`)}
            />
            {s.truncated && <Chips items={["truncated"]} />}
          </div>
          {(s.files ?? []).slice(0, 8).map((f) => (
            <div
              key={f.path}
              className="flex justify-between gap-2 text-[11px]"
            >
              <span className="truncate font-mono text-muted">{f.path}</span>
              <span className="shrink-0 text-muted">×{f.count}</span>
            </div>
          ))}
          {s.totalFiles != null && s.totalFiles > (s.files?.length ?? 0) && (
            <p className="text-[11px] text-muted">
              +{s.totalFiles - (s.files?.length ?? 0)} more files
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

function fmtDur(ms?: number | null) {
  if (ms == null) return "…";
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
}

function TracePanel({ v }: { v: VisTrace }) {
  if (!v.sessions?.length)
    return <p className="text-sm text-muted">No session transcripts found.</p>;
  const focused = v.sessions.find((s) => s.focused) ?? v.sessions[0];
  return (
    <div className="space-y-3">
      <p className="text-[11px] text-muted">
        {v.sessionCount} of {v.totalScanned ?? "?"} recent sessions · tool
        timeline from session transcripts · focused session shows the last 100
        calls · error rows highlighted
      </p>
      <div className="space-y-1">
        {v.sessions.map((s, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={
                s.focused
                  ? "font-mono text-[11px] font-medium"
                  : "font-mono text-[11px] text-muted"
              }
            >
              {s.focused ? "▸ " : ""}
              {s.cwd}
            </span>
            <span className="text-muted">
              {new Date(s.endedAt).toLocaleString()}
            </span>
            <span className="text-muted">{s.totalCalls} calls</span>
            {s.errorCount > 0 ? (
              <span className="text-red-600 dark:text-red-400">
                {s.errorCount} errors
              </span>
            ) : (
              <span className="text-emerald-600 dark:text-emerald-400">
                no errors
              </span>
            )}
          </div>
        ))}
      </div>
      {focused?.timeline && (
        <div className="space-y-1 border-t border-slate-200 pt-2 dark:border-slate-700">
          <p className="text-[11px] font-medium text-muted">
            timeline — {focused.cwd} (last {focused.timeline.length} calls)
          </p>
          <div className="max-h-80 space-y-0.5 overflow-y-auto">
            {focused.timeline.map((e, i) => (
              <div
                key={i}
                className={
                  e.result === "error"
                    ? "flex items-baseline gap-2 rounded bg-red-50 px-1.5 py-0.5 text-[11px] dark:bg-red-950/40"
                    : "flex items-baseline gap-2 px-1.5 py-0.5 text-[11px]"
                }
              >
                <span className="shrink-0 font-mono text-muted">
                  {e.ts ? new Date(e.ts).toLocaleTimeString() : "?"}
                </span>
                <span
                  className={
                    e.result === "error"
                      ? "shrink-0 font-semibold text-red-700 dark:text-red-300"
                      : "shrink-0 font-medium"
                  }
                >
                  {e.name}
                </span>
                {e.args && (
                  <span className="truncate font-mono text-muted">
                    {e.args}
                  </span>
                )}
                <span className="ml-auto shrink-0 font-mono text-muted">
                  {fmtDur(e.durationMs)}
                </span>
                <span
                  className={
                    e.result === "error"
                      ? "shrink-0 font-semibold text-red-600 dark:text-red-400"
                      : e.result === "pending"
                        ? "shrink-0 text-amber-600 dark:text-amber-400"
                        : "shrink-0 text-emerald-600 dark:text-emerald-400"
                  }
                >
                  {e.result}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function RetentionPanel({ v }: { v: VisRetention }) {
  if (!v.totals)
    return (
      <p className="text-sm text-muted">
        {v.note ?? "retention data unavailable."}
      </p>
    );
  const mb = (b: number) => `${Math.round(b / 1048576)}MB`;
  const cand = (t: string) => v.tiers[t] ?? { count: 0, bytes: 0 };
  return (
    <div className="space-y-2">
      <p className="text-[11px] text-muted">
        {v.totals.files} sessions / {v.totals.mb.toFixed(0)}MB · window{" "}
        {v.windowDays}d · {v.active.note ?? `${v.active.count} active`}
      </p>
      <div className="grid grid-cols-3 gap-2 text-xs">
        {(["exempt-active", "exempt-owner", "exempt-window"] as const).map(
          (t) => (
            <div
              key={t}
              className="rounded border border-slate-200 p-1.5 dark:border-slate-700"
            >
              <div className="text-[10px] text-muted">
                {t.replace("exempt-", "").replace("-", " ")}
              </div>
              <div className="font-medium">
                {v.tiers[t]?.count ?? 0} · {mb(v.tiers[t]?.bytes ?? 0)}
              </div>
            </div>
          ),
        )}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {(["candidate-discardable", "candidate-review"] as const).map((t) => {
          const tier = cand(t);
          return (
            <div
              key={t}
              className="space-y-1 rounded border border-amber-200 p-1.5 dark:border-amber-900"
            >
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium">
                  {t === "candidate-discardable"
                    ? "discardable (scratch)"
                    : "review (main)"}
                </span>
                <span className="font-semibold">
                  {tier.count} · {mb(tier.bytes)}
                </span>
              </div>
              {(tier.files ?? []).slice(0, 5).map((f) => (
                <div
                  key={f.path}
                  className="flex justify-between gap-2 text-[10px]"
                >
                  <span className="truncate text-muted">
                    {f.ageDays.toFixed(0)}d · {f.cwd ?? "?"}
                  </span>
                  <span className="shrink-0 text-muted">
                    {f.sizeMB.toFixed(1)}MB
                  </span>
                </div>
              ))}
              {(tier.files?.length ?? 0) > 5 && (
                <p className="text-[10px] text-muted">
                  +{(tier.files?.length ?? 0) - 5} more (bin/session-retention)
                </p>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-[11px] text-muted">{v.removal}</p>
    </div>
  );
}

export function PiAgentDashboard() {
  const [auto, setAuto] = useState(true);
  const {
    capabilities,
    panels,
    bridge,
    lock,
    loading,
    error,
    updatedAt,
    refreshing,
    refresh,
  } = useCapabilities(auto, 5000);

  const lockHeld =
    lock && !lock.free && "fresh" in lock && (lock as { fresh: boolean }).fresh;

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">Pi Agent · Admin</h1>
          <p className="text-sm text-muted">
            Live harness state, driven by the bridge capabilities manifest
            (schema v{capabilities?.schemaVersion ?? "…"} ·{" "}
            {capabilities?.panels.length ?? "…"} panels ·{" "}
            {capabilities ? toolingTotal(capabilities.tooling) : "…"} tooling
            items).
          </p>
        </div>
        <div className="flex items-center gap-3 text-sm">
          {updatedAt && (
            <span className="text-muted">
              {refreshing
                ? "refreshing…"
                : `updated ${new Date(updatedAt).toLocaleTimeString()}`}
            </span>
          )}
          <label className="inline-flex cursor-pointer items-center gap-1.5">
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
            />
            auto
          </label>
          <button
            className="btn-secondary text-xs"
            onClick={() => void refresh()}
          >
            Refresh
          </button>
        </div>
      </header>

      {/* bridge + lock + capabilities status strip */}
      <div className="flex flex-wrap items-center gap-4 rounded-md border border-slate-200 bg-white p-3 text-sm dark:border-slate-700 dark:bg-slate-900">
        <span className="inline-flex items-center gap-1.5">
          <Dot className={bridge?.ok ? "bg-emerald-500" : "bg-red-500"} />
          bridge {bridge ? `${bridge.node} · pid ${bridge.pid}` : "—"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Dot className={lockHeld ? "bg-amber-400" : "bg-slate-400"} />
          lock {lockHeld ? "held" : "free"}
          {lockHeld && lock?.holder
            ? ` (${lock.holder.source}, ${lock.holder.heartbeatAgeSec}s)`
            : ""}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Dot className="bg-slate-400" />
          {bridge?.sessionCount ?? 0} session(s)
        </span>
        {bridge && (
          <span
            className="ml-auto max-w-[40%] truncate text-xs text-muted"
            title={bridge.cwd}
          >
            cwd: {bridge.cwd}
          </span>
        )}
      </div>

      {error && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
          {error}
        </div>
      )}

      {loading && !error && (
        <p className="text-sm text-muted">Loading harness state…</p>
      )}

      {capabilities && (
        <>
          {/* Tooling — the harness's installed extensions + MCP servers (manifest) */}
          <Panel
            title="Tooling"
            badge={
              <span className="text-xs text-muted">
                {toolingTotal(capabilities.tooling)} items
              </span>
            }
          >
            <ToolingPanel tooling={capabilities.tooling} />
          </Panel>

          {/* Capability-driven panels: known → rich renderer, unknown → generic */}
          <div className="grid gap-5 lg:grid-cols-2">
            {capabilities.panels.map((p) => (
              <Panel
                key={p.id}
                title={p.title}
                badge={panelBadge(panels[p.id])}
              >
                {RICH[p.id] ? (
                  RICH[p.id](panels[p.id])
                ) : (
                  <GenericPanel
                    data={panels[p.id]}
                    emptyMessage={p.emptyMessage}
                  />
                )}
              </Panel>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
