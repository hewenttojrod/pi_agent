"""Seed the default autopilot workflow: research → clarify → plan → verify.

Idempotent: only creates the workflow if no default exists yet (the user can
later create their own workflows + set a different default). Each step has a
self-contained prompt template with placeholders the runner substitutes
({idea_id}, {idea_title}, {idea_body}, {research_notes}).

`tool_whitelist` is empty (= all tools) for the MVP; the user can restrict any
stage later (e.g. plan/verify → read-only).
"""

from django.db import migrations

_WORKFLOW_NAME = "Default workflow"


def seed_default_workflow(apps, schema_editor):
    Workflow = apps.get_model("pi_agent", "idea_workflow")
    Step = apps.get_model("pi_agent", "idea_workflow_step")

    if Workflow.objects.filter(is_default=True).exists():
        return  # idempotent — a default already exists

    wf = Workflow.objects.create(
        name=_WORKFLOW_NAME,
        description=(
            "The default autopilot process: research the idea, clarify open "
            "questions, produce an implementation plan, then verify. Each "
            "stage is a single queued action; the user drives progression."
        ),
        is_default=True,
    )

    steps = [
        {
            "order": 1,
            "name": "Research",
            "stage_key": "research",
            "tool_whitelist": "",  # all tools
            "prompt_template": (
                "Idea #{idea_id}: {idea_title}\n{idea_body}\n\n"
                "STAGE: RESEARCH. Investigate this idea before any "
                "implementation: read the relevant code in the project, and "
                "search the web for established solutions, prior art, and best "
                "practices. Do NOT implement anything - only investigate. Your "
                "final response must be a concise research notes document: what "
                "you found, sources/links, key facts, and a short "
                "recommendation for the next stage."
            ),
        },
        {
            "order": 2,
            "name": "Clarify",
            "stage_key": "clarify",
            "tool_whitelist": "",
            "prompt_template": (
                "Idea #{idea_id}: {idea_title}\n{idea_body}\n\n"
                "Research notes so far:\n{research_notes}\n\n"
                "STAGE: CLARIFY. Based on the research, identify the 2-3 most "
                "important open questions or ambiguities about how this idea "
                "should be implemented. Do NOT implement. Your final response "
                "must be a numbered list of clarifying questions the user "
                "should answer."
            ),
        },
        {
            "order": 3,
            "name": "Plan",
            "stage_key": "plan",
            "tool_whitelist": "",
            "prompt_template": (
                "Idea #{idea_id}: {idea_title}\n{idea_body}\n\n"
                "Research notes:\n{research_notes}\n\n"
                "STAGE: PLAN. Create a concrete implementation plan for this "
                "idea. Use the ideas tool's plan action to set the plan steps "
                "(3-8 steps, each a verifiable unit of work). Do NOT implement "
                "the steps yet. Your final response must confirm the plan is "
                "set and list the steps."
            ),
        },
        {
            "order": 4,
            "name": "Verify",
            "stage_key": "verify",
            "tool_whitelist": "",
            "prompt_template": (
                "Idea #{idea_id}: {idea_title}\n\n"
                "STAGE: VERIFY. Review the idea's current plan steps and their "
                "status. For any step that is in_progress or pending, check "
                "whether the work is actually done (read the relevant files, "
                "run the relevant tests). Update the plan step statuses via "
                "the ideas tool. Your final response must be a verification "
                "report: which steps are verified done, which are not, and any "
                "blockers."
            ),
        },
    ]
    for s in steps:
        Step.objects.create(workflow=wf, **s)


def noop(apps, schema_editor):
    pass


class Migration(migrations.Migration):
    dependencies = [
        ("pi_agent", "0005_add_research_notes_tool_whitelist"),
    ]

    operations = [
        migrations.RunPython(seed_default_workflow, reverse_code=noop),
    ]
