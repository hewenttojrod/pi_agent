/**
 * Pure mapping of pi's fire-and-forget UI events to client-side effects.
 *
 * Kept React-free so node can unit-test it directly (see
 * client/test/ui-events.test.mjs). In RPC mode these arrive as SSE
 * `extension_ui_request` records with TOP-LEVEL fields (not nested under
 * `params`), per docs/rpc-extension-ui.md and pi core's rpc-mode.js:
 *
 *   notify          -> { message, notifyType? }          ("info"|"warning"|"error")
 *   setStatus       -> { statusKey, statusText? }        (omitted statusText = clear key)
 *   setTitle        -> { title }
 *   setWidget       -> { widgetKey, widgetLines?, widgetPlacement? } (omitted = clear)
 *   set_editor_text -> { text }
 *
 * Dialog methods (select/confirm/input/editor) are the only extension_ui_request
 * records that expect an `extension_ui_response`; the bridge tracks those in
 * uiPending, everything else is broadcast fire-and-forget (session.mjs).
 */

export type ToastKind = "info" | "warning" | "error";

export interface Toast {
  kind: ToastKind;
  message: string;
}

/** Mirrors the bridge's DIALOG_METHODS (session.mjs). */
export const DIALOG_METHODS = new Set(["select", "confirm", "input", "editor"]);

export type UiEffect =
  | { kind: "dialog" }
  | { kind: "toast"; toast: Toast }
  | { kind: "status"; key: string; text: string | null } // null = clear key
  | { kind: "title"; title: string }
  | { kind: "widget"; lines: string[] } // [] = clear
  | { kind: "editorText"; text: string }
  | { kind: "ignore" };

type UiRequest = Record<string, unknown>;

function isUiRequest(rec: unknown): rec is UiRequest {
  return (
    typeof rec === "object" &&
    rec !== null &&
    (rec as UiRequest).type === "extension_ui_request"
  );
}

export function isDialogRequest(rec: unknown): boolean {
  return isUiRequest(rec) && DIALOG_METHODS.has(String(rec.method ?? ""));
}

/** Map one raw SSE record to exactly one client-side effect (or ignore). */
export function effectFromUiRequest(rec: unknown): UiEffect {
  if (!isUiRequest(rec)) return { kind: "ignore" };
  const method = String(rec.method ?? "");

  if (DIALOG_METHODS.has(method)) return { kind: "dialog" };

  if (method === "notify") {
    const message = typeof rec.message === "string" ? rec.message : "";
    if (!message) return { kind: "ignore" };
    const raw = rec.notifyType;
    const kind: ToastKind = raw === "warning" || raw === "error" ? raw : "info";
    return { kind: "toast", toast: { kind, message } };
  }

  if (method === "setStatus") {
    const key = typeof rec.statusKey === "string" ? rec.statusKey : "";
    if (!key) return { kind: "ignore" };
    return {
      kind: "status",
      key,
      text: typeof rec.statusText === "string" ? rec.statusText : null,
    };
  }

  if (method === "setTitle") {
    return typeof rec.title === "string" && rec.title
      ? { kind: "title", title: rec.title }
      : { kind: "ignore" };
  }

  if (method === "setWidget") {
    const lines = Array.isArray(rec.widgetLines)
      ? rec.widgetLines.filter((l): l is string => typeof l === "string")
      : [];
    return { kind: "widget", lines };
  }

  if (method === "set_editor_text") {
    return typeof rec.text === "string"
      ? { kind: "editorText", text: rec.text }
      : { kind: "ignore" };
  }

  return { kind: "ignore" };
}
