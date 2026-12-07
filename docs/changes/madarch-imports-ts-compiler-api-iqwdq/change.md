# The imports plugin resolves a specifier with the TypeScript compiler's own rules

Change: madarch-imports-ts-compiler-api-iqwdq
Base: 05f0cde393d2d46d24043adfbf5c6be512e6dc4f
Tasks: madarch-imports-ts-compiler-api-iqwdq
Kind: no-behavior

## Intent
`plugins/imports/resolve.ts` answered a specifier with its own restatement of TypeScript's resolution: it chose
file and folder candidates itself, matched `paths` itself, and walked `extends` itself — and read `extends` only
as a string, so a config written as `"extends": ["./tsconfig.base.json"]` silently stated no `baseUrl` and no
`paths`. On the reviewer's fixture the compiler answers `/lib/math.ts` for an alias the base config declares and
the plugin answered `{ kind: "package", name: "@lib/math" }`, and the graph then recorded an edge to a package
that does not exist instead of an import between two files.

The resolver now asks the compiler: `getParsedCommandLineOfConfigFile` over a read-only `ParseConfigFileHost`
that answers from the pinned file map (path → text), and `resolveModuleName` with those options. `extends` as a
string and as an array, `baseUrl`, `paths`, `moduleResolution`, the `.js` specifier that names a `.ts` source,
a folder's `package.json` entry before its `index`, and the package a bare name stands for are the compiler's
answers, not this module's. The published functions (`readTsconfigs`, `tsconfigFor`, `resolveSpecifier`,
`folderOf`, `normalizePath`, `SOURCE_EXTENSIONS`) keep their names and signatures, so `read.ts` and `main.ts`
call them as before.

## Rationale
The plugin reads the graph's files and not a disk (decision 0035, item 15), so a hand-written resolution is a
second, slowly drifting copy of a rule set TypeScript already ships — and the array `extends` is exactly the
kind of rule a copy loses. `typescript-api` (`npm:typescript@5.9.3`) was already a root dependency; the plugin
now pins it in its own `package.json` and `bun.lock`, so the closure carries it and `bun scripts/plugin-deps.ts`
installs it beside the plugin.

`typescript.js` requires `source-map-support` for stack traces, and the closure refuses an import it does not
hold, so the plugin declares that package too (with its `buffer-from` and `source-map`).

## Out of scope
- The reader (`plugins/imports/read.ts`) keeps `@babel/parser`, its import forms and its statements.
- No change to `Resolution`, to what an edge carries, or to the package vertex the plugin creates.
- No new page, command or manifest idea: the reader's published facts stay as they are.

## Changes to requirements
None.

## Preserved contracts
- fill-orchestrator/attempt: a unit still runs its stage's plugin under the same lease, draft and validation, and the import facts it publishes are unchanged — one edge per import site with its place, specifier, form and names, a relative specifier no file answers as a problem with its place and the path it writes rather than a dangling edge (0039 item 1), and one package vertex per name at the first place that names it.

## Coverage
- fill-orchestrator/attempt: test

## Where it is seen

Kind: internal
Place: `plugins/imports/resolve.ts`
Reason: the resolver is internal to the imports plugin: the reader parses the same files, and the edges, problems and package vertices it publishes keep their shape and their places.

1. A repository whose `tsconfig.json` holds `{"extends": ["./tsconfig.base.json"]}` and whose base config declares
   `{"baseUrl": ".", "paths": {"@lib/*": ["lib/*"]}}`: `import '@lib/math'` states an edge to `lib/math.ts`.
2. An `extends` array of two configs applies them in order, the later one's `paths` replacing the earlier one's.
3. Every resolution case the old rules answered — `.js` → `.ts`, `index`, a folder's `package.json` entry, a bare
   name as a package, an unresolved relative path as `none` — still answers the same, now from the compiler.

## Design and decisions
The compiler resolves in a virtual root (`/repository`), and every path it answers is translated back to a
repository-relative one; a path that leaves the root names no file of the repository. The host answers from the
pinned map alone: `fileExists` and `readFile` from the graph's paths and the texts the fill read, `directoryExists`
optimistically (a folder stands unless the map holds a file there), and `readDirectory` with nothing — the
compiler's `fileNames` are not this plugin's input, since the reader walks the graph's own files.

A candidate the compiler asks for and the map lacks is a miss. In the pass that discovers which files an import
target needs, the file map is the reader's probe, so every path the compiler asks for is recorded and fetched from
the graph by exact path; the answer pass then sees them. That is why the answer cache is keyed by the file map as
well as by the configs: a discovering pass and an answering pass keep separate answers.

The options the plugin states itself are `allowJs` and `resolveJsonModule` (it reads JavaScript sources and JSON
modules whatever the repository's build does) and, only when a config states neither `module` nor
`moduleResolution`, `module: ESNext` with `moduleResolution: Bundler` — a config that states either keeps the kind
the compiler derives for it.

The view is deliberately incomplete and the module comment names its edges: a tsconfig or `package.json` the
pinned files do not carry contributes nothing, a config's `include` states nothing, and a candidate outside the
pinned set is a miss.

Measured on box `alx3157-imports` (2 vCPU, 4 GiB):

| | before | after |
| --- | --- | --- |
| closure of `plugins/imports` | 210 files, 4.8 MiB, 48 ms to walk and hash | 373 files, 28.1 MiB, 238 ms |
| 1 500 specifiers, each file naming the next | 20.5 ms | 37.8 ms (25 µs per call) |
| loading the resolver's packages in a fresh process | 0.00 s, 11.6 MB RSS | 0.35 s, 69.3 MB RSS |

## Acceptance evidence
Static: `bun run check` passed on box `alx3157-imports` (tsc, architecture with its 396 listed violations and no
new one, UI architecture 0, catalog, workflows, quarantined-file inventory, tests 0 violations);
`bun scripts/plugin-deps.ts --check` exited 0.

Tests: `test/imports-read.test.ts` 20 pass, including the two array-`extends` cases, which fail on the base
commit; `test/imports-path.test.ts` 6 pass and `test/agent-fill-bundle.test.ts`,
`test/plugin-closure-dependencies.test.ts`, `test/plugin-reconciliation-conformance.test.ts` 21 pass, run with
`MADARCH_PLUGIN_SANDBOX=off` because this box delegates no cgroup to confine a plugin in.
