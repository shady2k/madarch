# The interface asks for no word the catalogues cannot answer

Change: ALX-3463
Base: 84f7ca34b81e207b88d3672a812713b07401b6ee
Tasks: madarch-alx3463-locale-coverage-gate-99z1y
Kind: no-behavior

## Intent

A reader met raw localisation keys on the stand: the prepare, role-first, problems, run and settings screens asked for
`common.saving` and `common.actionInProgress` in 28 places — a button's text, its disabled reason, and what a screen
reader is told — and neither catalogue held either key. Both are words in English and in Russian now.

Nothing in the build could notice the class. `i18n-text` (`scripts/check/architecture/gates.ts`) already refuses literal
UI text, so every visible string goes through the catalogue; a key the catalogue does not hold passed that gate and
reached the reader as itself. This change adds the missing half: the key a page asks for is held against both catalogues
statically, in the build.

## Out of scope

- The wording of any page, in either language: this change adds the two words the screens were already asking for and changes no other sentence, so the product's own copy stays as it is.
- The other keys the gate now reads: every one of them is already held by both catalogues, and a key added later is that change's own to write.
- A runtime test of the interface's text in a browser: the check is static and the existing `src/i18n.test.ts` is the runtime's own proof of the catalogues, so no browser case is added here.

## Rationale

A behaviour change was not made: the requirement the interface already carries — every app-owned visible string shall use the selected catalogue — is what the reader met broken, and this change makes the app meet it. The words `common.saving` and `common.actionInProgress` are the sentences the screens were written to say; no new behaviour, no new surface and no new decision arrives with them. What is new is the gate, which turns a requirement nobody checked into a build failure, and a gate is supporting work.

## Preserved contracts

- product-wiki/internationalization: the two catalogues still hold the same message keys, one language's selection and the product language's adoption are unchanged, and no visible sentence changes — the two added words are the ones the screens were already asking for.

## Coverage

- product-wiki/internationalization: test

## Where it is seen

Kind: command
Place: the wiki app's own check, `cd wiki/app && bun run check`, which CI runs on every push

1. A page asks `t('common.saving')` and a catalogue lacks the word: the command prints
   `wiki/app/src/components/prepare.tsx:102: the key common.saving is missing from ru.json` and exits 1, so the build stops
   before the reader can meet the key.
2. The same tree with the word in both catalogues: the command prints
   `124 interface files ask only for words both catalogues hold` and exits 0.
3. In the served wiki, a reader opens the prepare, problems, run or settings screen and presses a button that is disabled
   while an action runs: the reason beside it is «Дождитесь завершения текущего действия.» or its English sentence, never
   `common.actionInProgress`, and the same holds for what a screen reader is told.

## Design and decisions

`scripts/check/architecture/i18n.ts` reads the syntax tree of every page under `wiki/app/src` (`typescript-api`, as
`check:ui` does) for the key of `t(...)`, `i18n.t(...)` and a helper that forwards to `t`. No pattern over the text and no
model: the shapes a page writes decide what is checked.

| A call site | What is checked |
| --- | --- |
| `t('knowledge.source.open')` | the key is a word in both catalogues, or one of its numbered plural forms (`prepare.fieldsN_one`, `_few`, `_many`, `_other`), which i18next asks for by the bare key |
| `t(option === 'true' ? 'authored.true' : 'authored.false')` | both branches; the value the condition compares is not a key |
| `t(busy ? 'common.saving' : someVariable)` | both branches, and a branch the check cannot read is refused — a word on the other side never buys a pass |
| `t(planLabels[label] ?? 'journal.noDescription')` | both sides of the fallback, and every word of a table the file declares (`planLabels`); a table the check cannot see into is refused |
| `` t(`settings.roles.${role.role}`) `` | the whole mask of the template's literal parts, `settings.roles.*`; recall the tail too (`` t(`${role}.typo`) `` asks for a mask ending in `.typo`), and a template with no `.` before its first substitution is refused |
| `t('knowledge.source.failed', { message })` | the first argument only: the options object is values, never keys |
| `const say = (key, values) => t(key, …)` | a call to `say` is read with the caller's argument in place of `say`'s parameter, so another function name does not hide a key; the wrapper's own body is no call site |
| `` const state = (key) => t(`kit.${key}`) `` | `state('colours')` asks for `kit.colours`, and `state(name)` for the mask `kit.*` |
| `const { t: translate } = useTranslation()`, `const fixed = i18n.getFixedT(null)`, `i18n.t(…)`, `<Trans i18nKey="…" />` | all read as the page asking for a word; a dynamic `i18nKey` is refused |
| `t(someVariable)` | refused as a call the check cannot read |

One call site chooses a word for the catalogue from a value the page read — the evidence figures of
`EVIDENCE_COUNTERS` in `components/logs.tsx` — and stands in `UNREADABLE_EXCEPTIONS` with the keys it can ask for, and
those are checked like any other. An exception names one place, `file:line: callee(argument)`: the same call moved a line
later is refused again, and an entry no refused call stands for any more is itself a finding, so the list cannot outlive
what it stood for. `components/relations.tsx` now hands `t` to `provenanceParts` directly, so no exception is needed
there.

`scripts/check-i18n-coverage.ts` walks the sources in code-point order and reports
`file:line: the key <key> is missing from <language>.json`, `no word of the mask <mask>` for a template, and
`the key of <call> cannot be read statically`; a root with no `wiki/app/src`, or with no interface file in it, fails
rather than reporting that nothing asks for words. `MADARCH_I18N_CHECK_ROOT` points it at a fixture repository, which is
how the test runs the check end to end. `wiki/app`'s `check` runs it beside `tsc` and the UI-kit check, the root's
`bun run check` runs it as `check:i18n` beside `check:ui`, and CI runs the app's command for the app
(`.github/workflows/ci.yml`, the `wiki/app` step).

The gate lives beside `check:ui` rather than inside `check:architecture` on purpose: an architecture rule's finding is
held against `.architecture/violations.json`, which `--update` may write, and a missing word is not debt to be recorded —
it is a page printing a key.

## Acceptance evidence

On this change's tree, read in box `alx3463` (`agent-linux-02`, 6 vCPU, 12 GiB, image `madarch-3`, bun 1.4.2):

- the root's `bun run check` green, now including `check:i18n` beside `check:ui`: `tsc --noEmit` clean;
  `check:architecture` 327 findings, 327 listed, no new and none resolved; `check:ui` 0 violations; `check:i18n` 124
  interface files asking only for words both catalogues hold; `check:tests` 0 violations; `check:catalog`,
  `check:workflows`, `check:quarantine` and `check:slow-tests` no finding; `check:sql-budget` 10 pass.
- `wiki/app`'s `bun run check` green: `tsc --noEmit`, the UI-kit check (0 violations, 0 pages written by the app against a
  frozen 0) and the locale gate (124 interface files ask only for words both catalogues hold).
- `test/i18n-coverage.test.ts` 26 cases green, each shape of a call and each refusal among them; its single-file
  measurement, written by `bun run test --only test/i18n-coverage.test.ts --timings=test/single-file-timings.json
  --update-timings`, is 14 928 ms in `test/single-file-timings.json`; `bun test` of the app's `src/i18n.test.ts` and
  `src/i18n-product-language.test.ts` 11 cases green.
- the review's four ways past the gate were read again on this tree and each now fails the check, with a case of its own
  in the test: a word on one branch of a fallback no longer buys a pass for the other
  (`t(busy ? 'common.saving' : someVariable)` is refused), a wrapper's call site is read with its own literal
  (`state('absent')` asks for `kit.absent`), a suffix after a substitution is part of the mask
  (`` t(`settings.roles.${role}.typo`) `` is refused), and a root with no interface sources fails instead of reporting
  that nothing asks for words.

The full sharded `bun test` is CI's, as usual.

## DONE WHEN

No key the interface asks for is absent from either catalogue; a key that is, or a call whose key cannot be read, fails
`wiki/app`'s `bun run check` and so CI; and the refusal is proved end to end on a fixture repository the test runs the
check against.
