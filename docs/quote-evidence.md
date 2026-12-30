# Requirements from reported quotes

ALX-5770: A `quote` is an immutable record of what an agent reports a person said, not a verified transcript. `author` and `context` (include the date, when known) are reported by the client; `captureVia` and `reportedBy` come from the call audit. A future chat integration must supply its own trusted message binding rather than treating free-text context as one.

Submit these ordered writes in one `graph.apply-evidence` request:

| Write                       | Input and label                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `quote.create`              | `requestId`, exact `text`, `author`, `context`; label `quote`                                                                         |
| `statement.create`          | Agent-authored, `proposed` interpretation, `support: unverified`, `fragmentField: statement`, fragment digest; label `interpretation` |
| `statement.relation.link`   | `grounded-in` from `@local:interpretation:statement` to `@local:quote:quote`, `evidence: "quote"`                                     |
| `requirement.create`        | `status: draft`, matching `statement` text, `evidence: "@local:interpretation:statement"`; label `requirement`                        |
| `requirement.relation.link` | `has-statement` from `@local:requirement:requirement` to `@local:interpretation:statement`, with that statement as evidence           |

Every write needs a `requestId`. The fragment digest uses the normal statement fragment normalization; the quote approval binds the raw reported text separately. After commit `entities.requirement` contains the ID and workspace-relative `href`. Later statements can use the existing quote ID. The quote does not establish unrelated facts.

In an interactive workspace-owner session, changing the requirement to `active` accepts its matching proposed interpretation in the same transaction and binds the exact quote digest in the owner approval. Other publication constraints (for example `partOf`) still apply. The original report never changes; confirmation applies to its use for this requirement, not to every interpretation grounded in that quote.
