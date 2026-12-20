"""Django models for the pi_agent module.

Phase 1 (idea scratch pad) adds a single `idea` model. The schema is
deliberately shaped for the end goal (a pi harness reads the pad, prompts the
user for more context, then converts a confident idea into a scheduled work
item): `status`, `source`, `work_item`, and `context_json` are present from
day one even though Phase 1 only writes `body`/`title` and lists rows.
"""

from core._models.base_model import BaseModel
from django.db import models


class idea(BaseModel):
    """One scratch-pad idea. Phase 1 = save a paragraph + view the list."""

    class status_type(models.TextChoices):
        DRAFT = "draft", "Draft"
        CLARIFYING = "clarifying", "Clarifying"
        READY = "ready", "Ready"
        CONVERTED = "converted", "Converted to work item"
        DISMISSED = "dismissed", "Dismissed"

    class source_type(models.TextChoices):
        WEB_UI = "web_ui", "Web UI"
        PI_HARNESS = "pi_harness", "Pi harness"
        IMPORT = "import", "Imported"

    # Optional short label; the `body` paragraph is the real content.
    title = models.CharField(max_length=200, blank=True, default="")
    body = models.TextField()

    # End-goal fields (present now, written later):
    status = models.CharField(
        max_length=20, choices=status_type.choices, default=status_type.DRAFT
    )
    source = models.CharField(
        max_length=32, choices=source_type.choices, default=source_type.WEB_UI
    )
    # Reference to the work item created when the harness converts this idea.
    work_item = models.CharField(max_length=255, blank=True, default="")
    # Structured context gathered by the harness while clarifying the idea.
    context_json = models.JSONField(default=dict, blank=True)
    # Running research notes — the output of the research stage (findings, sources,
    # links). A field, not a table (the user may want more structure later; keep it
    # simple for the MVP). Written by the agent during the research stage.
    research_notes = models.TextField(blank=True, default="")

    def __str__(self) -> str:
        return self.title or (self.body[:48] + ("..." if len(self.body) > 48 else ""))


class idea_message(BaseModel):
    """One message in an idea's saved clarification chat.

    The persistent record of the long-lived back-and-forth about an idea.
    `role` says who said it. Distinct from the idea's one-shot `body` (the
    original capture) — this is the running conversation.
    """

    class role_type(models.TextChoices):
        USER = "user", "User"
        AGENT = "agent", "Agent"
        SYSTEM = "system", "System"

    idea = models.ForeignKey(idea, on_delete=models.CASCADE, related_name="messages")
    role = models.CharField(
        max_length=16, choices=role_type.choices, default=role_type.USER
    )
    content = models.TextField()
    # Thread grouping (#26): a message that ANSWERS or FOLLOWS-UP on an earlier
    # question links to it via `parent`. A root (no parent) that reads as a pi
    # QUESTION becomes its own answerable mini-chat; answers + follow-ups nest
    # under the same root so each question is answered individually, and later
    # questions get full idea context so they don't contradict earlier ones.
    parent = models.ForeignKey(
        "self",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="replies",
    )

    def __str__(self) -> str:
        return f"[{self.role}] {self.content[:40]}"


class idea_plan_step(BaseModel):
    """One granular step of an idea's plan.

    Steps are the fine-grained, progress-visible breakdown of how an idea will
    be realized. `order` sets the display sequence; `status` tracks each step.
    Idea-level progress is derived from these steps (done / total).
    """

    class status_type(models.TextChoices):
        PENDING = "pending", "Pending"
        IN_PROGRESS = "in_progress", "In progress"
        DONE = "done", "Done"
        BLOCKED = "blocked", "Blocked"

    idea = models.ForeignKey(idea, on_delete=models.CASCADE, related_name="plan_steps")
    order = models.PositiveIntegerField(default=0)
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True, default="")
    status = models.CharField(
        max_length=16, choices=status_type.choices, default=status_type.PENDING
    )

    def __str__(self) -> str:
        return f"#{self.order} {self.title} ({self.status})"


class idea_workflow(BaseModel):
    """A reusable sequence of duties (steps) the autopilot runs an idea through.

    A workflow is the "how to work an idea" process — an ordered list of duties,
    each with a prompt template. It is SEPARATE from an idea's own plan steps
    (`idea_plan_step`): the workflow is the reusable process applied to any idea;
    the plan steps are the per-idea, progress-visible breakdown the agent keeps
    updated. The engine runs a workflow's duties in *rounds* (a round = one pass
    through the duties), deriving completion from the idea's plan steps.
    """

    name = models.CharField(max_length=200)
    description = models.TextField(blank=True, default="")
    # Marks the workflow used when the caller doesn't specify one.
    is_default = models.BooleanField(default=False)
    # Optional LM Studio model override for running this workflow's steps
    # (e.g. a small/fast flash model). Empty = use the session's default/loaded
    # model. Each queue item inherits it at enqueue time unless overridden.
    lm_model = models.CharField(max_length=200, blank=True, default="")
    # Per-workflow edit-lock (#25): while True, THIS workflow template + its
    # steps refuse mutation (403) — an automated test can lock one workflow
    # without blocking edits to the others. Replaces the old global read-only
    # toggle; each workflow controls its own protection.
    edit_lock = models.BooleanField(default=False)

    def __str__(self) -> str:
        return self.name


class idea_workflow_step(BaseModel):
    """One duty (step) in a workflow, sequenced by `order`.

    `prompt_template` is the prompt sent to the pi agent when this duty runs.
    Placeholders are substituted with the idea's context — e.g. `{idea_id}`,
    `{idea_title}`, `{idea_body}`, `{round}`, `{prev_summary}`.
    """

    workflow = models.ForeignKey(
        idea_workflow, on_delete=models.CASCADE, related_name="steps"
    )
    order = models.PositiveIntegerField(default=0)
    name = models.CharField(max_length=200)
    prompt_template = models.TextField()
    # Tool whitelist for this stage — comma-separated tool names/globs that the pi
    # session is allowed to use (passed as `--tools` to pi). Empty = all tools.
    # e.g. "bash,read,grep,find,ls,tavily_search,web_search" or "bash,read,*".
    tool_whitelist = models.TextField(blank=True, default="")
    # Stable key for the UI + API (e.g. "research", "clarify", "plan", "verify").
    # Lets the client pick a stage without parsing the human name.
    stage_key = models.CharField(max_length=64, default="")

    def __str__(self) -> str:
        return f"#{self.order} {self.name}"


class pickup_queue_item(BaseModel):
    """One item in the autopilot pickup queue.

    The user enqueues specific ideas to be worked by the autopilot. The bridge
    engine processes the queue (FIFO, chained) when it is idle. `status`
    tracks the item's lifecycle; `turns_run` records how many turns were spent
    on it; `workflow` is the process applied (null = the default workflow).
    """

    class status_type(models.TextChoices):
        QUEUED = "queued", "Queued"
        RUNNING = "running", "Running"
        WAITING_INPUT = "waiting_input", "Waiting for user input"
        DONE = "done", "Done"
        FAILED = "failed", "Failed"
        CANCELLED = "cancelled", "Cancelled"

    idea = models.ForeignKey(idea, on_delete=models.CASCADE, related_name="queue_items")
    workflow = models.ForeignKey(
        idea_workflow,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="queue_items",
    )
    status = models.CharField(
        max_length=16, choices=status_type.choices, default=status_type.QUEUED
    )
    # --- Workflow-engine progress (multi-workflow background execution) ---
    # The idea's own isolated bridge session (per-item isolation). Created lazily on
    # first step; reused across the item's steps; closed at terminal.
    session_id = models.CharField(max_length=64, blank=True, default="")
    # Pointer to the next workflow step: order of the first incomplete step. The
    # runner advances this as steps complete (NOT a whole-idea loop).
    current_step_order = models.PositiveIntegerField(default=0)
    # stage_key of the last completed step (UI display + resume point).
    last_completed_step = models.CharField(max_length=200, blank=True, default="")
    # Stored questions when parked for user input (NEEDS_INPUT: detection).
    waiting_input_questions = models.TextField(blank=True, default="")
    # Retry count for the current step; auto-retries up to 3, then parks.
    retries_on_current_step = models.PositiveIntegerField(default=0)
    # Per-run LM Studio model override (inherited from the workflow at enqueue;
    # can be changed per item). Empty = use default/loaded model.
    lm_model = models.CharField(max_length=200, blank=True, default="")

    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)
    turns_run = models.PositiveIntegerField(default=0)
    notes = models.TextField(blank=True, default="")

    def __str__(self) -> str:
        return f"{self.idea} [{self.status}] turn {self.turns_run}"


class autopilot_config(BaseModel):
    """Singleton config for the autopilot (idle trigger, turns, resume).

    Stored as a single row (pk=1), fetched via `get_singleton()`. The bridge
    reads this to decide when to start the queue (idle threshold), how many
    turns to run per idea (max_turns), and whether to auto-resume after a
    bridge restart.
    """

    idle_threshold_ms = models.PositiveIntegerField(default=300000)  # 5 min
    max_turns = models.PositiveIntegerField(default=5)
    auto_resume = models.BooleanField(default=True)

    @classmethod
    def get_singleton(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj


class autopilot_run(BaseModel):
    """A single autopilot duty run — the session log of one idea + workflow pass.

    Created at the start of a run (status="running"), events appended per turn,
    finalized (status, finished_at) at the end. The in-memory ``AutopilotRun``
    (autopilot.py) is the live view; this record is the durable session log the
    web UI lists/reviews.
    """

    idea = models.ForeignKey(
        idea, on_delete=models.CASCADE, related_name="autopilot_runs"
    )
    session_name = models.CharField(max_length=120, blank=True, default="")
    status = models.CharField(max_length=16, default="running")
    turns_run = models.PositiveIntegerField(default=0)
    events = models.JSONField(default=list, blank=True)
    outcome = models.TextField(blank=True, default="")
    error = models.TextField(blank=True, default="")
    started_at = models.DateTimeField(auto_now_add=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    def __str__(self) -> str:
        return f"autopilot_run #{self.id} idea={self.idea_id} [{self.status}]"
