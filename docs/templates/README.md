---
type: reference
module: pi_agent
status: stable
location: modules/pi_agent/docs/templates/
last-verified: 2026-11-06
---

# Doc templates

One template per doc type in this module. Copy the template that matches the
doc you are writing, fill in the sections, and delete the placeholder text.
The filled doc must pass `scripts/lint_docs.sh` before it is done.

| type (frontmatter) | template         | Diataxis kind     |
| ------------------ | ---------------- | ----------------- |
| `module-doc`       | `module-doc.md`  | explanation       |
| `feature-doc`      | `feature-doc.md` | explanation       |
| `api-doc`          | `api-doc.md`     | reference         |
| `schema-doc`       | `schema-doc.md`  | reference         |
| `how-to`           | `how-to.md`      | how-to            |
| `reference`        | `reference.md`   | reference         |

Conventions baked into every template:

- Frontmatter carries `type`, `module`, `status`, `location`, and
  `last-verified`. Keep it current when the doc changes.
- `**Summary:**` opens every doc. It names the content, not the format.
- No em or en dashes in prose. Use a colon, comma, period, or the word "to"
  for ranges.
- Sentences stay under 40 words. Split at the verb, not the conjunction.
- Every claim that names a file or function must be checkable against the
  code on the same day.
