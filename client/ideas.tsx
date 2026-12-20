/**
 * Pi Agent — idea scratch pad (full CRUD).
 *
 * A paragraph textarea for jotting down ideas / improvements for later review,
 * plus a list of what's been saved (newest first) with per-idea actions:
 * edit title/body, change status, and delete. Persisted via the `idea` Django
 * model (modules/pi_agent/server/models.py) — NOT a bridge-side file — so the
 * end goal (harness reads the pad, clarifies, converts to a work item) has a
 * stable, queryable home.
 *
 * Status flow: draft → (harness) clarifying → ready → (harness) converted.
 * `dismissed` is the "not doing this" exit. `converted` is normally set by
 * the harness in P4.8c; the select offers it anyway (honest CRUD).
 *
 * Styling follows home.tsx / dashboard.tsx (Tailwind + form/btn/text-muted).
 */
import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { pi } from "./api";
import type { Idea } from "./types";

const STATUSES = [
  "draft",
  "clarifying",
  "ready",
  "converted",
  "dismissed",
] as const;

const STATUS_LABEL: Record<string, string> = {
  draft: "draft",
  clarifying: "clarifying",
  ready: "ready",
  converted: "→ work item",
  dismissed: "dismissed",
};

function fmtWhen(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : "—";
}

export function PiAgentIdeas() {
  const [ideas, setIdeas] = useState<Idea[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  // compose state
  const [body, setBody] = useState("");
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const rows = await pi.ideas();
      setIdeas(rows);
      setListError(null);
    } catch (e) {
      setListError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const canSave = body.trim().length > 0 && !saving;

  async function onSave() {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      await pi.createIdea(body, title.trim() || undefined);
      setBody("");
      setTitle("");
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2000);
      await refresh();
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function onDelete(id: number) {
    if (!window.confirm("Delete this idea?")) return;
    try {
      await pi.deleteIdea(id);
      await refresh();
    } catch (e) {
      setListError((e as Error).message);
    }
  }

  async function onStatusChange(id: number, status: string) {
    // Optimistic: update local state, roll back on failure.
    setIdeas((rows) =>
      rows ? rows.map((r) => (r.idea_id === id ? { ...r, status } : r)) : rows,
    );
    try {
      await pi.updateIdea(id, { status });
      await refresh();
    } catch (e) {
      setListError((e as Error).message);
      await refresh();
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Pi Agent · Ideas</h1>
        <p className="text-sm text-muted">
          Jot down ideas and improvements to pick up later. Saved to the
          database, not the session — they survive restarts and sync.
        </p>
      </header>

      {/* compose */}
      <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <label className="mb-1 block text-sm font-medium">
          Title <span className="font-normal text-muted">(optional)</span>
        </label>
        <input
          className="form mb-3 w-full"
          type="text"
          placeholder="Short name for the idea"
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
        />

        <label className="mb-1 block text-sm font-medium">Idea</label>
        <textarea
          className="form min-h-[120px] w-full resize-y"
          placeholder="Describe the idea or improvement you want to remember…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />

        <div className="mt-3 flex items-center gap-3">
          <button
            className="btn-primary text-sm"
            disabled={!canSave}
            onClick={() => void onSave()}
          >
            {saving ? "Saving…" : "Save idea"}
          </button>
          {savedFlash && (
            <span className="text-sm text-emerald-600 dark:text-emerald-400">
              saved
            </span>
          )}
          {saveError && (
            <span className="text-sm text-red-600 dark:text-red-400">
              {saveError}
            </span>
          )}
        </div>
      </section>

      {/* list */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">
          Saved ideas
          {ideas ? (
            <span className="ml-1 text-muted">({ideas.length})</span>
          ) : null}
        </h2>

        {listError && (
          <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
            {listError}
          </div>
        )}

        {!ideas && !listError && (
          <p className="text-sm text-muted">Loading ideas…</p>
        )}

        {ideas && ideas.length === 0 && (
          <p className="text-sm text-muted">
            No ideas saved yet — write one above.
          </p>
        )}

        {ideas &&
          ideas.map((i) => (
            <IdeaCard
              key={i.idea_id}
              idea={i}
              onDeleted={onDelete}
              onSaved={refresh}
              onStatusChange={onStatusChange}
            />
          ))}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Per-idea card with edit / status / delete actions
// ---------------------------------------------------------------------------

function IdeaCard({
  idea,
  onDeleted,
  onSaved,
  onStatusChange,
}: {
  idea: Idea;
  onDeleted: (id: number) => void;
  onSaved: () => Promise<void>;
  onStatusChange: (id: number, status: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(idea.title);
  const [editBody, setEditBody] = useState(idea.body);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const navigate = useNavigate();

  async function startWorkflow(id: number) {
    if (busy) return;
    setBusy(true);
    setErr(null);
    try {
      await pi.enqueueWorkflowItem(id);
      // Open the idea page so the user sees its workflow state.
      navigate(`/pi-agent/ideas/${id}`);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  function startEdit() {
    setEditTitle(idea.title);
    setEditBody(idea.body);
    setErr(null);
    setEditing(true);
  }

  async function saveEdit() {
    if (busy) return;
    if (!editBody.trim()) {
      setErr("body must not be empty");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await pi.updateIdea(idea.idea_id, {
        title: editTitle.trim(),
        body: editBody,
      });
      setEditing(false);
      await onSaved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
      <div className="mb-2 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          {idea.title && (
            <h3 className="truncate font-semibold">{idea.title}</h3>
          )}
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>{idea.source}</span>
            <span>created {fmtWhen(idea.created_at)}</span>
            {idea.work_item && (
              <span className="rounded bg-sky-100 px-1.5 py-0.5 text-sky-700 dark:bg-sky-900 dark:text-sky-300">
                work item: {idea.work_item}
              </span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Link
            to={`/pi-agent/ideas/${idea.idea_id}`}
            className="hyperlink text-xs"
          >
            Open →
          </Link>
          {idea.status === "draft" && (
            <button
              className="btn-secondary text-xs"
              disabled={busy}
              onClick={() => void startWorkflow(idea.idea_id)}
            >
              Start workflow
            </button>
          )}
          <select
            className="form text-xs"
            value={idea.status}
            title="Status"
            onChange={(e) => onStatusChange(idea.idea_id, e.target.value)}
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s] ?? s}
              </option>
            ))}
          </select>
          {editing ? (
            <>
              <button
                className="btn-primary text-xs"
                disabled={busy}
                onClick={() => void saveEdit()}
              >
                {busy ? "Saving…" : "Save"}
              </button>
              <button
                className="btn-secondary text-xs"
                disabled={busy}
                onClick={() => setEditing(false)}
              >
                Cancel
              </button>
            </>
          ) : (
            <button className="btn-secondary text-xs" onClick={startEdit}>
              Edit
            </button>
          )}
          <button
            className="btn-secondary text-xs text-red-600 dark:text-red-400"
            onClick={() => onDeleted(idea.idea_id)}
          >
            Delete
          </button>
        </div>
      </div>

      {editing ? (
        <div className="space-y-2">
          <input
            className="form w-full"
            type="text"
            placeholder="Title (optional)"
            value={editTitle}
            maxLength={200}
            onChange={(e) => setEditTitle(e.target.value)}
          />
          <textarea
            className="form min-h-[100px] w-full resize-y"
            value={editBody}
            onChange={(e) => setEditBody(e.target.value)}
          />
          {err && (
            <p className="text-sm text-red-600 dark:text-red-400">{err}</p>
          )}
        </div>
      ) : (
        <p className="whitespace-pre-wrap text-sm leading-relaxed">
          {idea.body}
        </p>
      )}

      {idea.updated_at && idea.updated_at !== idea.created_at && (
        <p className="mt-2 text-xs text-muted">
          last updated {fmtWhen(idea.updated_at)}
        </p>
      )}
    </article>
  );
}
