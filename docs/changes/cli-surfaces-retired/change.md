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
  `status`), which `madarch init` already starts and every other command already reaches. Its command
  entry, help line, flag table, dispatch and the foreground serving path it alone used go with it:
  `serveWiki`, `ServeOptions`, `ServeResult` and the port probe. The module keeps the machine's
  browser opener, which `init` asks after it prints the address; `start` prints the server's address and
  asks nothing.
- `madarch demo` — the demo repository and the `prepareDemo` module (`src/product/demo.ts`), its
  tests, and the help and documentation lines that offered it. The products home's `init`, `repo
  add` and `bootstrap` remain the ways a product and its code arrive.
- `madarch fill-stages` — the command, its help and its dispatch only. The module
  `src/product/fill-stages.ts` stays live: `src/fill/run.ts` and
  `scripts/check/architecture/fill-entry.ts` use it, and a retired command may not take a live
  module with it.
- the `src/writer/` folder — the contracts already moved to `src/knowledge/{units,editorial,journal}.ts`
  by the commit this change's branch merges, with their imports — and the gate that keeps a retired
  surface retired: `no-retired-surfaces` (`.dependency-cruiser.mjs`) now forbids an import of
  `src/writer` beside `src/extract`, `src/history` and `src/query`, and the removed commands are held
  by the closed command list the architecture check already keeps (`one-command-list`, read from the
  command registry in `src/product/cli.ts`, never from a word in the help): a command the line
  answers and the list does not hold fails `bun run check`.
- the built-in own wiki — the product repository a release binary used to carry and install on a
  first start: `own-wiki.lock`, `src/product/own-wiki.ts`, `MADARCH_OWN_WIKI` and
  `MADARCH_OWN_WIKI_REPOSITORY`, the bundle `scripts/build-binary.ts` staged and
  `embeddedOwnWiki` read back, the daemon's install, publish and refresh of it, the server's
  `ownWiki` option and the `own` flag of a served product (`src/server/http.ts`,
  `src/server/knowledge.ts`), the app's own-wiki branches (the «?» help link, the status's own flag
  in the first-run panel, the run indicator, the settings note and the hidden danger section), and
  the `merge` case the protocol-literals rule kept for its refresh.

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
- A release build: no binary is built here, so the release itself stops carrying the pinned
  revision when it next runs; `scripts/build-binary.ts` no longer stages the bundle at all.
- The UI aliases, `knip` and the reachability report (ALX-3183), and the MCP registry's own path
  (`src/mcp/` already imports `../knowledge/units.js`).
- A behaviour of a command that this change does not touch: `init`, `stop`, `list`, `repo add`,
  `bootstrap`, `clone`, `rename`, `remote`, `fill`, `trace`, `reset`, `version`, `upgrade`, `entity`,
  `mcp` and `plugin` keep theirs. `start` gains one: `--host` binds the server beyond loopback (and the
  status, the stop message and the probe name the address it bound, while a wildcard bind is named on
  loopback, where it answers).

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
- product-wiki/result: `init` still prints the product's address and asks the machine's browser to open it, an opener that fails is told so without failing the start, and a product that cannot be read or a command whose input cannot be read is still refused with its cause and exit 2
- product-repository/list: `madarch list` still names every product the home holds, one fact per line, in code point order, and serves nothing
- fill-stages/order: the stage graph and the order an `after` gives still come from the module the fill runs, which this change leaves in place

## Coverage
- product-wiki/result: test
- product-repository/list: test
- fill-stages/order: test

## Where it is seen
Kind: command
Place: `madarch --help`, its subcommands' help and each removed subcommand's own refusal

1. A person runs `madarch --help` and reads no `serve`, `demo` or `fill-stages` line, and runs `madarch serve`, `madarch demo` or `madarch fill-stages` and is told the subcommand is unknown, with the list of the ones that exist.
2. They run `madarch init` in a folder and the products home's server answers the product's wiki at the address it prints, and `madarch start`, `madarch stop` and `madarch status` keep that one server.
3. They read `madarch list`, whose products are named with `madarch start` as the way to open them; a release binary they install carries no product of its own, the products home holds only the products they make, and the app's top bar has no «?» to a documentation wiki madarch no longer ships.

## Blocking questions
None.

## Acceptance evidence

The address the one server binds is `start`'s own flag (ALX-3301, R4): `--host` names it, `127.0.0.1` by
default, it reaches the daemon's child, the record the home keeps, the address `status` and `stop` print, the
look for a held port and the readiness probe; a bind beyond loopback says it answers the network without a
password, and a wildcard bind is reported on loopback, where it answers. The guide's "Open the wiki" tells a
person how to reach the wiki from another machine.
In box `alx3157-r3` (2 vCPU, 4 GiB, agent-linux-01), one check at a time because a second agent's
`bun run check` in the same box made earlyoom stop `check:architecture` twice: `bunx tsc --noEmit`,
`bun run check:architecture` (327 violations found, 327 listed — the writer move and the own wiki each
take their accepted entries with them), `check:ui`, `check:catalog`, `check:workflows`,
`check:slow-tests` (68 listed, 607 measured, no finding), `check:quarantine`, `check:tests` and
`check:sql-budget` are clean. The app in `wiki/app`: `bun run check`, `bun test` (415 cases, 0 fail)
and `bun run build` are clean. Targeted: `test/product-cli.test.ts` (109 cases),
`test/protocol-literals.test.ts`, `test/prepared-server.test.ts`, `test/manifest-start.test.ts`,
`test/daemon-cgroup-launcher.test.ts`, the two startup-trace files (35 and 35 cases) and the journal's
tools (4 cases). The gate is proved by `test/architecture-check.test.ts` (60 cases): a module that
still imports `src/writer/journal.ts` is a `no-retired-surfaces` violation, a registry entry the
closed list does not hold is a `one-command-list` violation naming `serve`, and the same help text
that names the retired commands with a registry of the kept commands only is clean, so the check
reads the registry and not a word.

One file this branch may not push: `.github/workflows/single-file-timings.json`. A renamed test file
owes a fresh timing there, and the delivery identity is a GitHub App without `workflows` permission,
so the two journal tests keep their names and that file is untouched by the branch. Its entries read
6 100 ms and 5 800 ms.

## DONE WHEN
`madarch serve`, `madarch demo`, `madarch fill-stages`, the built-in own wiki and `src/writer/` are
gone from the command line, its help, its dispatch, the release build, the server, the app and the
documentation; the live modules and the paths that stay still answer as before; an import of
`src/writer` or a command outside the closed list fails `bun run check`; and `bun run check` is
clean on the branch.
