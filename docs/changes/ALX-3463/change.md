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
| `t(planLabels[label] ?? 'journal.noDescription')` | both sides of the fallback; the index of a table is not a key |
| `` t(`settings.roles.${role.role}`) `` | a word under the prefix `settings.roles.`; a template that starts inside its substitution has no prefix and is refused |
| `t('knowledge.source.failed', { message })` | the first argument only: the options object is values, never keys |
| `const say = (key, values) => t(key, …)` | a call to `say` is read as the `t` inside it, so another function name does not hide a key |
| `t(someVariable)` | refused as a call the check cannot read |

The three call sites that choose a word for the catalogue from a value the page read — a problem's sentence from the
code the engine sent, the evidence figures from `EVIDENCE_COUNTERS`, and a provenance sentence passed to
`provenanceParts` — stand in `UNREADABLE_EXCEPTIONS` with the keys or prefixes they can ask for, and those are checked
like any other. The list is a fence, not a baseline: a new unreadable call fails the build until it is read there.

`scripts/check-i18n-coverage.ts` walks the sources and reports `file:line: the key <key> is missing from <language>.json`;
`MADARCH_I18N_CHECK_ROOT` points it at a fixture repository, which is how the test runs the check end to end. `wiki/app`'s
`check` runs it beside `tsc` and the UI-kit check, and CI runs that command for the app
(`.github/workflows/ci.yml`, the `wiki/app` step).

The gate lives beside `check:ui` rather than inside `check:architecture` on purpose: an architecture rule's finding is
held against `.architecture/violations.json`, which `--update` may write, and a missing word is not debt to be recorded —
it is a page printing a key.

## Acceptance evidence

On this change's tree, on the agent host, with the repository's local guard for heavy runs:

- `tsc --noEmit` clean; `bun scripts/check-architecture.ts` green (327 findings, 327 listed, no new and no resolved entry);
  `check:ui` 0 violations; `check:tests` 0 violations; `check:catalog` no finding; `check:slow-tests` no finding, with the
  file's own measurement recorded in `test/single-file-timings.json` (2 983 ms).
- `wiki/app`'s `bun run check` green: `tsc --noEmit`, the UI-kit check (0 violations, 0 pages written by the app against a
  frozen 0) and the locale gate (124 interface files ask only for words both catalogues hold).
- `test/i18n-coverage.test.ts` 14 cases green, `bun test` of the app's `src/i18n.test.ts` and
  `src/i18n-product-language.test.ts` 11 cases green.

A box could not be placed for the reading (both eligible nodes were full: `agent-linux-01` with no CPU free,
`agent-linux-02` with 4.9 GiB of memory and its volumes taken by other runs' boxes), so the checks above ran on the agent
host under the repository's own `MADARCH_ALLOW_LOCAL_HEAVY` guard, which the host refuses otherwise. The full sharded
`bun test` is CI's, as usual.

## DONE WHEN

No key the interface asks for is absent from either catalogue; a key that is, or a call whose key cannot be read, fails
`wiki/app`'s `bun run check` and so CI; and the refusal is proved end to end on a fixture repository the test runs the
check against.
