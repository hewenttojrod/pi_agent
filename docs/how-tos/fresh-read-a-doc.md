---
type: how-to
module: pi_agent
status: live
location: modules/pi_agent/docs/how-tos/fresh-read-a-doc.md
last-verified: 2026-11-06
---

# Fresh-read a doc (fresh-reader test)

**Summary:** A protocol for testing whether a document is understandable to a reader with zero prior context. A fresh-context model answers five protocol questions about the document, and every quote it makes is mechanically verified against the document.

**Purpose:** The sentence linter measures length, Vale measures style, and the structure checker measures shape, but none of them measures whether a reader who has never seen the project can actually understand the page. This protocol closes that gap: the "fresh reader" is a model that sees only the document (no tools, no context files, no conversation history), so its "not stated" answers and misreadings are genuine documentation gaps, not reviewer assumptions.

## Steps

1. Run the wrapper. It embeds the document in a clean-context headless `pi -p` run (no tools, no extensions, no context files, offline) and then verifies the answers' quotes against the document:

   ```bash
   scripts/fresh_read.sh modules/pi_agent/docs/features/guard-approvals.md /tmp/fresh_read/guard
   ```

   The model is the session default (the same local model as the interactive session), so the run never switches models.

2. Read the five answers:

   1. What is this document, and who is it for?
   2. What does it claim the system does (concrete mechanisms)?
   3. Which terms does it use without defining them?
   4. Which claims would a reader verify against the code or a dashboard?
   5. What would a reader try first to confirm it works?

3. Triage the answers. A fresh-reader answer is a **signal, not ground truth** (a model answer can itself be wrong), so every triage item ends in a human check:

   - `not stated` on something the reader should know: a context gap. Define the term or link to where it is defined.
   - Undefined terms (question 3): add a one-line definition or a link.
   - Claims to verify (question 4): check each against the code or the dashboard while you are here.
   - `UNVERIFIED` quotes: the model quoted words that are not in the document. Re-run once; if the same span recurs, the document is probably confusing or the model is confabulating: rewrite the section and re-read.

4. Re-run until the pass bar in the next section holds, then stamp the document's `last-verified` frontmatter with the date.

## Verify

- The wrapper prints `quotes checked / verified / unverified` and `questions answered (1-5): n/5`.
- Pass bar: **all** quoted spans exist in the document (whitespace-normalized, case-insensitive) and **all five** questions are answered (at least 4 numbered markers detected; read the fifth yourself).
- A failing run is a work item, not a pass with a note: fix the document, re-run.

## Related

- [pi_agent documentation overview](../pi-agent-overview.md) (where this protocol sits in the pipeline)
- `scripts/fresh_read.sh` (the wrapper this how-to describes)

## Prior art

This is the "test for understanding" pattern applied to documentation: the Feynman technique (explain to a newcomer to expose gaps) made mechanical, with formative-assessment as the pedagogical backing (Black and Wiliam, "Assessment and classroom learning," 1998). The quote-verification step is a hallucination guard: a model that quotes words the document does not contain answered from prior knowledge, which is exactly the failure mode this protocol exists to catch.
