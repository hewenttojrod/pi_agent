/**
 * Pi Agent — Workflow Editor (single-workflow screen, #27/#28).
 *
 * NOT in the side menu: it is reached from Workflows → Manage ("Add workflow"
 * or "Edit →" per row) with a route param (`/pi-agent/workflow-editor/:wfId?`),
 * and edits ONE workflow at a time.
 *
 * Editing is DRAFT-local: changes live only in local state until Save commits
 * them via the API (or Cancel discards) — always editable, never gated. The
 * per-workflow edit-lock (#25) ONLY controls the RUNNING MODEL's behavior:
 * locked → items under it spawn read-only sessions (model can't edit files).
 * The "default model" dropdown lists models available to this pi agent.
 */
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { pi } from "./api";

type DraftStep = {
  key: string; // local temp id for new steps
  step_id?: number; // existing workflow_step_id (undefined = not yet created)
  order: number;
  name: string;
  stage_key: string;
  prompt_template: string;
  tool_whitelist: string;
};

export function PiAgentWorkflowEditor() {
  const { wfId } = useParams();
  const isNew = wfId === "new";

  // Draft (local, unsaved) state.
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [editLock, setEditLock] = useState(false);
  const [lmModel, setLmModel] = useState(""); // default model for this workflow
  const [steps, setSteps] = useState<DraftStep[]>([]);

  // Server truth (for Cancel + diffing on Save).
  const [loadedWfId, setLoadedWfId] = useState<number | null>(null);
  const [originalSteps, setOriginalSteps] = useState<
    { step_id: number; order: number }[]
  >([]);

  // Model dropdown.
  const [models, setModels] = useState<string[]>([]);
  const [modelErr, setModelErr] = useState<string | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Load the single workflow (or blank for a new one) + available models.
  useEffect(() => {
    async function init() {
      try {
        if (!isNew && wfId) {
          const wf = await pi.getWorkflow(Number(wfId));
          setName(wf.name);
          setDescription(wf.description || "");
          setIsDefault(wf.is_default);
          setEditLock(wf.edit_lock);
          setLmModel(wf.lm_model || "");
          setSteps(
            (wf.steps ?? []).map((s) => ({
              key: `k-${s.workflow_step_id}`,
              step_id: s.workflow_step_id,
              order: s.order,
              name: s.name || "",
              stage_key: s.stage_key || "",
              prompt_template: s.prompt_template || "",
              tool_whitelist: s.tool_whitelist || "",
            })),
          );
          setOriginalSteps(
            (wf.steps ?? []).map((s) => ({
              step_id: s.workflow_step_id,
              order: s.order,
            })),
          );
          setLoadedWfId(wf.workflow_id);
        } else {
          setName("");
          setDescription("");
          setIsDefault(false);
          setEditLock(false);
          setLmModel("");
          setSteps([]);
          setOriginalSteps([]);
          setLoadedWfId(null);
        }
      } catch (e) {
        setLoadError((e as Error).message);
      }

      // Model dropdown — which models can run for this workflow.
      try {
        const r = await pi.listModels();
        if (r.success && Array.isArray(r.models)) {
          setModels(r.models ?? []);
          setModelErr(null);
        } else {
          setModels([]);
          setModelErr((r.error as string) || "models unavailable");
        }
      } catch (e) {
        setModels([]);
        setModelErr((e as Error).message);
      }
    }
    void init();
  }, [isNew, wfId]);

  // edit_lock only controls the RUNNING MODEL's behavior (#25) — it never gates
  // template editing. Save/Cancel/step edits always work regardless of the toggle.

  async function onSave() {
    if (!name.trim()) {
      setActionError("workflow name required");
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      let wfIdSaved: number | null = loadedWfId;
      if (isNew || loadedWfId === null) {
        const created = await pi.createWorkflow({
          name,
          description,
          is_default: isDefault,
          edit_lock: editLock,
          lm_model: lmModel,
          steps: [],
        });
        wfIdSaved = created.workflow_id;
      } else {
        await pi.updateWorkflow(loadedWfId, {
          name,
          description,
          is_default: isDefault,
          edit_lock: editLock,
          lm_model: lmModel,
        });
      }

      // Both branches above guarantee a concrete workflow id for step writes.
      if (wfIdSaved === null) {
        setActionError("no workflow to save steps into");
        return;
      }

      // Upsert steps; delete any original step no longer present.
      const keepIds = new Set(
        steps.map((s) => s.step_id).filter((id): id is number => !!id),
      );
      for (const orig of originalSteps) {
        if (!keepIds.has(orig.step_id)) {
          await pi.deleteWorkflowStep(wfIdSaved, orig.step_id);
        }
      }

      // Sort by order; create new + update existing.
      const ordered = [...steps].sort((a, b) => a.order - b.order);
      for (const s of ordered) {
        if (s.step_id != null) {
          await pi.updateWorkflowStep(wfIdSaved, s.step_id, {
            name: s.name.trim(),
            prompt_template: s.prompt_template,
            stage_key: s.stage_key,
            order: s.order,
            tool_whitelist: s.tool_whitelist,
          });
        } else {
          await pi.addWorkflowStep(wfIdSaved, {
            name: s.name.trim(),
            prompt_template: s.prompt_template,
            stage_key: s.stage_key,
            order: s.order,
          });
        }
      }

      // Reload from server so the draft == saved state.
      if (wfIdSaved != null) {
        const wf = await pi.getWorkflow(wfIdSaved);
        setName(wf.name);
        setDescription(wf.description || "");
        setIsDefault(wf.is_default);
        setEditLock(wf.edit_lock);
        setLmModel(wf.lm_model || "");
        setSteps(
          (wf.steps ?? []).map((s) => ({
            key: `k-${s.workflow_step_id}`,
            step_id: s.workflow_step_id,
            order: s.order,
            name: s.name || "",
            stage_key: s.stage_key || "",
            prompt_template: s.prompt_template || "",
            tool_whitelist: s.tool_whitelist || "",
          })),
        );
        setOriginalSteps(
          (wf.steps ?? []).map((s) => ({
            step_id: s.workflow_step_id,
            order: s.order,
          })),
        );
        setLoadedWfId(wf.workflow_id);
      }
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function onCancel() {
    // Discard the draft — reload from server, or go back for a new workflow.
    if (isNew || loadedWfId === null) {
      window.location.assign("/pi-agent/workflows");
      return;
    }
    void pi.getWorkflow(loadedWfId).then((wf) => {
      setName(wf.name);
      setDescription(wf.description || "");
      setIsDefault(wf.is_default);
      setEditLock(wf.edit_lock);
      setLmModel(wf.lm_model || "");
      setSteps(
        (wf.steps ?? []).map((s) => ({
          key: `k-${s.workflow_step_id}`,
          step_id: s.workflow_step_id,
          order: s.order,
          name: s.name || "",
          stage_key: s.stage_key || "",
          prompt_template: s.prompt_template || "",
          tool_whitelist: s.tool_whitelist || "",
        })),
      );
    });
  }

  function updateStep(key: string, patch: Partial<DraftStep>) {
    setSteps((prev) =>
      prev.map((s) => (s.key === key ? { ...s, ...patch } : s)),
    );
  }

  function addStep() {
    const nextOrder = steps.length
      ? Math.max(...steps.map((s) => s.order)) + 1
      : 1;
    setSteps((prev) => [
      ...prev,
      {
        key: `n-${Date.now()}`,
        order: nextOrder,
        name: "",
        stage_key: "",
        prompt_template: "",
        tool_whitelist: "",
      },
    ]);
  }

  function removeStep(key: string) {
    setSteps((prev) => prev.filter((s) => s.key !== key));
  }

  return (
    <div className="space-y-4">
      {/* header */}
      <div>
        <h1 className="text-lg font-semibold">
          {isNew ? "Add workflow" : `Edit workflow: ${name || "(unnamed)"}`}
        </h1>
        <p className="text-xs text-muted">
          Edit ONE workflow at a time. Changes are draft-local — Save commits
          them, Cancel discards.
        </p>
      </div>

      {loadError && <div className="error-banner">{loadError}</div>}
      {actionError && (
        <div className="error-banner">
          {actionError}{" "}
          <button
            className="ml-2 underline"
            onClick={() => setActionError(null)}
          >
            dismiss
          </button>
        </div>
      )}

      {/* fields */}
      <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        {editLock && (
          <p className="mb-2 rounded bg-red-50 px-3 py-1 text-xs text-red-600 dark:bg-red-950 dark:text-red-300">
            🔒 Read-only model mode (#25): items running under this workflow get
            a read-only session — the model may respond, ask questions, and
            produce plan output, but cannot edit files or mutate the project.
          </p>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <input
            className="form-input w-64"
            placeholder="Workflow name…"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <label className="flex items-center gap-1 text-xs">
            <input
              type="checkbox"
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
            />{" "}
            default workflow
          </label>
        </div>
        <textarea
          className="form mt-2 min-h-[48px] w-full resize-y"
          placeholder="Description (optional)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />

        {/* default model dropdown (#27): models available to this pi instance */}
        <div className="mt-3 flex items-center gap-2">
          <label htmlFor="wf-model" className="text-xs font-medium text-muted">
            Default model:
          </label>
          {modelErr && (
            <span className="font-mono text-[11px] text-red-600">
              {modelErr}
            </span>
          )}
          <select
            id="wf-model"
            className="form-select flex-1 font-mono text-xs"
            value={lmModel}
            onChange={(e) => setLmModel(e.target.value)}
          >
            <option value="">(use session default)</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>

        {/* per-workflow edit-lock toggle (#25) */}
        <label className="mt-3 flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={editLock}
            onChange={(e) => setEditLock(e.target.checked)}
          />{" "}
          {editLock
            ? "🔒 read-only: running model can't edit files; questions/plan/prompts still work"
            : "unlocked (full tool access for the running model)"}
        </label>
      </section>

      {/* steps */}
      <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-sm font-semibold">Steps ({steps.length})</h3>
          <button
            className="btn-secondary text-xs"
            disabled={busy}
            onClick={addStep}
          >
            + Add step
          </button>
        </div>
        {!steps.length && (
          <p className="text-xs text-muted">No steps yet — add one below.</p>
        )}
        <ul className="space-y-2">
          {[...steps]
            .sort((a, b) => a.order - b.order)
            .map((s) => (
              <StepEditor
                key={s.key}
                step={s}
                disabled={busy}
                onChange={(patch) => updateStep(s.key, patch)}
                onRemove={() => removeStep(s.key)}
              />
            ))}
        </ul>
      </section>

      {/* Save / Cancel */}
      <div className="flex items-center gap-2">
        <button
          className="btn-primary text-sm"
          disabled={busy}
          onClick={() => void onSave()}
        >
          {busy ? "Saving…" : "Save"}
        </button>
        <button
          className="btn-secondary text-sm"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>

      {/* back */}
      <Link to="/pi-agent/workflows" className="hyperlink text-sm">
        ← Back to Workflows
      </Link>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One editable step (draft-local, controlled by parent).
// ---------------------------------------------------------------------------

function StepEditor({
  step,
  disabled,
  onChange,
  onRemove,
}: {
  step: DraftStep;
  disabled: boolean;
  onChange: (patch: Partial<DraftStep>) => void;
  onRemove: () => void;
}) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <li className="space-y-2 rounded border border-slate-200 p-3 dark:border-slate-700">
      {err && <p className="text-xs text-red-600">{err}</p>}
      <div className="flex items-center gap-2">
        <input
          type="number"
          min={1}
          className="form-input w-20"
          value={step.order}
          onChange={(e) =>
            onChange({ order: Number(e.target.value) || step.order })
          }
        />
        <input
          className="form-input flex-1"
          placeholder="Step name (e.g. Research)"
          disabled={disabled}
          value={step.name}
          onChange={(e) => {
            setErr(null);
            onChange({ name: e.target.value });
          }}
        />
        <button
          className="text-xs underline text-red-600 dark:text-red-400"
          disabled={disabled}
          onClick={() => void onRemove()}
        >
          delete
        </button>
      </div>
      {step.name.trim().length === 0 && (
        <p className="text-[11px] text-muted">(unnamed — Save will skip it)</p>
      )}
      <textarea
        className="form min-h-[56px] w-full resize-y font-mono text-xs"
        disabled={disabled}
        placeholder={
          "Prompt template, e.g. Idea #{idea_id}: {idea_title}\n\nSTAGE: …"
        }
        value={step.prompt_template}
        onChange={(e) => onChange({ prompt_template: e.target.value })}
      />
      <div className="flex flex-wrap gap-2">
        <input
          className="form-input w-36"
          disabled={disabled}
          placeholder="stage key (optional)"
          value={step.stage_key}
          onChange={(e) => onChange({ stage_key: e.target.value })}
        />
        <input
          className="form-input flex-1"
          disabled={disabled}
          placeholder="tool whitelist (comma-separated, optional)"
          value={step.tool_whitelist}
          onChange={(e) => onChange({ tool_whitelist: e.target.value })}
        />
      </div>
    </li>
  );
}
