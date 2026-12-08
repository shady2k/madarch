# One entry to a product's wiki: the home's server, and no writer folder

Change: cli-surfaces-retired
Base: 5801aedc01e5e6885e285116c3df8d4e589a6cdf
Tasks: madarch-64o5.221
Kind: no-behavior

## Intent
The command line carried second surfaces beside the products home's one server and beside the
knowledge module (ALX-3153, the rest of madarch-64o5.6 and madarch-64o5.7). Each is retired here,
and the branch's temporary git bundle with them:

- `madarch serve` — a foreground server beside the home's background one (`madarch start`, `stop`,
  `status`), which `madarch init` already starts and every other command already reaches. It was the
  only caller of the foreground serving path in `src/product/cli.ts`, and its command entry, help
  line, flag table and dispatch go with it. `serveWiki` and its module stay: they are the serving
  module the product-wiki checks read, not a command of their own.
- `madarch demo` — the demo repository and the `prepareDemo` module (`src/product/demo.ts`), its
  tests, and the help and documentation lines that offered it. The products home's `init`, `repo
  add`, `bootstrap` and `mirror` (the release assets) remain the ways product content arrives.
- `madarch fill-stages` — the command, its help and its dispatch only. The module
  `src/product/fill-stages.ts` stays live: `src/fill/run.ts` and
  `scripts/check/architecture/fill-entry.ts` use it, and a retired command may not take a live
  module with it.
- the `src/writer/` folder — the contracts already moved to `src/knowledge/{units,editorial,journal}.ts`
  by the commit this change's branch merges, with their imports and their two test files renamed.

Stories:
- As a person who installed madarch, a product's wiki has one entry, the home's server that `init`
  starts and `start`, `stop` and `status` keep, and `madarch --help` offers no command that has no
  owner behind it.
- As the maintainer of the knowledge module, the writer's contracts live in one module and no gate,
  help page or test asks for a folder that is gone.

## Out of scope
- The replay of these retirements into `docs/system/capabilities/`: `product-wiki`'s `serve` and
  `empty-home-guidance` and `product-repository`'s `demo` still describe the removed commands, as
  they already describe the removed `madarch new`. A `no-behavior` change proposes no capability
  file and edits no current spec, so the replay is the closure's work (document gate, `close`
  phase), not this change's.
- The built-in own wiki, and the gate that forbids a retired surface coming back (`no-retired-surfaces`
  for `src/writer` and the removed commands). They are the rest of ALX-3153 and are not in this
  branch: the own wiki is woven into the daemon's start (`src/product/daemon.ts`), the server's
  product list (`src/server/http.ts`, the `own` flag of a served product), the release build
  (`scripts/build-binary.ts`, `src/product-wiki/release-assets.ts`) and the `merge` case of
  `scripts/check/architecture/protocol-literals.ts`, and each of those is a piece of its own.
- The UI aliases, `knip` and the reachability report (ALX-3183), and the MCP registry's own path
  (`src/mcp/` already imports `../knowledge/units.js`).
- A behaviour of any command that stays: `init`, `start`, `stop`, `status`, `list`, `repo add`,
  `bootstrap`, `clone`, `rename`, `remote`, `fill`, `trace`, `reset`, `version`, `upgrade`, `entity`,
  `mcp` and `plugin` are untouched.

## Rationale
A second surface is a second answer to one question, and each of these was one: two servers for one
wiki (foreground `serve` beside the home's background server), a demo repository madarch cloned
beside the products a person creates, a stage runner a person could press beside the fill the wiki
starts, and a product repository the binary carried beside the products of the home. The
architecture review (ALX-3153) named them and the owner's directive of 2026-12-08 unfroze their
tasks (madarch-64o5.6, madarch-64o5.7), so they are removed rather than kept behind a flag: nothing
that a reader has is thrown away — the wiki, its address, its refused starts and every product
command stay — only the second ways of reaching them.

`no-behavior`: the serving module, the fill's stages, the products home, the manifest reading and
every refusal keep their answers. What changes is which commands exist and which module a symbol is
imported from.

## Changes to requirements
None.

## Preserved contracts
- product-wiki/serve: the wiki of a product is still served at an address, printed, and opened in the machine's browser where one can be opened; a folder with no manifest, a missing folder and a manifest that cannot be read are still refused with their cause
- product-wiki/result: a served, an opened and a refused start still answer the same three outcomes with the reason they ended at
- fill-stages/order: the stage graph and the order an `after` gives still come from the module the fill runs, which this change leaves in place

## Coverage
- product-wiki/serve: test
- product-wiki/result: test
- fill-stages/order: test

## Where it is seen
Kind: command
Place: `madarch --help`, its subcommands' help and each removed subcommand's own refusal

1. A person runs `madarch --help` and reads no `serve`, `demo` or `fill-stages` line, and runs `madarch serve`, `madarch demo` or `madarch fill-stages` and is told the subcommand is unknown, with the list of the ones that exist.
2. They run `madarch init` in a folder and the products home's server answers the product's wiki at the address it prints, and `madarch start`, `madarch stop` and `madarch status` keep that one server.
3. They read `madarch list`, whose products are named with `madarch start` as the way to open them, and a release binary they install carries no product of its own: the products home starts empty.

## Blocking questions
None.

## Acceptance evidence
In box `alx3157-r3` (2 vCPU, 4 GiB, agent-linux-01), run one check at a time because a second agent's
`bun run check` in the same box made earlyoom stop `check:architecture` twice: `bunx tsc --noEmit`,
`bun run check:architecture` (331 violations found, 331 listed, no unreachable export and no command
the closed list lacks), `check:ui`, `check:catalog`, `check:workflows`, `check:slow-tests` (68 listed,
607 measured, no finding), `check:quarantine`, `check:tests` and `check:sql-budget` are clean. The
writer's contracts were read by the two test files that still hold their names
(`test/writer-journal.test.ts`, `test/writer-agent-tools.test.ts`) and by `tsc`; the removed surfaces
by `test/product-cli.test.ts` (109 cases, the six that named `serve`, `demo` or the `open with:` line
corrected here), `test/startup-trace.test.ts`, `test/startup-trace-boundaries.test.ts`,
`test/startup-trace-handover.test.ts` (drive `daemon-serve` where they drove the foreground serve),
`test/owner-daemon-stop.test.ts`, and `test/product-catalogue-code-boundary.test.ts` (its serving
through `startPreparedServer`). The full suite is CI's work here.

One file this branch may not push: `.github/workflows/single-file-timings.json`. A renamed test file
owes a fresh timing there, and the delivery identity is a GitHub App without `workflows` permission,
so the two journal tests keep their names and that file is untouched by the branch. Its entries read
6 100 ms and 5 800 ms.

## DONE WHEN
`madarch serve`, `madarch demo` and `madarch fill-stages` are gone from the command line, its help,
its dispatch and the documentation, `src/writer/` no longer exists, the live modules and the
serving path they use still answer as before, and `bun run check` is clean on the branch.
