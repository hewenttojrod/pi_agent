// Unit tests for the pure SSE UI-event mapping (ui-events.ts).
// Run natively: `node test/ui-events.test.mjs` (host node ≥23.6 type-strips
// the imported .ts). NOT copied into the bridge image (test dir is local-only).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DIALOG_METHODS,
  effectFromUiRequest,
  isDialogRequest,
} from "../ui-events.ts";

const ui = (method, extra = {}) => ({
  type: "extension_ui_request",
  id: "uuid-test",
  method,
  ...extra,
});

test("DIALOG_METHODS matches the bridge (session.mjs)", () => {
  assert.deepEqual([...DIALOG_METHODS].sort(), [
    "confirm",
    "editor",
    "input",
    "select",
  ]);
});

test("dialog methods map to the dialog effect", () => {
  for (const m of ["select", "confirm", "input", "editor"]) {
    assert.equal(effectFromUiRequest(ui(m, { title: "x" })).kind, "dialog");
    assert.equal(isDialogRequest(ui(m)), true);
  }
});

test("notify -> toast with default info kind", () => {
  const eff = effectFromUiRequest(
    ui("notify", { message: "Command blocked by user" }),
  );
  assert.deepEqual(eff, {
    kind: "toast",
    toast: { kind: "info", message: "Command blocked by user" },
  });
});

test("notify -> toast kind warning/error propagates", () => {
  for (const k of ["warning", "error"]) {
    const eff = effectFromUiRequest(
      ui("notify", { message: "x", notifyType: k }),
    );
    assert.equal(eff.kind, "toast");
    assert.equal(eff.toast.kind, k);
  }
});

test("notify -> info for unknown/omitted notifyType", () => {
  for (const nt of [undefined, "bogus"]) {
    const eff = effectFromUiRequest(
      ui("notify", { message: "x", notifyType: nt }),
    );
    assert.equal(eff.kind, "toast");
    assert.equal(eff.toast.kind, "info");
  }
});

test("notify with empty/missing message -> ignore", () => {
  assert.equal(
    effectFromUiRequest(ui("notify", { message: "" })).kind,
    "ignore",
  );
  assert.equal(effectFromUiRequest(ui("notify")).kind, "ignore");
  assert.equal(
    effectFromUiRequest(ui("notify", { message: 42 })).kind,
    "ignore",
  );
});

test("setStatus -> status entry with text", () => {
  const eff = effectFromUiRequest(
    ui("setStatus", { statusKey: "my-ext", statusText: "Turn 3 running..." }),
  );
  assert.deepEqual(eff, {
    kind: "status",
    key: "my-ext",
    text: "Turn 3 running...",
  });
});

test("setStatus without statusText -> clear that key (text: null)", () => {
  const eff = effectFromUiRequest(ui("setStatus", { statusKey: "my-ext" }));
  assert.deepEqual(eff, { kind: "status", key: "my-ext", text: null });
});

test("setStatus without statusKey -> ignore", () => {
  assert.equal(
    effectFromUiRequest(ui("setStatus", { statusText: "x" })).kind,
    "ignore",
  );
});

test("setTitle -> title effect", () => {
  assert.deepEqual(
    effectFromUiRequest(ui("setTitle", { title: "pi - my project" })),
    {
      kind: "title",
      title: "pi - my project",
    },
  );
});

test("setWidget -> lines (non-strings filtered); omitted lines -> clear", () => {
  assert.deepEqual(
    effectFromUiRequest(
      ui("setWidget", { widgetKey: "k", widgetLines: ["a", 1, "b"] }),
    ),
    { kind: "widget", lines: ["a", "b"] },
  );
  assert.deepEqual(effectFromUiRequest(ui("setWidget", { widgetKey: "k" })), {
    kind: "widget",
    lines: [],
  });
});

test("set_editor_text -> editorText effect", () => {
  assert.deepEqual(
    effectFromUiRequest(ui("set_editor_text", { text: "prefill" })),
    {
      kind: "editorText",
      text: "prefill",
    },
  );
  assert.equal(effectFromUiRequest(ui("set_editor_text")).kind, "ignore");
});

test("unknown method / non-UI records -> ignore", () => {
  assert.equal(effectFromUiRequest(ui("frobnicate", { x: 1 })).kind, "ignore");
  assert.equal(effectFromUiRequest({ type: "response", id: 1 }).kind, "ignore");
  assert.equal(effectFromUiRequest(null).kind, "ignore");
  assert.equal(effectFromUiRequest("string").kind, "ignore");
});

test("fire-and-forget methods are NOT dialogs", () => {
  for (const m of [
    "notify",
    "setStatus",
    "setTitle",
    "setWidget",
    "set_editor_text",
  ]) {
    assert.equal(isDialogRequest(ui(m)), false);
  }
});
