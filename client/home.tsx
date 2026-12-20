import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { pi } from "./api";
import type { Health, Session } from "./types";

const statusTone: Record<string, string> = {
  ready: "bg-emerald-500",
  idle: "bg-slate-400",
  starting: "bg-amber-400 animate-pulse",
  terminated: "bg-slate-600",
  error: "bg-red-500",
};

export function PiAgentHome() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const refresh = useCallback(async () => {
    try {
      const [s, h] = await Promise.all([pi.sessions(), pi.health()]);
      setSessions(s);
      setHealth(h);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 5000);
    return () => clearInterval(t);
  }, [refresh]);

  // P4.7 — session resume: the most recently created session is the one to
  // "continue" (the bridge doesn't track lastActivity; createdAt is the proxy).
  const lastSession = sessions.length
    ? [...sessions].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0]
    : null;

  async function create() {
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      const r = await pi.createSession({ name: name.trim() });
      setName("");
      navigate(`/pi-agent/chat/${r.session.id}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(s: Session) {
    if (!window.confirm(`End and remove session "${s.name}"?`)) return;
    try {
      await pi.deleteSession(s.id);
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function onExport(s: Session) {
    try {
      await pi.exportSession(s.id, `pi-session-${s.name}.html`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function rename(s: Session) {
    const name = window.prompt(`Rename session “${s.name}” to:`, s.name);
    if (!name || name === s.name) return;
    try {
      await pi.command(s.id, "set_session_name", { name });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const lockBusy = health && !health.lock.free && health.lock.fresh;

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <header className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold">Pi Agent</h1>
          <p className="text-sm text-muted">
            Sessions of the local <code>pi</code> agent harness (LM Studio
            backend). API base: <code>{pi.base}</code>
          </p>
        </div>
        <Link
          to="/pi-agent/admin"
          className="btn-secondary whitespace-nowrap text-sm"
          title="Live harness-state dashboard"
        >
          Admin →
        </Link>
      </header>

      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="inline-flex items-center gap-1.5">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              health ? "bg-emerald-500" : "bg-red-500"
            }`}
          />
          bridge {health ? "up" : "unreachable"}
          {health ? ` · ${health.sessions} session(s)` : ""}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className={`h-2.5 w-2.5 rounded-full ${
              lockBusy ? "bg-amber-400" : "bg-slate-400"
            }`}
          />
          LM Studio lock {lockBusy ? "held" : "free"}
          {lockBusy && health?.lock.holder
            ? ` (${health.lock.holder.source}, ${health.lock.holder.heartbeatAgeSec}s)`
            : ""}
        </span>
      </div>

      {error && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
          {error}
        </div>
      )}

      <div className="flex gap-2">
        <input
          className="form-input w-full text-sm"
          placeholder="New session name (e.g. research-weather)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && create()}
        />
        <button
          className="btn-primary whitespace-nowrap"
          onClick={create}
          disabled={busy}
        >
          {busy ? "Starting…" : "New session"}
        </button>
      </div>

      {/* P4.7 — resume the most recent session in one click */}
      {lastSession && (
        <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50/60 p-2 dark:border-emerald-800 dark:bg-emerald-950/40">
          <button
            className="btn-primary whitespace-nowrap"
            onClick={() => navigate(`/pi-agent/chat/${lastSession.id}`)}
            title={`Continue "${lastSession.name}"`}
          >
            ▶ Continue “{lastSession.name}”
          </button>
          <span className="text-xs text-muted">
            most recent session ·{" "}
            {new Date(lastSession.createdAt).toLocaleString()}
          </span>
        </div>
      )}

      <div className="space-y-2">
        {sessions.length === 0 && (
          <p className="text-sm text-muted">No active bridge sessions.</p>
        )}
        {sessions.map((s) => (
          <div
            key={s.id}
            className="flex items-center gap-3 rounded-md border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-slate-900"
          >
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${statusTone[s.status] ?? "bg-slate-400"}`}
              title={s.status}
            />
            <div className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <Link
                  to={`/pi-agent/chat/${s.id}`}
                  className="hyperlink font-medium"
                >
                  {s.name}
                </Link>
                {/* P4.4: pending-approvals badge (from bridge uiPending) */}
                {s.uiPending && s.uiPending.length > 0 && (
                  <span
                    className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-900/60 dark:text-amber-200"
                    title={`${s.uiPending.length} pending approval(s) — open the session to answer`}
                  >
                    ⚠ {s.uiPending.length}
                  </span>
                )}
              </span>
              <div className="truncate text-xs text-muted">
                {s.cwd}
                {s.model ? ` · ${s.model}` : ""}
                {s.lastError ? ` · ⚠ ${s.lastError.slice(0, 120)}` : ""}
              </div>
            </div>
            <span className="whitespace-nowrap text-xs text-muted">
              {new Date(s.createdAt).toLocaleString()}
            </span>
            <button
              className="btn-secondary px-2 text-xs"
              onClick={() => void rename(s)}
              title="Rename session"
            >
              ✎
            </button>
            <button
              className="btn-secondary text-xs"
              onClick={() => void onExport(s)}
              title="Download this session as an HTML file"
            >
              Export
            </button>
            <button
              className="btn-secondary text-xs"
              onClick={() => remove(s)}
              title="End and remove"
            >
              Remove
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
