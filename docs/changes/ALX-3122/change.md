# The catalogue's filters are the page's own state, and the fill's words are the reader's

Change: ALX-3122
Base: 05f0cde393d2d46d24043adfbf5c6be512e6dc4f
Tasks: madarch-alx-3122-catalogue-filters-words-4j33b
Kind: behavior

## Intent
The owner's live fill on the stand (07.12.2026) found the entity catalogue unusable while searching: every letter emptied
and rebuilt the page and the focus left the search box, because the catalogue's own address sync dispatched a synthetic
`popstate` that the frame read as a page load. The same walk found the preparation and run pages carrying technical
strings — raw kind keys (`1. product-profile`, `6. code.blob`), a field list mixing Russian and English names, the fill
command's English skip reasons, an adapter's English explanation in «Кто заполнит», and a «no agent work» line printed
while the run was still planning.

This change makes a page's own state — the catalogue's filter slice — no part of the route the page is composed for: a
filter writes the address bar and the tab in front, and the page keeps the answer it already holds, its rows and the
reader's focus. Everything else an address carries (a template's declared variables, a run's id, `lang` and `role`) still
composes and asks the page. The fill plan now names every kind with the words its declaration gives and carries a code
beside each unfilled kind's English reason; the preparation panel and a run's page say that code in the reader's language,
and a live run that holds no saved exchange yet says the exchange is still to come.

## Out of scope
- The catalogue's data, its index and the plan's planning: only the words a kind and a skip are named by.
- A field's name where the product declares none: `fieldLabel` keeps its humanized fallback, and the starter catalogue's
  unlabelled fields are the product data's own debt, not this change's.
- The working stand: this change only states it, and no rebuilt stand is part of the change.

## Rationale
The catalogue's slice is a reader's filter over data the page already read, and ALX-3088 put it in the address so a reload
and a Back return to it. Asking the graph again for a word typed into a box is both slow and destructive: it remounts the
page, loses the focus and flashes the shapes. The address therefore answers two questions — what page stands here (its
route) and what the page's own state is (its slice) — and only the first asks the graph. A name belongs to the product's
declaration; only a kind the product names nowhere is the engine's own (the run's internal prerequisite) and stays out of a
reader's line.

## Changes to requirements
- product-wiki/entity-catalogue: a search or filter press writes the page's address without re-asking it, keeping the rows, the counters and the focus, and keeps the path and every parameter the slice does not own; the tab in front keeps its name and no other tab comes forward.
- product-wiki/presentation: a kind stands on the preparation panel and on a run's page under the name its declaration gives in the reader's language, whether or not the sidebar lists it, a field under the label its declaration gives, and a skipped kind states its reason in that language by the plan's code.
- product-wiki/acp-agent: an agent whose authorization madarch cannot determine shows the page's own sentence, never the probe's English explanation.
- product-wiki/logs: a run page says a live run's exchange is still to come, and only a finished run says it held no agent work.

## Preserved contracts
- product-wiki/pages: a page is still composed and asked once per route, and a template's declared variables, an entity's id, a run's id and `lang`/`role` still move it.
- product-wiki/live: a change notice still reads the page in front again, whatever its filters say, and never the page a reader left.
- product-wiki/result: a run's page still reads its own plan for the names of its plugins and, now, of its kinds.

## Coverage
- product-wiki/entity-catalogue: test
- product-wiki/presentation: test
- product-wiki/acp-agent: test
- product-wiki/logs: test
- product-wiki/pages: test
- product-wiki/live: test
- product-wiki/result: test

## Where it is seen

Kind: screen
Place: a served product's wiki — the entity catalogue at `/p/catalogue` (and the old `/p/fill` entry point), «Подготовка запуска», a run's page and the settings page's agents
Mockup: docs/prototypes/catalogue-live-filters.md

1. A reader types a word into the catalogue's search: the rows, the area counters and the counter line answer letter by letter, the focus stays in the box, the table stands as the same element, and no page load stands between the letters.
2. A reader presses a filter, the navigation's catalogue address or Back: the page keeps the answer it holds and follows the slice its address now names, the tab in front keeps its name, and a `lang` the address carried stays.
3. A reader opens «Подготовка запуска» in a Russian wiki: every kind — the ones the left menu leaves out too — and every skipped kind stand in Russian words, and «Кто заполнит» holds no English explanation of an adapter, only the page's own sentence and a sign-in reference.
4. A reader opens a run that is still going: the agent card says the saved exchange appears when the call finishes; only a finished run says it held no agent work.

## Blocking questions
None.

## Design and decisions
The address is split at one point: `routeOf` in `wiki/app/src/address.ts` answers what the page is composed for, and only
the catalogue's filter parameters (`q`, `area`, `taken`, `fill`, `records`) are left out of it — every other address stays
its own route, so the logs page's `q` and `level`, a run's id, a search's `text` and a journal's `run` move a page exactly
as they did. The frame composes, asks and remembers the answer against that route, so a filter press leaves the answer in
place; the catalogue writes its slice through the frame's `quiet` address, which updates the address bar and the tab in
front and nothing else. A press that moves the address without moving the route — the menu's own catalogue address, a Back
within the page — is dispatched as one `madarch:address` event, and the page that keeps its state in the address follows it
without a read. A section rendered outside the frame (a test harness, a page built by hand) writes `history` itself, as
before.

The words come from the plan: `fillPlanView` copies each kind's declared labels into `FillPlanKind.labels` and states a
`code` (with the prerequisite or input it names) beside every skip's English `reason`, which stays for `madarch fill` and
the logs. The wiki reads the labels first — a kind the sidebar leaves out is still named — and shows the key only where the
product names the kind nowhere, which is how the run's internal prerequisite stays out of a reader's line. `kindName` in
`plan-words.ts` holds that order, and `fieldLabel` is untouched. An agent's authorization signal is now a reference only (a
file, an environment variable or a helper): an undetermined state has none, and the page's own sentence carries it.

## Acceptance evidence
Read on this machine (linux, bun 1.4.4) at this change's commits: `bunx tsc --noEmit` at the repository root and in
`wiki/app` (clean); `bun run check:architecture` (396 findings, all listed in `.architecture/violations.json`); the wiki
app's UI-architecture check (0 violations) and its `bun test` (395 cases in 53 files, all pass) and `bun run build`;
`MADARCH_SKIP_PERF=1 bun test test/fill-plan-words.test.ts test/plugin-fill-declarations.test.ts
test/catalogue-only-contracts.test.ts test/product-root-precondition.test.ts` (54 cases, all pass).

The browser acceptance, in the built app and real Chromium (`MADARCH_WIKI_E2E=1 CHROME=<nixpkgs chromium>`), the two cases
of `test/wiki-catalogue-e2e.test.ts` this change adds: a word typed letter by letter into `/p/catalogue` keeps the focus in
the box for every letter, keeps the page and the box as the same elements, sends no GraphQL operation, carries the word in
the address, and answers the navigation's catalogue link, Back and forward without a read; the old `/p/fill` address types
the same way, keeps its path and sends no operation. Both passed twice in a row.

Three failures outside this change's files are the machine's own: `test/plugin-fill-files.test.ts`,
`test/applicability-rerun.test.ts` and `test/fill-selection.test.ts` fail at this change's base commit `05f0cde39` in a
clean checkout of this machine too — the first needs a cgroup delegated to plugins (the sandbox refuses the unit) and the
last two fail on the same run and error shapes at the base. The other four cases of `test/wiki-catalogue-e2e.test.ts` (the
sidebar row's outline) predate this change and fail on their own stale address: they open `/catalogue`, which no longer
names a page since the catalogue moved to `/p/catalogue`, and they name no part of this change's diff. The box run of the
whole suite is the stage's acceptance, not this record's.

## DONE WHEN
A reader typing into the catalogue's search sees the rows and the counters answer letter by letter with the focus in the
box and no page load; a press on a filter, on the menu's catalogue address or on Back leaves the page's answer standing;
the preparation panel names every kind by its declaration's words in the reader's language and says every skip's reason in
that language; a run's page names its kinds the same way and says a live run is waiting for its agent; and no adapter's
English explanation stands in «Кто заполнит» or the settings page.
