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
- Building question rows a person did not ask about through the loop's Markdown files: those keep their own page.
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
- product-wiki/agent-questions: add — a question an agent opens through `open_question` stands in the Problems listing as a rule of its own in the wiki section, open while no person's answer stands and closed once one does, quoting the agent's words as written, naming the entity it is about and answering on the row itself through the one authored path; ownership is one fact read in one place — the attempt's own edge — which the page journal, a run's page and the listing each take their slice of; and a run's page names the questions its own attempts opened whether or not it ended for a cause, with a link to the page where a person answers and the person's answer once one stands.
- product-repository/catalogue-update: add — `madarch catalogue update` writes the starter rules an existing product's `madarch/catalog.yaml` does not declare and nothing else, keeping the product's own rules, thresholds and formatting, refusing a folder with no manifest and reporting a catalogue that cannot be parsed.

## Preserved contracts
- product-wiki/logs: the engine's own sentences stay behind the technical disclosure, the agent's text stands as written and marked quoted, and a run's page still says its next action in the reader's language.
- product-wiki/pages: a page is still composed for its route, and a problems page or a run's page is asked once per route.
- product-wiki/internationalization: every word the engine says on these two pages comes from the two catalogues, and neither page grows an English sentence of its own.
- product-wiki/result: a run still says, from its producers' own records, how it ended and why; the new questions card adds to that card and replaces none of it.

## Coverage
- product-wiki/agent-questions: test, mutation
- product-repository/catalogue-update: test, mutation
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
3. The person types the answer into the row's field and presses «Сохранить ответ»: it is written through the authored
   path, the row closes, and the open count falls by one.
4. A person runs `madarch catalogue update` in a product made before the rule existed: its `madarch/catalog.yaml` gains
   the rule, and «Проблемы» then shows the row it could not show before.
5. A person opens the run that asked the question: «Вопросы этого запуска» stands on the page — beside the cause when
   there is one, and on its own when the run published its entities and ended for no cause — with the agent's words
   marked as the agent's and a working link to the page where the person answers.
6. A person opens a run that asked nothing: no questions card stands on the page.

## Blocking questions
None.

## Design and decisions

**One projection** (`src/graph/questions.ts`) answers every question shape from one place: the product's binding
(`src/knowledge/question-projection.ts`, read through `SYSTEM_QUESTION`), the words and the answer field, and ownership
— the edge a question's agent attempt keeps (`system.agent-journal-question-attempt`), read once at the question end.
A question no attempt names is no agent's, whatever rows it carries or lacks. The page journal (`readPageQuestions`),
a run's page (`readRunQuestions`) and the Problems listing (`readWaitingQuestions`) take their slices of it; the
Problems listing reads the question kind in one statement — no page with a count per page — and meets the `about` edge
at the question end for the rows it shows alone, so a counter never pays for addresses it does not print.

**The answer is written where the row stands** (`wiki/app/src/components/problems.tsx`): the row carries the question's
kind and id (`Problem.answer`), the form reads the question's revision from the graph and writes the answer through
`/api/authored` — the one authored path a person's edit takes — then reads the listing again, so the row closes and
«Ждёт вас» falls by one. The run's page links there instead of to a vertex page with no form.

**The rule reaches existing products** by an explicit path (`updateProductCatalogue` in `src/product/manifest.ts`, the
command `madarch catalogue update`): the product's own catalogue gains the starter rules it does not declare, written in
the same style, with its own rules, thresholds and formatting untouched. A new product gets the rule with its starter
set; an existing one gets it by running the command, and the record says so.

**A run shows its questions whatever its end**: the card is the run's own (`wiki/app/src/components/run.tsx`), not part
of the explanation, so a run that published its entities and ended for no cause still shows what it asked.

## Acceptance evidence
At this change's commit, in a box on the cluster (image `madarch-3`, bun 1.4.2, the login user `debian`): `bun run
check` clean — `tsc --noEmit`, the architecture check (327 violations, all listed in `.architecture/violations.json`,
none gained), the UI-architecture check (0), the locale gate, the catalogue, workflows, slow-tests, quarantine, tests and SQL-budget
checks; `bun test test/problems-open-question.test.ts` (4 cases) and `bun test test/agent-journal-projection.test.ts`
(12 cases, one of them this change's); and in `wiki/app`: `bun install --frozen-lockfile`, `bun run check` and
`bun test` (457 cases in 59 files, all pass).

The same two test files fail against the base commit's own sources and the base catalogue (4 of 4 listing cases, and
the run-page case of `command-pages.test.tsx`), which is how the change is proved to be what makes them pass.

One case of `test/agent-journal-projection.test.ts` (`300 distinct file targets use the indexed assertion
attachments after a merge`) hits its own 30-second read deadline on a loaded box; it fails the same way at the base
commit `ba35269c6` on the same box, and passes alone on a quieter one in 16.2 s — the load of the machine, not this
change, and it names no part of this diff.

## DONE WHEN
A question an agent opened through `open_question` stands in the Problems listing as its own rule with the agent's
words and the entity it asks about, links the page where a person answers it, and counts in «Ждёт вас» until the
answer stands; and the run that asked it names the question on its own page beside the cause it ended for.
