# The command scripts read their flags with `node:util`, not with their own loops

Change: madarch-cli-commander-parseargs-sjasq
Base: 783d5611992d04cf75c64586943329959fad1a34
Tasks: madarch-cli-commander-parseargs-sjasq
Kind: no-behavior

## Intent
Ten command scripts read their own arguments: `scripts/check-architecture.ts`, `check-tests.ts`,
`check-sql-budget-base.ts`, `check-workflows.ts`, `check-catalog.ts`, `check-slow-tests.ts`,
`run-tests.ts`, `plugin-deps.ts`, `check-ui-architecture.ts` and `build-binary.ts` each walked `argv`
with an index and their own rules for `--flag value`, for a flag whose value is missing and for a word
they did not know — and `scripts/madarch.ts` found its two internal words with `indexOf`. The walks
agreed on nothing: `--flag=value` was a flag a value belongs to in `build-binary.ts` and an unknown
argument everywhere else, and `plugin-deps.ts` asked `process.argv.includes('--check')`, so any other
word — `--help` included — fell through to the install and exited 0.

Every one of the ten now reads with `node:util`'s `parseArgs` (`strict: false` with `tokens: true`), so
the library reads the words and each script keeps only its own words for a refusal. Behaviour is
preserved one for one: the same flags, the same defaults, the same exit codes and the same usage lines;
`test/e2e/script-arguments.test.ts` pins every script's `--help` text whole and the refusal of a word it
does not know, the word written whole (`--typo=value`, not `--typo`).

The review of the first revision found that the entry's own words had overreached and that
`run-tests.ts` forwarded tokens instead of words, and the revision settles each of them:

- **A forwarded word is the caller's word, not the token's.** `run-tests.ts` hands `bun test` the word
  the caller wrote, taken from `argv` by the token's index, once per written word: `parseArgs` reads
  `-t=Smoke` as seven short-flag tokens with one index, and forwarding the tokens reached `bun test` as
  `-S` and stopped the run.
- **A control word takes no value.** `--dry-run=false` and `--slow=1` are not the runner's control words;
  they go to `bun test` as written, as they did before, so a run with a failing case still fails.
  `--only` names a file and takes its value however it is written, with a space or with `=`.
- **The entry's two internal words stay internal.** `--plugin-entry` is read only as the first word, so
  `madarch --help --plugin-entry` is the help the command line answers; and the role the entry labels the
  start-up with is the dispatcher's own word, read by one reader both use (`src/product/role-word.ts`), so
  `--role=fill` names no role here and no role there, instead of a label the dispatcher never acts on.

## Rationale
An argument reader is the kind of code a standard library already ships, and this one is the
`node:util` `parseArgs` every Bun and Node process carries: `type: 'string' | 'boolean'`, `multiple`,
`short`, `--flag=value`, a token stream in the caller's order and `--` as a terminator. The project's
rule is that hand-written code does not stand where a mature library answers (owner, 2026-12-07), and a
fifth spelling of "the value is missing" is where a usage error and a silent default drift apart.

The scripts keep their own words because a parity claim is about the words a person reads: the
architecture check refuses with `scripts/check-architecture.ts:1: the argument "--nope" is not one this command knows;
--help lists them` and the SQL budget check answers the same case with its usage text and exit 2, and
both are today's answers. `parseArgs` reads; the script decides what a refusal says.

## Out of scope
- **The public command line is not migrated.** `src/product/cli.ts` keeps its own command, flag and help
  reader (1 501 lines against 1 499 before, the four lines of the role block moving to
  `src/product/role-word.ts` and its import arriving), because `ALX-3153` still removes `serve`, `demo`,
  `fill-stages` and the dead HTTP routes, and moving commands onto Commander now would rewrite what that
  slice deletes. The public CLI takes Commander in its own slice, after `ALX-3153`, when the set of
  commands is the one that stays. `commander` is therefore not added to `package.json` in this change.
- The scripts this change does not convert still read their own words, and each is named here rather
  than silently left: `build-npm-package.ts`, `build-formula.ts`, `test-coverage-diff.ts`,
  `clean-install-walk.ts`, `summarize-slow-tests.ts`, `write-sha256.ts` and
  `generate-disk-languages.ts`. The last four are not commands a project check runs; the two build
  scripts that pack a release are the next slice's, together with the public CLI.
- `scripts/check-quarantine.ts` and `scripts/run-quarantine.ts` take no argument at all and are not
  touched.

## Preserved contracts
- product-repository/draft: `madarch init` still reaches the command reader with the words the caller wrote, and the entry reads only `--role` and `--plugin-entry`, so `test/init-language.test.ts` keeps every case and its flags.
- fill-orchestrator/host: the api and the fill role are still chosen by `--role api|fill` before the command graph loads, by the dispatcher's own word, and the start-up is labelled with exactly that role; a process without it is still the launcher, and `--plugin-entry` still runs the module a plugin host names when it stands first; `test/startup-trace.test.ts` and `test/startup-trace-boundaries.test.ts` keep their cases and gain the `--role=fill` one.
- release-binary/version: `scripts/build-binary.ts` still reads `--version`, `--os`, `--arch` and `--out` with the same defaults and the same refusals, so the artifact it names and the version it embeds are unchanged; `test/clean-install.test.ts` keeps its Windows arm64 refusal by name.

## Coverage
- product-repository/draft: test
- fill-orchestrator/host: test
- release-binary/version: test

## Where it is seen

Kind: internal
Place: `scripts/`, the checks and the scripts a person and CI run

Reason: these are the repository's own commands; the product's command line, its wiki and its graph carry no change, and a person running them sees the same flags, the same help and the same refusals.

1. `bun scripts/check-architecture.ts --help` prints the architecture check's help, exit 0.
2. `bun scripts/check-catalog.ts --nope` refuses `--nope` by name, exit 2, and writes no temporary
   product.
3. `bun scripts/plugin-deps.ts --nope` refuses it, exit 2, and installs nothing; `--help` names its
   one flag instead of installing.
4. `bun run test --only test/e2e/run-tests.test.ts --shard=1/1 --timings=t.json` forwards `--shard=1/1`
   and `--timings=t.json` to `bun test` unchanged and adds the hang guard.
5. `madarch --plugin-entry` with no module still exits 2 with `madarch: --plugin-entry names the module
   to run, and none was given`, and `madarch --role fill --home /tmp/products` still starts the fill role.

## Design and decisions

**Tokens, not values.** Each script asks for `tokens: true` and walks the tokens: `kind` is `option`,
`positional` or `option-terminator`, `name` is the flag without its leading dashes, `rawName` is the
word the caller wrote and `inlineValue` says whether the value came after `=` or after a space. That is
what preserves two things a `values` map loses: the order `run-tests.ts` must forward, and the difference
between a flag whose value is missing (`--base` as the last word — `values.base` is `true`, not a string)
and a flag whose value is the empty string (`--base ''` — a string, and the value today's readers
accept).

**`strict: false` on purpose.** Under `strict: true` the library itself decides what an unknown option
says and what a missing value says, and both would replace each script's own sentence and stream. Under
`strict: false` an unknown option is still a token with its name, so the script refuses it in its own
words, and an option the script forwards (`--shard=1/2` in `run-tests.ts`) is neither consumed nor
reordered.

**Four answers this change makes deliberately different**, each because the old answer was the defect:

| case | before | after |
| --- | --- | --- |
| `plugin-deps.ts` with a word it does not know | installed the packages, exit 0 | refuses the word, exit 2 |
| `plugin-deps.ts --help` | installed the packages, exit 0 | prints `usage: bun scripts/plugin-deps.ts [--check]`, exit 0 |
| `check-ui-architecture.ts --help`, `build-binary.ts --help` | usage error, exit 2 | prints the usage line, exit 0 |
| `--flag=value` in a check script | unknown argument, exit 2 | accepted, as `build-binary.ts` already accepted it |

`run-tests.ts` reads a `--` terminator as the terminator it is: the words after it are forwarded, not
read as the runner's own flags (before, a `--slow` after `--` still chose the slow list). No workflow,
script or person calls these commands with `--`.

**A forwarded word is the written word.** The runner hands `bun test` everything that is not its own, and
it takes each word from `argv` by the token's `index`, once per index: the token stream orders and
locates the words, and `argv` keeps them exactly as the caller wrote them. Forwarding the token instead
reassembled `-t=Smoke` from seven short-flag tokens as `-t -= -S -m -o -k -e`, which `bun test` refused
as `-S`; forwarding `argv[index]` passes `-t=Smoke` as the one word it is. The three control words of the
runner (`--slow`, `--dry-run`, `--help`) are the bare words it always took, and a value written onto one
(`--dry-run=false`) is not that control: it is forwarded, as before, so a run that would fail still fails
instead of printing the file list and exiting 0. `--only` is a string and takes its value either way.

**`scripts/madarch.ts` keeps its two internal words, and the role has one reader.** `--plugin-entry` is
read only as the first word of the command line, which is the boundary it always had: `madarch --help
--plugin-entry` is answered by the command line's own help. The role is the dispatcher's word, and both
the entry and the dispatcher now read it through `src/product/role-word.ts` (`roleWordOf`): exactly
`--role` standing as a word of its own, followed by the role's word, wherever it stands. The entry labels
the start-up with `api` or `fill` only when the dispatcher would act on the same word, so a label can no
longer name a role the run does not take — `--role=fill` is no role in either place. The rest of the
words are not this file's: the command line's own reader in `src/product/cli.ts` sees them as they were
written, and the file still points `process.argv[1]` at the running executable first.

## Acceptance evidence
Static: `bun run check` passed on box `alx3157-cli` (2 vCPU, 4 GiB, image `madarch-2`) at this head —
`tsc --noEmit`, the architecture check (337 violations found, 337 listed in
`.architecture/violations.json`, no entry gained or lost), the UI check (0 found, 0 listed), the catalog
check, the workflows check, the quarantined-file inventory (69 excluded files), the test-layer check
(0 violations) and the SQL budget measurement (10 cases). `bun scripts/plugin-deps.ts --check` exited 0.

Tests: `test/e2e/script-arguments.test.ts` 28 pass in 17.7 s, `test/e2e/run-tests.test.ts` 27 pass in
3.9 s and `test/startup-trace-boundaries.test.ts` 7 pass in 17.8 s, each measured alone. Beside them
`test/startup-trace.test.ts`, `test/fill-role-supervision.test.ts`, `test/daemon-ready-timeout.test.ts`
and `test/windows-daemon-stop.test.ts` 71 pass in 44 s, and `test/architecture-check.test.ts`,
`test/architecture-gates.test.ts`, `test/check-tests.test.ts`, `test/e2e/check-slow-tests.test.ts` and
`test/init-language.test.ts` were green in the first revision and their scripts' refusal messages and
helps are unchanged by this one. `bun scripts/plugin-deps.ts --check` exited 0.

The cases: `test/e2e/script-arguments.test.ts` 28 (ten help texts, ten refusals — nine words and five
written with `=value` — the entry's `--plugin-entry` refusal and three entry cases),
`test/e2e/run-tests.test.ts` 27 (three about a short flag's value and a control word's value, two with a
real `bun` child) and `test/startup-trace-boundaries.test.ts` 7 (the `--role=fill` start-up label).

The review's eleven cases were written first and run against the reviewed head `89418c845` on this box:
all eleven were red there, and all are green here.

| case | on `89418c845` | here |
| --- | --- | --- |
| `run-tests.ts` hands a real Bun `-t=Smoke` (one case runs, `1 pass`) | `Invalid Argument '-S'`, the run stops | `1 pass`, the filter narrows |
| `--dry-run=false` reaches a real Bun, a failing case fails | printed the file list, exit 0 | runs the case, exit 1 |
| `-t=Smoke` is forwarded as one word (fake bun) | seven words, `-S` among them | `-t=Smoke` alone |
| `--dry-run=false` / `--slow=1` are forwarded, nothing printed | printed the list / chose the slow run | forwarded as written |
| `madarch --help --plugin-entry` | exit 2, the entry refused it | the command line's help, exit 0 |
| `--role=fill` labels no role (start-up stream) | labelled `role.fill` | labelled `cli`, as the dispatcher runs it |
| `--typo=value` refused whole, five scripts | lost `=value` | names the written word |

Single-file measurements (`bun run test --only test/e2e/run-tests.test.ts --timings=.github/workflows/single-file-timings.json
--update-timings`): `test/e2e/script-arguments.test.ts` 17 676 ms (first row: 12 447),
`test/e2e/run-tests.test.ts` 3 930 ms (first row: 3 838), `test/startup-trace-boundaries.test.ts`
17 762 ms (was 25 538; the case it gains is short).
