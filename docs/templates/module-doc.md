---
type: module-doc
module: <module name>
status: draft
location: <where the module's code lives>
last-verified: <YYYY-MM-DD>
---

# <module> : module documentation

One paragraph: what the module is and who uses it. Assume the reader has
never seen the code.

## Start here

| If you want to ...          | Read                            |
| --------------------------- | ------------------------------- |
| understand the whole system | `<module>-architecture.md`      |
| run the tests               | `how-tos/run-<module>-tests.md` |
| add a common kind of change | the matching `how-tos/` doc     |

## Types of docs in this folder

- **`api/`**: the surfaces other code calls.
- **`features/`**: the behaviors, and why they work the way they do.
- **`how-tos/`**: task-oriented recipes with a verify step.
- **`reference/`**: shared facts, like environment variables.
- **`schema/`**: one doc per database table.
- **`templates/`**: the starting point for a new doc of each type.

## Conventions

- Filenames are module-unique. Prefix them with the module name.
- Copy the matching template before writing a new doc.
- `status: draft` until a fresh reader has passed it.
