/**
 * pi_agent client — GenericPanel (P1).
 *
 * A manifest-driven, GENERIC panel renderer: it displays any panel's data
 * (whatever the bridge returns for /api/panels/:id) without a custom
 * component. This is what makes the dashboard capability-driven — when the
 * bridge adds a new panel, the dashboard can render it here with no client
 * change. Known panels with a richer layout (LM Studio table, sessions with
 * links) still get dedicated renderers in dashboard.tsx; everything else
 * falls back to this.
 *
 * Handles the common data shapes: scalars, arrays of scalars (chips),
 * arrays of objects (count + first-N cards), and nested objects (KV).
 */
import type { ReactNode } from "react";

/** Render one value (scalar / array / object) compactly. */
export function renderValue(v: unknown): ReactNode {
  if (v === null || v === undefined)
    return <span className="text-muted">—</span>;
  if (typeof v === "boolean") return <span>{v ? "yes" : "no"}</span>;
  if (typeof v === "number")
    return <span className="font-mono text-xs">{String(v)}</span>;
  if (typeof v === "string")
    return <span className="font-mono text-xs break-all">{v}</span>;
  if (Array.isArray(v)) {
    if (v.length === 0) return <span className="text-muted">— (empty)</span>;
    // array of scalars → chips
    if (
      v.every(
        (x) =>
          x !== null &&
          (typeof x === "string" ||
            typeof x === "number" ||
            typeof x === "boolean"),
      )
    )
      return (
        <span className="flex flex-wrap gap-1">
          {v.slice(0, 12).map((it, i) => (
            <span
              key={i}
              className="rounded bg-slate-100 px-1.5 py-0.5 text-xs dark:bg-slate-800"
            >
              {String(it)}
            </span>
          ))}
          {v.length > 12 && (
            <span className="text-xs text-muted">+{v.length - 12} more</span>
          )}
        </span>
      );
    // array of objects → count + first 3
    return (
      <span className="space-y-1">
        <span className="text-xs text-muted">{v.length} item(s)</span>
        <span className="block space-y-1">
          {v.slice(0, 3).map((obj, i) => (
            <span
              key={i}
              className="block rounded border border-slate-200 p-1.5 text-xs dark:border-slate-700"
            >
              {renderObject(obj as Record<string, unknown>)}
            </span>
          ))}
          {v.length > 3 && (
            <span className="block text-[11px] text-muted">
              … {v.length - 3} more
            </span>
          )}
        </span>
      </span>
    );
  }
  if (typeof v === "object") return renderObject(v as Record<string, unknown>);
  return <span className="font-mono text-xs">{String(v)}</span>;
}

function renderObject(obj: Record<string, unknown>): ReactNode {
  const entries = Object.entries(obj).filter(
    ([, v]) => v !== null && v !== undefined,
  );
  if (entries.length === 0) return <span className="text-muted">(empty)</span>;
  return (
    <span className="space-y-0.5">
      {entries.slice(0, 6).map(([k, v]) => (
        <span key={k} className="flex justify-between gap-2 text-xs">
          <span className="shrink-0 text-muted">{k}</span>
          <span className="min-w-0 text-right">{renderValue(v)}</span>
        </span>
      ))}
      {entries.length > 6 && (
        <span className="text-[11px] text-muted">
          … {entries.length - 6} more
        </span>
      )}
    </span>
  );
}

/**
 * Generic panel body. Renders `data` (a panel's payload) with the generic
 * value renderer. `emptyMessage` (from the manifest) is shown when the data
 * is empty or carries an error.
 */
export function GenericPanel({
  data,
  emptyMessage,
}: {
  data: Record<string, unknown> | null | undefined;
  emptyMessage?: string;
}): ReactNode {
  if (data && typeof data === "object" && "error" in data) {
    return (
      <p className="text-sm text-red-600 dark:text-red-400">
        {String(data.error)}
      </p>
    );
  }
  if (!data || typeof data !== "object") {
    return <p className="text-sm text-muted">{emptyMessage ?? "No data."}</p>;
  }
  const entries = Object.entries(data);
  if (entries.length === 0) {
    return <p className="text-sm text-muted">{emptyMessage ?? "No data."}</p>;
  }
  return (
    <div className="space-y-2">
      {entries.map(([k, v]) => (
        <div key={k} className="flex items-start justify-between gap-3 py-1">
          <span className="shrink-0 text-sm text-muted">
            {k.replace(/_/g, " ")}
          </span>
          <span className="min-w-0 flex-1 text-right">{renderValue(v)}</span>
        </div>
      ))}
    </div>
  );
}
