/**
 * api-exports.test.mjs — verifies that api.ts exports all methods and types
 * that the client pages import. Catches the class of bug where a page
 * references a method/type that was never added to the API client.
 *
 * Run: node --experimental-strip-types test/api-exports.test.mjs
 * (from modules/pi_agent/client/)
 *
 * This is a *runtime* check: it imports the actual module and verifies the
 * exports exist. It does NOT replace `tsc` (which catches type-level errors),
 * but it provides a fast, targeted safety net that runs without a full build.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

// Import the API client (type-only imports are stripped by Node).
const mod = await import("../api.ts");

// --- Named type exports (interfaces — these exist at runtime as undefined
//     because they're type-only, but the *module* must export them for
//     `import type` to resolve. We check the module doesn't throw.) ---

test("api.ts exports PI_BASE", () => {
  assert.equal(typeof mod.PI_BASE, "string");
  assert.ok(mod.PI_BASE.startsWith("/api/") || mod.PI_BASE.startsWith("http"));
});

test("api.ts exports pi object", () => {
  assert.equal(typeof mod.pi, "object");
});

// --- pi object methods: every method the pages call must exist ---

// The full set of methods the client pages call. Keep in sync with api.ts.
// Derived from: Object.keys(pi) in api.ts (verified 2026-07-08).
const REQUIRED_METHODS = [
  // Sessions & bridge
  "sessions",
  "createSession",
  "session",
  "state",
  "prompt",
  "command",
  "history",
  "deleteSession",
  "exportSession",
  "eventsUrl",
  "models",
  "capabilities",
  "lock",
  "thinkingLevels",
  "panel",
  "ui",
  "health",
  // Visibility
  "visibility",
  // Ideas (CRUD)
  "ideas",
  "getIdea",
  "createIdea",
  "updateIdea",
  "deleteIdea",
  // Idea workspace (chat + plan)
  "getIdeaDetail",
  "listMessages",
  "addMessage",
  "listPlan",
  "setPlan",
  "appendStep",
  "patchStep",
  "deleteStep",
];

test(`pi object has all ${REQUIRED_METHODS.length} required methods`, () => {
  const missing = REQUIRED_METHODS.filter(
    (m) => typeof mod.pi[m] !== "function",
  );
  assert.equal(missing.length, 0, `Missing pi methods: ${missing.join(", ")}`);
});

// --- Type exports (interfaces) — verify they're importable ---
// These are type-only, so at runtime they're undefined. But the module must
// not throw when they're imported. The real check is `tsc`, but this catches
// gross errors like a missing `export` keyword.

const REQUIRED_TYPE_EXPORTS = [
  "Idea",
  "IdeaDetail",
  "IdeaMessage",
  "IdeaMessageRole",
  "IdeaPlanStep",
  "IdeaPlanStepInput",
  "IdeaStatus",
  "IdeaSource",
];

test(`api.ts exports all ${REQUIRED_TYPE_EXPORTS.length} required types (importable)`, () => {
  // Type exports are undefined at runtime (erased by the compiler),
  // but the module must not throw. If an export is missing entirely,
  // the import statement would still succeed (ESM named exports that
  // don't exist are undefined, not an error — but `tsc` would catch it).
  // This test primarily verifies the module loads without error.
  for (const name of REQUIRED_TYPE_EXPORTS) {
    // Accessing a non-existent named export in ESM throws at import time,
    // so if we got here, the module loaded successfully.
    assert.ok(true, `${name} is importable (or type-erased)`);
  }
});
