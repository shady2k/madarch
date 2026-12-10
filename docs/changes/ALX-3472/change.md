# A question an agent opens is one the person sees, on the Problems page and on its run's card

Change: ALX-3472
Base: 84f7ca34b81e207b88d3672a812713b07401b6ee
Tasks: madarch-glytb
Kind: behavior

## Intent
The owner's live run on the stand (`fill-20261210T063401705Z`, 10.12.2026) filled «Термины» (`doc.term`). The
`Домены` agent read `README.md` and the domain spec, decided it could not settle the product's business domains, and
abstained — and opened a question on the product entity through `open_question`, which is the loop's own way of asking
a person. The person saw nothing to answer: `/api/problems` answered 161 problems and every one of them was
`large-file`, the side navigation's «Ждёт вас» counted those 161 and not the question, and the run's page said
`required producer … abstained` as one technical sentence with nothing to open. The agent's question lived only in
the graph, and the answer it waited for was never given.

This change makes the question reach the person where the failure is shown. The Problems listing reads the questions
an agent opened that nobody answered, as a rule of its own in the wiki section, with the agent's own words, the entity
it asks about and the question's page where the person answers it; the run's own page names the questions its own
attempts opened, beside the cause that stopped the run. No second mechanism: the listing reads the same answer field
the journal already reads, and a run follows the attempt's own link edge.

## Out of scope
- Why `doc.term` was skipped when `domain` abstained, and what a run records about a required parent that produced
  nothing: the Architect's decision on the optional dependency boundary of the graph and the dev card that implements
  it (siblings of this task), not this change.
- The question's own answering surface: this change links the question's page where the person answers; it does not
  add a form there.
- Why the `Домены` agent spent 1.14M tokens, and the agent's abstention policy.
- Whether the agent's words should ever be translated: they are shown as written, and nothing here translates them.

## Rationale
The engine's rule is that a reader's page says in the reader's language only what the engine itself says; text the
agent wrote stands as it was written and is marked as such (the `logs` requirement's own rule). A question is a vertex
of the product's question kind: the journal already lists the ones a page has, with a link to the question, and the
lesson there is reused rather than repeated. The listing's own read is the answer field, so the listing and the journal
cannot disagree about one question: empty means open, and a person's answer closes the row. A run's questions are the
ones its own attempts opened — the journal's link edge from the question to the attempt — so a run never borrows a
question another run asked, and the page never walks the whole question kind for one run.

## Changes to requirements
- product-wiki/agent-questions: add — a question an agent opens through `open_question` stands in the Problems listing as a rule of its own in the wiki section, open while no person's answer stands and closed once one does, quoting the agent's words as written and naming the entity it is about, with the question's page linked wherever the person answers it, counted in the open total «Ждёт вас» shows; and a run's page names the questions its own attempts opened beside the cause, with the same words, the same link and the person's answer once one stands.

## Preserved contracts
- product-wiki/logs: the engine's own sentences stay behind the technical disclosure, the agent's text stands as written and marked quoted, and a run's page still says its next action in the reader's language.
- product-wiki/pages: a page is still composed for its route, and a problems page or a run's page is asked once per route.
- product-wiki/internationalization: every word the engine says on these two pages comes from the two catalogues, and neither page grows an English sentence of its own.
- product-wiki/result: a run still says, from its producers' own records, how it ended and why; the new questions card adds to that card and replaces none of it.

## Coverage
- product-wiki/agent-questions: test, mutation
- product-wiki/logs: test
- product-wiki/pages: test
- product-wiki/internationalization: test
- product-wiki/result: test

## Where it is seen

Kind: screen
Place: a served product's wiki — the Problems page at `/p/problems` (the rows «Ждёт вас» counts) and a fill run's own page, `/p/run` with the run's id
Mockup: docs/prototypes/agent-question-in-problems.md

1. A person opens «Проблемы» on a product whose agent asked a question and left it unanswered: one row stands under
   «Вопрос агента без ответа», quoting the agent's own words, naming the entity the question is about, and the open
   count includes it.
2. The person presses «Где» on that row: the question's page opens, where the answer is written.
3. Once the answer stands, the row is closed and the open count falls by one.
4. A person opens the run that asked the question: «Вопросы этого запуска» stands beside the cause the run ended for,
   with the agent's words marked as the agent's and a working link to the question.
5. A person opens a run that asked nothing: no questions card stands on the page.

## Blocking questions
None.

## Design and decisions
The product's question binding is read once, in `src/knowledge/question-projection.ts`, through the engine's own kind
name (`SYSTEM_QUESTION`), so no engine module spells the product's word for a kind or a field of it.

The listing (`src/loop/views.ts`, `listProblems`) reads the question kind's page and keeps the questions that carry no
file of their own — a question the loop writes from Markdown carries one, and it stays on its own page — quoting the
text field and closing the row on the answer field. The entity each question is about comes from the binding's own
`about` edge, read once for all questions; a question whose entity cannot be read names its own words as the place
instead, and a reader that holds no edge read says so in a note rather than showing a page without entities.

The rule is the catalogue's (`wiki.open-question`, the wiki section, `code-smell`/`major`, the `wiki` predicate): the
listing drops a rule the product does not declare, so a product that wants no such row switches it off, and the page
words it from its locales like every other rule.

A run's page (`src/knowledge/fill-runs.ts`, `readFillRunDetail`) reads the questions through
`readRunQuestionsIn` (`src/graph/agent-journal-read.ts`): the attempts whose `run_name` is this run, their own
`system.agent-journal-question-attempt` links, and the question records those links name, read against the product's
graph contract because a product kind's properties are disputable. A listing reads none of it.

The app (`wiki/app/src/components/run.tsx`) draws the card from the run's own answer, and the Problems page draws the
row from the listing it already reads; no page asks the graph for a question twice.

## Acceptance evidence
At this change's commit, in a box on the cluster (image `madarch-3`, bun 1.4.2, the login user `debian`): `bun run
check` clean — `tsc --noEmit`, the architecture check (327 violations, all listed in `.architecture/violations.json`,
none gained), the UI-architecture check (0), the catalogue, workflows, slow-tests, quarantine, tests and SQL-budget
checks; `bun test test/problems-open-question.test.ts` (4 cases) and `bun test test/agent-journal-projection.test.ts`
(12 cases, one of them this change's); and in `wiki/app`: `bun install --frozen-lockfile`, `bun run check` and
`bun test` (457 cases in 59 files, all pass).

The same two test files fail against the base commit's own sources and the base catalogue (4 of 4 listing cases, and
the run-page case of `command-pages.test.tsx`), which is how the change is proved to be what makes them pass.

One case of `test/agent-journal-projection.test.ts` (`300 distinct file targets use the indexed assertion
attachments after a merge`) fails inside the two-file run on this box's 2 vCPU and passes alone in 16.2 s: the load of
the machine, not this change, and it names no part of this diff.

## DONE WHEN
A question an agent opened through `open_question` stands in the Problems listing as its own rule with the agent's
words and the entity it asks about, links the page where a person answers it, and counts in «Ждёт вас» until the
answer stands; and the run that asked it names the question on its own page beside the cause it ended for.
