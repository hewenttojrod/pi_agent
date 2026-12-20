---
type: feature-doc
module: pi_agent
status: stable
location: bridge/session.mjs
last-verified: 2026-11-01
---

# Feature: Bridge session lifecycle

**Purpose:** Own one or more `pi --mode rpc` child processes and give the rest of the
system a clean lifecycle over them: spawn, prompt (generation-gated), stream events,
answer dialogs, resume, and stop, without leaking pi's child processes.

**Summary:** a `Session` wraps one pi RPC child; a `SessionManager` owns the set.

## The RPC protocol

pi speaks **LF-framed JSON on stdout** (not readline-safe: the bridge splits on `\n`
manually). Requests and responses correlate by `id`. Dialog methods emit
`extension_ui_request`; `agent_settled` ends a turn; `aborted:true` on stop/abort.

## Lifecycle states

| State        | Meaning                                         |
| ------------ | ----------------------------------------------- |
| `starting`   | pi child spawned, `get_state` not yet confirmed |
| `ready`      | `get_state` succeeded, session usable           |
| `idle`       | pi exited cleanly (code 0)                      |
| `terminated` | pi exited non-zero                              |
| `error`      | spawn or runtime error                          |

## Key behaviors

- **Generation-gated prompt.** `promptGated` acquires the LM Studio run lock, sends the
  prompt, and returns immediately. The lock is held until `agent_settled` (or a safety
  timeout), so a generation never overlaps a model switch. A prompt the extension
  consumes (`disposition: "handled"`, e.g. `/handoff`) releases the lock at once, since
  no agent run will settle.
- **Read-only sessions.** A read-only session spawns pi with mutating tools excluded
  (`write`, `edit`, `bash`) plus a read-only system prompt. The model can still read,
  search, fetch, respond, and ask questions, but never edit files or mutate the
  project.
- **Clean shutdown (the leak fix).** pi is spawned `detached` so it leads its own
  process group. `stop()` signals the _whole group_ (SIGTERM, then SIGKILL after 1.5s),
  so pi's bash commands, subagents, and background tasks die with it, not just the
  direct child, which was the original leak.
- **Resume.** A stopped session re-spawns pi with `--session <file>` to reload its
  persisted conversation. Identity (id, cwd, model, session file) is preserved; only
  per-process state resets.
- **History from the source of truth.** `history()` replays this session's persisted
  JSONL (the file pi reports in `get_state`), not the capped in-memory buffer. Resolving
  the "newest JSONL" is avoided on purpose: pi creates the file lazily, so that could
  cross-leak another session.
- **Dead-session reaping.** A reaper releases the event buffer of sessions whose pi
  process died, but keeps the session in the map so it stays _resumable_. Deleting the
  whole session (the old behavior) broke resume.

## Design rationale (data model)

Two layers of state, deliberately split.

| Layer       | What                                                | Lives in               | Survives pi restart? |
| ----------- | --------------------------------------------------- | ---------------------- | -------------------- |
| Per-process | event buffer, pending RPCs, ui dialogs, stderr tail | memory                 | **No**               |
| Durable     | the conversation itself                             | the session JSONL file | **Yes**              |

- A **Session** is the unit: one pi child + its in-memory bookkeeping. It is not the
  conversation, that is the JSONL file, which is why resume and history both read it.
- **`sessionFile`** is captured from `get_state` (pi's own report) so history never
  resolves to the wrong session's file.
- **`detached` + group kill** is the correctness property: the bridge's job is to own
  pi's _entire_ process tree, so stopping a session frees the LM lock and the machine.
- The `SessionManager` owns the set of sessions and the periodic reaper; it is the
  only thing that should spawn or stop pi.

## Related

[[idea-workflow-engine]] · [[autopilot]] · [[django-routers]] · [[bridge-api]]
