---
type: feature-doc
module: pi_agent
status: stable
location: client/chat.tsx (GuardDialog + approvals inbox) + the pi guard extension (harness)
last-verified: 2026-11-06
---

# Feature: Guard approvals

**Purpose:** a surface in the browser for the pi guard's dangerous-command
approvals: the agent is blocked on a confirm dialog until a human answers,
and the module shows that queue where the user can see and act on it.

**Summary:** the guard gates dangerous commands; the module renders the
pending queue and routes the answer back through `sessions/{id}/ui`.

## The three guard classes

The guard extension (`~/.pi/agent/extensions/guard.ts`, harness-owned) treats
bash commands in three classes:

| Class                    Commands                                                                                                                                                   Outcome                                                                                                                                                       |
| -------------------------  -----------------------------------------------------------------------------------------------------------------------------------------------------------  ---------------------------------------------------------------------------------  -------------------  ----------------------------------------------------------- |
| **Hard block**           git commit / push / branch-create / PR-create / worktree-add (all `rm` forms)                                                                              never allowed, even with confirmation: the agent is told not to work around it                                                                                |
| **Confirm gate**         `find -delete`, `shred`, `git reset --hard`, `git clean -f`, SQL DROP/TRUNCATE, `.env`/credential writes, `dd if=`, `mkfs`, `\                             sh`/`\                                                                           bash`, `xargs rm`  allowed only with an explicit user approval in the dialog |
| **Auto-approve policy**  user-defined rules (P4.5)                                                                                                                                  consulted **before** the dialog; see below                                                                                                                    |

Deletions have a dedicated recoverable path: the `trash` tool (the guard
blocks `rm` outright).

## The dialog (4 methods)

When the guard gates a command, the pi process emits an
`extension_ui_request` that the bridge surfaces as a **pending dialog**
(`uiPending`). The client's `GuardDialog` (`client/chat.tsx`) renders all
four dialog methods:

| Method     Rendering                    |
| -----------  ------------------------------ |
| `confirm`  Approve / Decline buttons    |
| `select`   option list + Submit         |
| `input`    text entry + Submit / Cancel |
| `editor`   text entry + Submit / Cancel |

An answered dialog is posted to `POST /api/pi_agent/sessions/{id}/ui`
(see [[django-routers]]), which unblocks the agent.

## The approvals inbox (client)

The module's client surfaces, all driven by the bridge's `uiPending`:

- **Chat header badge**: "⚠ N approval(s) pending", a click jumps to the
  inbox (`chat.tsx`).
- **Approvals inbox**: the "⚠ Approvals (N)" section in the chat: the
  pending-dialog queue with a `GuardDialog` per entry. It **survives a full
  page reload** (the pending list is refetched from the bridge, not held in
  component state).
- **Home badges**: each session row shows "⚠ N" when it has pending
  approvals (`home.tsx`); open the session to answer.
- **Dashboard**: the `guardAudit` panel shows the recent auto-approve audit
  trail (see [[visibility-dashboard]]).

## Auto-approve policies (harness-owned, referenced)

P4.5 added a policy layer **in the harness**, not the module, referenced
here, not re-implemented:

- Engine: `~/.pi/agent/improvements/guard-approve-policy.ts` (pure, 23/23
  unit tests). The guard consults it **before** showing a dialog.
- Config: `~/.pi/agent/guard-approve-policy.json`, shipped with an **empty**
  `auto_approve` list (ask everything, deliberately) plus one `never` rule
  (git).
- **Precedence: `never` > `auto_approve` > ask.** A `never` match forces the
  dialog even when an `auto_approve` rule matches; compound commands
  (`&&`/`;`/`|`/newline) are never auto-approved.
- **Audit:** every auto-approved action is appended to
  `~/.pi/agent/logs/guard-auto-approve.jsonl` (timestamp, action, exact
  command, rule, reason). A rule that _could_ have auto-approved but was
  blocked by `never` is also logged
  (`auto_approve_blocked_by_never`).

## Design rationale (data model)

- **Fail-safe default.** With an empty `auto_approve`, every gated command
  prompts. Pre-approval is opt-in per rule, and `never` can always override
  it: the safe path is the default path.
- **The dialog is the fallback, not an edge case.** If the policy engine
  degrades (unreadable, wrong shape), the guard falls back to the confirm
  dialog so the user still gets an explicit choice.
- **Audit over trust.** Auto-approval removes the dialog, so it must be
  fully logged: what ran, which rule allowed it, and what was overridden.
  The `guardAudit` panel makes that log visible in the browser.
- **One queue, several surfaces.** The pending list lives in the bridge
  (`uiPending`); chat, home, and dashboard all read it, so a pending approval
  is visible wherever the user is.
- **The guard is best-effort, not a sandbox** (stated in `guard.ts`). It
  steers and gates at the command-text level; the hard rules in `AGENTS.md`
  are the policy layer, the guard the enforcement layer.

## Related

[[pi-agent-overview]] · [[django-routers]] · [[bridge-session-lifecycle]] ·
[[visibility-dashboard]]
