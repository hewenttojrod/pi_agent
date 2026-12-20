#!/usr/bin/env node
/**
 * capabilities_check.mjs — Idea #14 verification for the bridge's
 * self-describing surface (zero dependencies, Node >= 22).
 *
 * Spawns a THROWN-AWAY bridge on an isolated port (never a session, so no pi
 * child process and no LM lock interaction), then asserts:
 *   1. GET /api/capabilities returns the manifest (schemaVersion, endpoints,
 *      panels, tooling) and the alias /capabilities works.
 *   2. EVERY /api/visibility key is exposed as a panel (the no-hard-coding
 *      guarantee) and each panel's endpoint serves its data.
 *   3. Unknown panels → 404 with the valid panel list.
 *   4. The tooling inventory discovers the shared ~/.pi/agent tree:
 *      extensions (guard, trash-tool), pi-* npm packages (pi-loop-police),
 *      MCP servers (context7), skills (test-loop), agents (architect),
 *      policies (guard-approve-policy).
 *   5. The endpoint table is self-referential (includes /api/capabilities
 *      and /api/panels/:id) — the manifest describes itself.
 *
 * Exit 0 = all checks pass. Usage: node test/capabilities_check.mjs
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const PORT = Number(process.env.PI_CAPABILITIES_TEST_PORT || 18089);
const BASE = `http://127.0.0.1:${PORT}`;

let checks = 0;
let failures = [];
function ok(name, cond, detail = "") {
  checks++;
  if (!cond) failures.push(`${name}${detail ? ` — ${detail}` : ""}`);
  console.log(
    `${cond ? "PASS" : "FAIL"}  ${name}${!cond && detail ? ` — ${detail}` : ""}`,
  );
}

async function get(pathname) {
  const r = await fetch(BASE + pathname, { signal: AbortSignal.timeout(5000) });
  let body = null;
  try {
    body = await r.json();
  } catch {
    /* non-JSON */
  }
  return { status: r.status, body };
}

const child = spawn(process.execPath, ["server.mjs"], {
  cwd: ROOT,
  env: {
    ...process.env,
    PI_BRIDGE_HOST: "127.0.0.1",
    PI_BRIDGE_PORT: String(PORT),
    // isolate the lock so the test never touches the real LM lock
    LM_LOCK_PATH: path.join(ROOT, ".test-lock", `lock-${Date.now()}.json`),
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let childStderr = "";
child.stderr.on("data", (d) => (childStderr += d.toString()));
child.on("exit", (code, sig) => {
  if (code !== null && code !== 0)
    console.error(
      `[bridge exited ${code}${sig ? ` (${sig})` : ""}]\n${childStderr}`,
    );
});

const cleanup = () => {
  try {
    child.kill("SIGKILL");
  } catch {
    /* already dead */
  }
};

let started = false;
try {
  // wait for /health
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`${BASE}/health`, {
        signal: AbortSignal.timeout(500),
      });
      if (r.ok) {
        started = true;
        break;
      }
    } catch {
      /* not up yet */
    }
    await new Promise((res) => setTimeout(res, 200));
  }
  ok("bridge starts on test port", started);
  if (!started) throw new Error("bridge did not start");

  // ---- 1. manifest shape --------------------------------------------------
  const cap = await get("/api/capabilities");
  ok("GET /api/capabilities → 200", cap.status === 200, `got ${cap.status}`);
  ok("manifest has schemaVersion 1", cap.body?.schemaVersion === 1);
  ok("manifest has generatedAt", typeof cap.body?.generatedAt === "string");
  ok(
    "manifest endpoints is a non-empty route table",
    Array.isArray(cap.body?.endpoints) && cap.body.endpoints.length >= 10,
  );
  ok(
    "manifest panels is non-empty",
    Array.isArray(cap.body?.panels) && cap.body.panels.length >= 5,
  );
  ok(
    "manifest tooling present",
    cap.body?.tooling && typeof cap.body.tooling === "object",
  );

  const alias = await get("/capabilities");
  ok(
    "alias /capabilities works",
    alias.status === 200 && alias.body?.schemaVersion === 1,
  );

  // ---- 5. self-describing endpoint table ----------------------------------
  const paths = new Set((cap.body?.endpoints ?? []).map((e) => e.path));
  ok(
    "endpoint table includes /api/capabilities",
    paths.has("/api/capabilities"),
  );
  ok("endpoint table includes /api/panels/:id", paths.has("/api/panels/:id"));
  ok(
    "every endpoint entry has method+path+description",
    (cap.body?.endpoints ?? []).every(
      (e) =>
        typeof e.method === "string" &&
        typeof e.path === "string" &&
        typeof e.description === "string",
    ),
  );

  // ---- 2. panel ↔ visibility consistency (the core guarantee) -------------
  const vis = await get("/api/visibility");
  ok("GET /api/visibility → 200", vis.status === 200);
  const visKeys = Object.keys(vis.body ?? {});
  const panelIds = (cap.body?.panels ?? []).map((p) => p.id);
  ok(
    "EVERY visibility key is exposed as a panel",
    visKeys.every((k) => panelIds.includes(k)),
    `missing: ${visKeys.filter((k) => !panelIds.includes(k)).join(", ")}`,
  );
  ok(
    "no phantom panels (each panel id is a visibility key)",
    panelIds.every((id) => visKeys.includes(id)),
  );
  ok(
    "every panel entry has id/title/description/endpoint/refreshMs",
    (cap.body?.panels ?? []).every(
      (p) =>
        typeof p.id === "string" &&
        typeof p.title === "string" &&
        typeof p.description === "string" &&
        typeof p.endpoint === "string" &&
        typeof p.refreshMs === "number",
    ),
  );

  for (const id of visKeys) {
    const r = await get(`/api/panels/${encodeURIComponent(id)}`);
    const good =
      r.status === 200 && r.body?.panel === id && r.body?.data !== undefined;
    ok(`GET /api/panels/${id} → 200 {panel,data}`, good, `status ${r.status}`);
  }

  // ---- 3. unknown panel → 404 + valid list --------------------------------
  const bad = await get("/api/panels/definitely-not-a-panel");
  ok(
    "unknown panel → 404 with validPanels list",
    bad.status === 404 && Array.isArray(bad.body?.validPanels),
    `status ${bad.status}`,
  );

  // ---- 4. tooling inventory discovers the shared tree ---------------------
  const t = cap.body?.tooling ?? {};
  const extNames = (t.extensions ?? []).map((e) => e.name);
  ok(
    "extensions discovered (guard, trash-tool)",
    extNames.includes("guard") && extNames.includes("trash-tool"),
    `got: ${extNames.join(", ")}`,
  );
  const pkgNames = (t.npmPackages ?? []).map((p) => p.name);
  ok(
    "npm pi-* packages discovered (pi-loop-police)",
    pkgNames.includes("pi-loop-police"),
    `got: ${pkgNames.join(", ")}`,
  );
  ok(
    "npm packages have versions (pi-loop-police)",
    (t.npmPackages ?? []).find((p) => p.name === "pi-loop-police")?.version !=
      null,
  );
  const mcpNames = (t.mcpServers ?? []).map((s) => s.name);
  ok(
    "MCP servers discovered (context7)",
    mcpNames.includes("context7"),
    `got: ${mcpNames.join(", ")}`,
  );
  const skillNames = (t.skills ?? []).map((s) => s.name);
  ok(
    "skills discovered (test-loop)",
    skillNames.includes("test-loop"),
    `got: ${skillNames.join(", ")}`,
  );
  const agentNames = (t.agents ?? []).map((a) => a.name);
  ok(
    "agents discovered (architect)",
    agentNames.includes("architect"),
    `got: ${agentNames.join(", ")}`,
  );
  const policyNames = (t.policies ?? []).map((p) => p.name);
  ok(
    "policies discovered (guard-approve-policy, trash-policy)",
    policyNames.includes("guard-approve-policy") &&
      policyNames.includes("trash-policy"),
    `got: ${policyNames.join(", ")}`,
  );

  // ---- 6. auto-promotion guarantee (synthetic unknown key) ----------------
  // panels() must promote a key it has never seen: drive the pure function
  // directly with a synthetic visibility payload.
  const { panels } = await import(
    pathToFileURL(path.join(ROOT, "capabilities.mjs")).href
  );
  const promoted = panels({ brandNewThing: { x: 1 }, bridge: { ok: true } });
  const nb = promoted.find((p) => p.id === "brandNewThing");
  ok(
    "unknown visibility key auto-promotes to a panel",
    Boolean(nb) &&
      nb.title === "Brand New Thing" &&
      nb.endpoint === "/api/panels/brandNewThing",
    JSON.stringify(nb ?? null),
  );
  ok(
    "known panel keeps rich metadata",
    promoted.find((p) => p.id === "bridge")?.known === true,
  );

  console.log(`\n${checks - failures.length}/${checks} checks passed`);
  if (failures.length) {
    console.error("FAILURES:\n  " + failures.join("\n  "));
    process.exitCode = 1;
  }
} finally {
  cleanup();
}
