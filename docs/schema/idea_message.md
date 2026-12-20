---
type: schema-doc
module: pi_agent
status: stable
location: server/models.py (class idea_message)
last-verified: 2026-10-31
---

# Table: `idea_message`

**Database table:** `pi_agent_idea_message`

**Purpose:** One message in an idea's saved clarification chat: the persistent record of the long-lived back-and-forth about an idea. Distinct from the idea's one-shot `body` (the original capture): this is the running conversation.

| Column | Type | Constraint | Description |
|---|---|---|---|
| `idea_message_id` | int (BigAutoField) | PK | primary key of table |
| `created_at` | datetime | auto | see [[base-model]] |
| `updated_at` | datetime | auto | see [[base-model]] |
| `idea_id` | ForeignKey | NOT NULL | The idea this message belongs to; deleting the idea cascades to all its messages. |
| `role` | varchar(16) | choices: user\|agent\|system, default 'user', NOT NULL | Who said it: the user, the agent, or a system note. |
| `content` | text | NOT NULL | The message text. |
| `parent_id` | ForeignKey | - | Thread grouping: a message that answers or follows up on an earlier question links to it (self-FK). Null for a root. |

**Related tables:** [[idea]] (parent idea).

**Notes:** A root (no `parent`) that reads as a pi question becomes its own answerable mini-chat. Answers and follow-ups nest under the same root, so each question is answered individually. Later questions get full idea context, so they don't contradict earlier ones (thread grouping, task #26).
