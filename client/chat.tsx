import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { pi } from "./api";
import { effectFromUiRequest } from "./ui-events";
import type { ToastKind } from "./ui-events";
import type {
  Block,
  HistoryEntry,
  ModelInfo,
  Session,
  UIRequest,
} from "./types";

/* ---------- rendering ---------- */

function BlockView({ b }: { b: Block }) {
  const [open, setOpen] = useState(true);
  if (b.type === "thinking") {
    return (
      <details
        className="mb-2 rounded-md border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs dark:border-amber-900 dark:bg-amber-950/40"
        open={open}
        onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}
      >
        <summary className="cursor-pointer select-none font-medium text-amber-700 dark:text-amber-400">
          thinking
        </summary>
        <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap font-sans text-amber-800/90 dark:text-amber-300/90">
          {b.text ?? ""}
        </pre>
      </details>
    );
  }
  if (b.type === "toolCall") {
    const args =
      typeof b.arguments === "string"
        ? b.arguments
        : b.arguments
          ? JSON.stringify(b.arguments, null, 2)
          : "";
    return (
      <div className="mb-2 rounded-md border border-slate-300 bg-slate-50 px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-800/60">
        <div className="font-mono font-semibold text-slate-700 dark:text-slate-200">
          🔧 {b.name}
        </div>
        {args ? (
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-slate-600 dark:text-slate-400">
            {args}
          </pre>
        ) : null}
      </div>
    );
  }
  return (
    <div className="mb-2 whitespace-pre-wrap text-sm leading-relaxed">
      {b.text}
    </div>
  );
}

function EntryView({ e }: { e: HistoryEntry }) {
  if (e.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] rounded-lg bg-blue-600 px-3 py-2 text-sm text-white">
          <pre className="whitespace-pre-wrap font-sans">{e.text}</pre>
        </div>
      </div>
    );
  }
  if (e.role === "toolResult") {
    const text = e.text ?? "";
    return (
      <div
        className={`my-1 max-w-[90%] rounded-md border px-3 py-2 text-xs ${
          e.isError
            ? "border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950/50 dark:text-red-300"
            : "border-emerald-300 bg-emerald-50/70 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300"
        }`}
      >
        <span className="font-mono font-semibold">
          {e.isError ? "✗ " : "✓ "}
          {e.name ?? "tool"}
        </span>{" "}
        <details>
          <summary className="cursor-pointer select-none text-muted">
            result ({text.length} chars)
          </summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap font-mono text-[11px]">
            {text || "(empty)"}
          </pre>
        </details>
      </div>
    );
  }
  // assistant
  const blocks = e.blocks?.length
    ? e.blocks
    : e.text
      ? [{ type: "text" as const, text: e.text }]
      : [];
  return (
    <div className="rounded-lg bg-white px-3 py-2 ring-1 ring-slate-200 dark:bg-slate-900 dark:ring-slate-700">
      {blocks.length === 0 && <span className="text-xs text-muted">…</span>}
      {blocks.map((b, i) => (
        <BlockView key={i} b={b} />
      ))}
    </div>
  );
}

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

function GuardDialog({
  req,
  onAnswer,
  busy,
}: {
  req: UIRequest;
  onAnswer: (a: Record<string, unknown>) => void;
  busy: boolean;
}) {
  const p = req.params ?? {};
  const title = req.title ?? (p.title as string) ?? "Approval required";
  const message = req.message ?? (p.message as string) ?? "";
  const rawArgs = req.args !== undefined ? req.args : p.args;
  const command =
    req.command ??
    (p.command as string) ??
    (rawArgs !== undefined && rawArgs !== null
      ? typeof rawArgs === "string"
        ? rawArgs
        : JSON.stringify(rawArgs)
      : "");
  const options = Array.isArray(req.options)
    ? req.options
    : Array.isArray(p.options)
      ? (p.options as { label?: string; value?: unknown }[])
      : null;
  const method = req.method ?? "confirm";
  /* P4.4: input/editor dialogs need a text answer ({id, value}) + cancel,
     not Approve/Decline */
  const isText = method === "input" || method === "editor";
  const [draft, setDraft] = useState(
    typeof p.value === "string" ? p.value : "",
  );
  const submitText = () => onAnswer({ id: req.id, value: draft });
  return (
    <div className="my-2 rounded-lg border-2 border-amber-400 bg-amber-50 p-3 dark:border-amber-600 dark:bg-amber-950/50">
      <div className="mb-1 text-sm font-semibold text-amber-900 dark:text-amber-200">
        ⚠ Guard approval required
      </div>
      <div className="text-sm text-amber-900 dark:text-amber-100">{title}</div>
      {message && (
        <div className="mt-1 text-xs text-amber-800 dark:text-amber-300">
          {message}
        </div>
      )}
      {command && (
        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-amber-100 p-2 font-mono text-[11px] dark:bg-amber-900/60">
          {command}
        </pre>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {isText ? (
          <>
            {method === "editor" ? (
              <textarea
                className="form-input min-h-[3.5rem] flex-1 text-xs"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={(p.placeholder as string) ?? ""}
              />
            ) : (
              <input
                className="form-input flex-1 text-xs"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submitText();
                }}
                placeholder={(p.placeholder as string) ?? ""}
              />
            )}
            <button
              className="btn-primary text-xs"
              disabled={busy}
              onClick={submitText}
            >
              Submit
            </button>
            <button
              className="btn-secondary text-xs"
              disabled={busy}
              onClick={() => onAnswer({ id: req.id, cancelled: true })}
            >
              Cancel
            </button>
          </>
        ) : options ? (
          options.map((o, i) => (
            <button
              key={i}
              className="btn-secondary text-xs"
              disabled={busy}
              onClick={() => onAnswer({ id: req.id, value: o.value })}
            >
              {o.label ?? JSON.stringify(o.value)}
            </button>
          ))
        ) : (
          <>
            <button
              className="btn-primary text-xs"
              disabled={busy}
              onClick={() => onAnswer({ id: req.id, confirmed: true })}
            >
              Approve
            </button>
            <button
              className="btn-secondary text-xs"
              disabled={busy}
              onClick={() => onAnswer({ id: req.id, confirmed: false })}
            >
              Decline
            </button>
          </>
        )}
      </div>
    </div>
  );
}

/* ---------- main ---------- */

export function PiAgentChat() {
  const { sessionId = "" } = useParams();
  const [session, setSession] = useState<Session | null>(null);
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [dialogs, setDialogs] = useState<UIRequest[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [settled, setSettled] = useState(true);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [levels, setLevels] = useState<string[]>([]);
  const [busyAnswer, setBusyAnswer] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  /* P4.3: fire-and-forget UI events (notify/setStatus/setWidget/…) */
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [statusMap, setStatusMap] = useState<Record<string, string>>({});
  const [widgetLines, setWidgetLines] = useState<string[] | null>(null);
  const toastIdRef = useRef(0);
  const bottomRef = useRef<HTMLDivElement>(null);
  /* P4.4: approvals inbox — jump target for the header badge */
  const approvalsRef = useRef<HTMLDivElement>(null);

  function pushToast(t: { kind: ToastKind; message: string }) {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, ...t }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id));
    }, 6000);
  }
  const esRef = useRef<EventSource | null>(null);
  const sinceRef = useRef(0);

  /* initial load */
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [s, h] = await Promise.all([
          pi.session(sessionId),
          pi.history(sessionId),
        ]);
        if (!alive) return;
        setSession(s);
        setEntries(h.entries);
        setDialogs(s.uiPending ?? []);
        /* per-session UI event state resets with the session */
        setToasts([]);
        setStatusMap({});
        setWidgetLines(null);
        // "ready" means started and accepting prompts (not mid-generation).
        // Generation state is tracked live via SSE (agent_settled) + the send
        // flow; a concurrent in-flight prompt from another client is rejected
        // by the bridge with 423 anyway.
        setSettled(
          s.status === "ready" ||
            s.status === "idle" ||
            s.status === "terminated",
        );
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [sessionId]);

  /* pickers */
  const [curLevel, setCurLevel] = useState<string>("");
  useEffect(() => {
    void pi
      .models(sessionId)
      .then(setModels)
      .catch(() => {});
    void pi
      .thinkingLevels(sessionId)
      .then(setLevels)
      .catch(() => {});
    void pi
      .state(sessionId)
      .then((st) => setCurLevel(String(st.thinkingLevel ?? "")))
      .catch(() => {});
  }, [sessionId]);

  /* SSE live updates */
  useEffect(() => {
    const es = new EventSource(pi.eventsUrl(sessionId, sinceRef.current));
    esRef.current = es;

    const onMsg = (raw: string) => {
      let ev: {
        type?: string;
        message?: { role?: string; content?: unknown[] };
        assistantMessageEvent?: {
          type?: string;
          contentIndex?: number;
          delta?: string;
          content?: string;
          name?: string;
          id?: string;
          arguments?: unknown;
          partialJson?: string;
        };
        id?: number;
        method?: string;
        params?: unknown;
        status?: string;
      };
      try {
        ev = JSON.parse(raw);
      } catch {
        return;
      }
      if (typeof ev.id === "number")
        sinceRef.current = Math.max(sinceRef.current, ev.id);

      const ame = ev.assistantMessageEvent;
      const applyAme = (blocks: Block[], e: NonNullable<typeof ame>) => {
        const ci = e.contentIndex ?? 0;
        const typeOf = (t: string | undefined): Block["type"] =>
          t?.startsWith("thinking")
            ? "thinking"
            : t?.startsWith("toolcall")
              ? "toolCall"
              : "text";
        const btype = typeOf(e.type);
        if (ci >= blocks.length) blocks.length = ci + 1;
        let b = blocks[ci] ?? { type: btype };
        if (!blocks[ci]) blocks[ci] = b;
        b.type = btype;
        if (e.delta !== undefined) b.text = (b.text ?? "") + e.delta;
        if (e.type === "text_end" && e.content !== undefined)
          b.text = e.content;
        if (e.type === "thinking_end" && e.content !== undefined)
          b.text = e.content;
        if (btype === "toolCall") {
          if (e.name) b.name = e.name;
          if (e.id) b.toolCallId = e.id;
          if (e.arguments !== undefined) b.arguments = e.arguments;
        }
        blocks[ci] = { ...b };
      };
      const contentToBlocks = (content: unknown[]): Block[] => {
        const out: Block[] = [];
        for (const raw of content) {
          const c = raw as Record<string, unknown>;
          if (c?.type === "text")
            out.push({ type: "text", text: String(c.text ?? "") });
          else if (c?.type === "thinking")
            out.push({ type: "thinking", text: String(c.thinking ?? "") });
          else if (c?.type === "toolCall")
            out.push({
              type: "toolCall",
              toolCallId: String(c.id ?? ""),
              name: String(c.name ?? ""),
              arguments: c.arguments,
            });
        }
        return out;
      };
      const syncAssistant = (content: unknown[]) => {
        setEntries((prev) => {
          const idx = prev.length - 1;
          if (idx < 0 || prev[idx].role !== "assistant") return prev;
          return prev.map((e, i) =>
            i === idx ? { ...e, blocks: contentToBlocks(content) } : e,
          );
        });
      };
      const pushToolResult = (content: unknown) => {
        const text =
          typeof content === "string"
            ? content
            : Array.isArray(content)
              ? content
                  .map((b) =>
                    typeof b === "string"
                      ? b
                      : ((b as Record<string, unknown>)?.text ?? ""),
                  )
                  .join("")
              : "";
        setEntries((prev) => [...prev, { role: "toolResult", text }]);
      };

      switch (ev.type) {
        case "message_start": {
          if (ev.message?.role === "assistant") {
            setEntries((prev) => {
              const last = prev[prev.length - 1];
              if (last?.role === "assistant") return prev; // reuse open entry
              return [...prev, { role: "assistant", blocks: [] }];
            });
          } else if (ev.message?.role === "toolResult") {
            pushToolResult(ev.message.content);
          }
          break;
        }
        case "message_update": {
          if (!ame || !ame.type) break;
          setEntries((prev) => {
            const idx = prev.length - 1;
            if (idx < 0 || prev[idx].role !== "assistant") return prev;
            const blocks: Block[] = (prev[idx].blocks ?? []).map((b) => ({
              ...b,
            }));
            applyAme(blocks, ame);
            return prev.map((e, i) => (i === idx ? { ...e, blocks } : e));
          });
          break;
        }
        case "message_end": {
          if (ev.message?.role === "assistant") {
            syncAssistant(ev.message.content ?? []);
          } else if (ev.message?.role === "toolResult") {
            pushToolResult(ev.message.content);
          }
          break;
        }
        case "extension_ui_request": {
          const eff = effectFromUiRequest(ev);
          if (eff.kind === "dialog") {
            if (ev.id == null) break; // only answerable (dialog) requests surface
            const p = (ev.params ?? {}) as Record<string, unknown>;
            const raw = ev as unknown as Record<string, unknown>;
            const top = (k: string): unknown =>
              raw[k] !== undefined ? raw[k] : p[k];
            const r: UIRequest = {
              id: String(ev.id),
              method: ev.method ?? "confirm",
              params: p,
              title: (top("title") as string) ?? undefined,
              message: (top("message") as string) ?? undefined,
              command: (top("command") as string) ?? undefined,
              args: top("args"),
              options: Array.isArray(top("options"))
                ? (top("options") as UIRequest["options"])
                : undefined,
            };
            setDialogs((prev) =>
              prev.some((d) => d.id === r.id) ? prev : [...prev, r],
            );
            break;
          }
          /* fire-and-forget UI events (P4.3): toasts, status strip, title,
             widget, editor prefill — see ui-events.ts for the mapping */
          if (eff.kind === "toast") pushToast(eff.toast);
          else if (eff.kind === "status")
            setStatusMap((prev) => {
              const next = { ...prev };
              if (eff.text === null) delete next[eff.key];
              else next[eff.key] = eff.text;
              return next;
            });
          else if (eff.kind === "title") document.title = eff.title;
          else if (eff.kind === "widget") setWidgetLines(eff.lines);
          else if (eff.kind === "editorText") setInput(eff.text);
          break;
        }
        case "extension_ui_response": {
          if (ev.id != null)
            setDialogs((prev) => prev.filter((d) => d.id !== String(ev.id)));
          break;
        }
        case "agent_settled": {
          setSettled(true);
          break;
        }
        case "session_status": {
          if (ev.status)
            setSession((s) =>
              s ? { ...s, status: ev.status as Session["status"] } : s,
            );
          break;
        }
        default:
          break;
      }
    };

    es.onmessage = (m) => {
      if (m.data) onMsg(m.data);
    };
    es.onerror = () => {
      /* EventSource auto-reconnects; if the session died, surface it */
      setSettled(true);
    };
    return () => {
      es.close();
      esRef.current = null;
    };
  }, [sessionId]);

  /* autoscroll */
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [entries, dialogs]);

  async function send() {
    const msg = input.trim();
    if (!msg || !settled) return;
    setInput("");
    setEntries((prev) => [...prev, { role: "user", text: msg }]);
    setSettled(false);
    try {
      await pi.prompt(sessionId, msg);
      setError(null);
    } catch (e) {
      setSettled(true);
      setError((e as Error).message);
    }
  }

  async function answer(a: Record<string, unknown>) {
    setBusyAnswer(true);
    try {
      const reqId = a.id;
      await pi.ui(sessionId, a);
      setDialogs((prev) => prev.filter((d) => d.id !== reqId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyAnswer(false);
    }
  }

  async function runCommand(command: string, fields?: Record<string, unknown>) {
    try {
      const r = await pi.command(sessionId, command, fields);
      if (command === "set_model" && session) {
        setSession({
          ...session,
          model: `${fields?.provider}/${fields?.modelId}`,
        });
      }
      return r;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }

  async function onExport() {
    setExporting(true);
    try {
      await pi.exportSession(sessionId);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }

  /* P4.7: resume a stopped session (re-spawns pi with its conversation). */
  async function onResume() {
    if (!sessionId) return;
    setResuming(true);
    try {
      const r = await pi.resumeSession(sessionId);
      if (r.ok) {
        setError(null);
        const s = await pi.session(sessionId);
        setSession(s);
      } else {
        setError(r.error ?? "resume failed");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setResuming(false);
    }
  }

  async function saveName() {
    if (!session) return;
    const name = nameDraft.trim();
    if (!name || name === session.name) {
      setEditingName(false);
      return;
    }
    try {
      await pi.command(sessionId, "set_session_name", { name });
      setSession({ ...session, name });
      setEditingName(false);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="flex h-[calc(100vh-4rem)] flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2 dark:border-slate-700">
        <Link to="/pi-agent" className="hyperlink text-sm">
          ← sessions
        </Link>
        {editingName ? (
          <span className="inline-flex items-center gap-1">
            <input
              className="form-input w-48 text-sm"
              value={nameDraft}
              autoFocus
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void saveName();
                if (e.key === "Escape") setEditingName(false);
              }}
            />
            <button
              className="btn-secondary px-2 py-1 text-xs"
              onClick={() => void saveName()}
            >
              Save
            </button>
            <button
              className="btn-secondary px-2 py-1 text-xs"
              onClick={() => setEditingName(false)}
            >
              ✕
            </button>
          </span>
        ) : (
          <button
            className="hyperlink font-medium"
            title="Click to rename"
            onClick={() => {
              setNameDraft(session?.name ?? "");
              setEditingName(true);
            }}
          >
            {session?.name ?? "loading…"} ✎
          </button>
        )}
        {session && (
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${
              session.alive === false
                ? "bg-red-100 text-red-800 dark:bg-red-900/60 dark:text-red-200"
                : session.status === "ready" || session.status === "idle"
                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200"
                  : "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
            }`}
            title={
              session.alive === false
                ? "pi process stopped (crash/exit) — resume it to continue"
                : undefined
            }
          >
            {session.alive === false ? "stopped" : session.status}
          </span>
        )}
        {/* P4.4: approvals inbox badge — always visible while dialogs are pending */}
        {dialogs.length > 0 && (
          <button
            className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-900/60 dark:text-amber-200"
            title="Jump to pending approvals"
            onClick={() =>
              approvalsRef.current?.scrollIntoView({
                behavior: "smooth",
                block: "center",
              })
            }
          >
            ⚠ {dialogs.length} approval{dialogs.length > 1 ? "s" : ""} pending
          </button>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2 text-xs">
          <select
            className="form-input text-xs"
            value={session?.model ?? ""}
            onChange={(e) => {
              const m = models.find(
                (x) => `${x.provider}/${x.id}` === e.target.value,
              );
              if (m)
                void runCommand("set_model", {
                  provider: m.provider,
                  modelId: m.id,
                });
            }}
            title="Model (LM Studio)"
          >
            {models.map((m) => (
              <option
                key={`${m.provider}/${m.id}`}
                value={`${m.provider}/${m.id}`}
              >
                {m.name ?? m.id}
              </option>
            ))}
          </select>
          <select
            className="form-input text-xs"
            value={curLevel}
            onChange={(e) => {
              setCurLevel(e.target.value);
              void runCommand("set_thinking_level", { level: e.target.value });
            }}
            title="Thinking level"
          >
            {levels.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
          <button
            className="btn-secondary text-xs"
            disabled={!settled}
            onClick={() => void runCommand("compact")}
            title="Compact context"
          >
            Compact
          </button>
          <button
            className="btn-secondary text-xs"
            disabled={settled}
            onClick={() => void runCommand("abort")}
            title="Stop current turn"
          >
            Stop
          </button>
          <button
            className="btn-secondary text-xs"
            disabled={exporting}
            onClick={() => void onExport()}
            title="Download this session as an HTML file"
          >
            {exporting ? "Exporting…" : "Export"}
          </button>
          {session?.alive === false && (
            <button
              className="btn-primary text-xs"
              disabled={resuming}
              onClick={() => void onResume()}
              title="Re-spawn this session's pi process with its saved conversation"
            >
              {resuming ? "Resuming…" : "Resume"}
            </button>
          )}
        </div>
      </header>

      {Object.keys(statusMap).length > 0 && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-slate-200 bg-slate-50 px-4 py-1.5 dark:border-slate-700 dark:bg-slate-900/60">
          {Object.entries(statusMap).map(([k, v]) => (
            <span
              key={k}
              className="text-[11px] text-slate-700 dark:text-slate-300"
            >
              <span className="font-mono text-slate-400 dark:text-slate-500">
                {k}
              </span>{" "}
              {v}
            </span>
          ))}
        </div>
      )}

      <main className="flex-1 space-y-3 overflow-y-auto p-4">
        {error && (
          <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300">
            {error}
          </div>
        )}
        {entries.map((e, i) => (
          <EntryView key={i} e={e} />
        ))}
        {/* P4.4: approvals inbox — the pending-dialog queue (persists across
            navigation: refetched from session state on load, live via SSE) */}
        <div ref={approvalsRef}>
          {dialogs.length > 0 && (
            <div className="flex items-baseline gap-2 border-t border-amber-300/60 pt-2 dark:border-amber-700/50">
              <span className="text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-300">
                ⚠ Approvals ({dialogs.length})
              </span>
              <span className="text-[11px] text-muted">
                answering unblocks the agent
              </span>
            </div>
          )}
          {dialogs.map((d) => (
            <GuardDialog
              key={d.id}
              req={d}
              onAnswer={answer}
              busy={busyAnswer}
            />
          ))}
        </div>
        {!settled && dialogs.length === 0 && (
          <div className="text-xs text-muted">agent working…</div>
        )}
        <div ref={bottomRef} />
      </main>

      {widgetLines && widgetLines.length > 0 && (
        <div className="border-t border-slate-200 px-4 py-2 dark:border-slate-700">
          <pre className="whitespace-pre-wrap font-mono text-[11px] text-slate-600 dark:text-slate-300">
            {widgetLines.join("\n")}
          </pre>
        </div>
      )}

      <footer className="border-t border-slate-200 p-3 dark:border-slate-700">
        <div className="flex items-end gap-2">
          <textarea
            className="form-input min-h-[3rem] w-full text-sm"
            placeholder={
              settled
                ? "Message the agent… (Enter to send, Shift+Enter for newline)"
                : "Agent is working — waiting for it to settle…"
            }
            value={input}
            disabled={!settled}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
          />
          <button
            className="btn-primary"
            onClick={send}
            disabled={!settled || !input.trim()}
          >
            Send
          </button>
        </div>
        <div className="mt-1 text-right text-[11px] text-muted">
          {settled ? "ready" : "running"} · api {pi.base}
        </div>
      </footer>

      {/* P4.3: toast stack for fire-and-forget notify events */}
      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-80 flex-col items-end gap-2">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto flex w-full items-start gap-2 rounded-md border px-3 py-2 text-sm shadow-lg ${
              t.kind === "error"
                ? "border-red-300 bg-red-50 text-red-900 dark:border-red-800 dark:bg-red-950/90 dark:text-red-200"
                : t.kind === "warning"
                  ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/90 dark:text-amber-200"
                  : "border-blue-300 bg-blue-50 text-blue-900 dark:border-blue-800 dark:bg-blue-950/90 dark:text-blue-200"
            }`}
          >
            <span aria-hidden>
              {t.kind === "error" ? "⛔" : t.kind === "warning" ? "⚠️" : "ℹ️"}
            </span>
            <span className="flex-1 whitespace-pre-wrap break-words">
              {t.message}
            </span>
            <button
              className="shrink-0 opacity-60 hover:opacity-100"
              onClick={() =>
                setToasts((prev) => prev.filter((x) => x.id !== t.id))
              }
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
