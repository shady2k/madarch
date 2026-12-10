# A run's refusal keeps its words, its repeat keeps a way forward, and a kind that ended stops waiting

Change: ALX-3148-review
Base: fc0cc37277e9d877e398be58e60840c3331e1008
Tasks: madarch-alx3148-run-journal-x6389
Kind: no-behavior

## Intent
The independent review of ALX-3148's run screen (PR #580) found four defects the change's own tests missed, and none of
them changes what the product promises — each one makes the page do what the words already say. «Результат по видам»
printed the engine's refusal sentence in the open while the run's own answer above it worded the refusal, because the
group carried the producer's reason and not its code; the code was recognised from any code in parentheses anywhere in
a sentence instead of from the plugin protocol's own envelope, so another failure that quoted a closure phrase was
worded as a closure refusal; «Повторить заполнение» opened the preparation of the run's kinds even when the run saved
none, and the preparation's empty state leads nowhere; and a group that failed, was skipped or was cancelled kept a live
bar and a done-of-zero count on a run that went on with another branch.

## Out of scope
- The run screen's layout and its bar, settled by the Designer's verdict (ALX-3435): every number of the row's shape
  stays as PR #580 landed it.
- The journal rows, the sidebar's growth count and the stand rebuild guide (ALX-3148 items 5, 7 and 8): only the refusal
  wording of item 5 is touched, and only where the group row repeated the engine's sentence.
- The catalogue, the frame's loading rule and the dependency graph (ALX-3148 items 1–3), which PR #579 carried.

## Rationale
The code is read where the engine writes it once, in the plugin protocol's envelope around a unit it did not extract.
An envelope naming a closure code this build words returns that code; an envelope naming any other failure returns no
code, and no phrase is tried afterwards — the engine said what failed, and the page must not substitute another
refusal's sentence for it. The phrase list stays as the reading for a record whose sentence carries no envelope, which
is how a refusal recorded before the protocol wrapped it is still worded. A group's own phase decides whether the group
is settled, beside the published state and the run's own end, so a run that still works on one branch no longer draws a
live bar over a branch that already failed. The repeat keeps its condition: the preparation opens with the run's kinds
only when the run saved some, and the catalogue otherwise, which is where the button led before the run screen learned
to keep a selection.

## Preserved contracts
- product-wiki/logs: the run page states a producer's own reason beside a kind's result, words a coded refusal in the reader's language and keeps the engine's sentence behind a disclosure; the group row now words the same code as the run's answer above it, and a kind in work still states its progress while a kind that ended states its phase
- product-wiki/presentation: a page is reached by its own address; a repeat of a fill still leads to the preparation with the run's kinds checked when the run saved them, and «Изменить состав» there still opens the catalogue with the same kinds checked

## Coverage
- product-wiki/logs: test
- product-wiki/presentation: test

## Blocking questions
None.

## Design and decisions
`src/knowledge/refusal-code.ts` parses the protocol's envelope alone: the text is folded, the marker `was not extracted (`
is looked up once, and the code inside it is read as it stands. A known closure code comes back; every other code comes
back as none, and the phrases are tried only for a sentence without an envelope. `groupResultOf` hands the group's
refusal code on, and `groupCauseWords` words it through `runRefusalWords` the way the run's own answer does, falling
back to the engine's sentence only for a code no locale covers.

`run.tsx` settles a group by its own phase — done, failed, skipped, cancelled, stopped — beside the published state and
the run's end, and the repeat chooses between the preparation of the run's kinds and the catalogue by whether the run
saved any public kind.

## Where it is seen

Kind: screen
Place: a served product's wiki — a run's page, its «Результат по видам» card and its «Повторить заполнение» button
Mockup: docs/prototypes/fill-run-review.md

1. A reader opens a run stopped by a closure refusal whose plugin closure is not one a madarch release carries: the run's answer and the kind's row in «Результат по видам» both word the refusal in the reader's language, and no local path and no closure hash stand in the open — the engine's sentence is opened with a press.
2. A reader opens a run stopped by another failure that quotes a closure phrase: the page states that failure's own words, never a closure refusal's translation.
3. A reader presses «Повторить заполнение» on a run that saved its kinds: the preparation opens with those kinds checked. On a run that saved none — a CLI run, an older record — the catalogue opens where the kinds are picked.
4. A reader watches a run whose kind already failed while another kind still works: the failed kind states its phase and draws no live bar, and the working kind keeps its count and its bar.

## DONE WHEN
A run stopped by a closure refusal words the refusal in the reader's language in «Результат по видам» as it does at the
top of the page, the engine's sentence with its path and hash staying behind a press; a failure that quotes a closure
phrase is stated in its own words; «Повторить заполнение» reaches the preparation only when the run saved kinds and the
catalogue otherwise; and a kind that failed, was skipped or was cancelled is settled on a run that still goes on.
