# The imports plugin resolves a specifier with the TypeScript compiler's own rules

Change: madarch-imports-ts-compiler-api-iqwdq
Base: d159fe7179eaeaa0f7dc3f663fea51a3d00f4c62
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
`folderOf`, `normalizePath`, `SOURCE_EXTENSIONS`) keep their names, so `read.ts` and `main.ts` call them as
before; `readTsconfigs` is now asynchronous and takes a text loader, `resolveSpecifier` takes the mode of the
place the import is written in, and `impliedModeOf` names how that mode is read from a file.

The review of the first revision found three ways the compiler's answer was still not the one the compiler
gives, and each is closed here:

- A config the compiler asks for is fetched by its pinned blob. `extends: ["./config/base.json"]` names a file
  that is not one of the `tsconfig*.json`/`package.json` files the reader reads up front, so the compiler asked
  for a text the map held for no one — and the alias of that base fell through to a package again. The reader
  now collects the config paths the compiler cannot answer, fetches those texts from the graph's own blobs, and
  reads the configs again until the chain is answered.
- The mode of the import place is passed to `resolveModuleName`. `moduleResolution: node16/nodeNext` reads a
  specifier in the mode of the place it is written: an ECMAScript file needs the extension it imports at run
  time, a CommonJS one resolves an extensionless path. Without the mode a `.mts` file's `import './target'`
  resolved like a `require`, and an answer cached for one mode answered for the other.
- A written path that leaves the repository is refused before the compiler sees it. The compiler resolves in a
  virtual root whose name is a folder name like any other, so `import '../repository/target'` from a file at the
  repository root folded back inside it; the base answered `none` with the path, and the plugin does again.

## Rationale
The plugin reads the graph's files and not a disk (decision 0035, item 15), so a hand-written resolution is a
second, slowly drifting copy of a rule set TypeScript already ships — and the array `extends` is exactly the
kind of rule a copy loses. `typescript-api` (`npm:typescript@5.9.3`) was already a root dependency; the plugin
now pins it in its own `package.json` and `bun.lock`, so the closure carries it and `bun scripts/plugin-deps.ts`
installs it beside the plugin.

The three review findings were the same defect in three places: the compiler was asked with less than the
compiler needs to answer — without the config it inherits from, without the mode of the import, and with a path
the plugin had not checked. Fetching the config through its blob keeps the one reader that reads no disk; passing
the mode and checking the written path are the compiler's own inputs, given rather than restated.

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
2. A base config under a name the reader did not read up front (`{"extends": ["./config/base.json"]}`): the alias
   it declares still states an edge, because the compiler's request for that text is answered from its blob.
3. An `extends` array of two configs applies them in order, the later one's `paths` replacing the earlier one's.
4. Under `module: nodenext`, a `.mts` file's `import './target'` resolves nothing (a problem with its path) while
   the same specifier in a `.cts` file's `require` answers `target.ts`.
5. `import '../repository/target'` from a file at the repository root is a problem with its path, never an edge.
6. Every resolution case the old rules answered — `.js` → `.ts`, `index`, a folder's `package.json` entry, a bare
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

`readTsconfigs` asks a loader for the config texts the pinned set cannot answer and reads the configs again, one
round per config of the chain, until the loader brings nothing new (`test/imports-read.test.ts` and the
`imports-path` fixture, whose `tsconfig.json` now extends `config/base.json`, hold the case). `main.ts` answers
that loader from the graph: the exact file vertices by path, their blobs, and one read each — the same host read
the reader uses for sources, so a config the host cannot answer is a problem and a partial answer, never a
silence.

The mode of a place is `impliedModeOf` for a declaration — the file's emit format, from its extension and, for
`.ts`/`.tsx`/`.js`/`.jsx`, the nearest `package.json`'s `type` — CommonJS for `require`/`import x = require(...)`,
and ECMAScript for `import()`. It is part of a cached answer's identity.

The view is deliberately incomplete and the module comment names its edges: a tsconfig or `package.json` the
graph does not carry contributes nothing, a config's `include` states nothing, a candidate outside the pinned set
is a miss, and a manifest the pinned texts lack makes its file CommonJS, as a package that states no type is.

Adding packages to a plugin moves its closure, so a product seeded by an earlier release holds a lock naming
bytes this release does not carry: the fill refuses that entry as `closure-lock` until the product takes the new
plugin sources and lock, and the refreshed lock then runs without a person's approval because the closure is one
the release carries. The db-schema plugin's own packages set the same precedent, and
`test/plugin-release-upgrade.test.ts` states both halves of it for the imports entry.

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

Tests: `test/imports-read.test.ts` 23 pass. The three review cases fail on the reviewed head `8a5967193` —
the base config named by `extends` answering `{kind:"package",name:"@lib/math"}`, the `.mts` place resolving its
extensionless `./target`, and `../repository/target` stating an edge to `target.ts` — and pass after. The
`imports-path` fixture now extends `config/base.json`, and its first case fails on `8a5967193` (no
`@app/helper.js` edge) and passes after: 6 pass. `test/agent-fill-bundle.test.ts`,
`test/plugin-closure-dependencies.test.ts`, `test/plugin-reconciliation-conformance.test.ts` 21 pass, and
`test/plugin-release-upgrade.test.ts` 5 pass after its baseline-lock case was brought to the new truth (the
imports entry's recorded closure is refused until the product takes this release's sources and lock; the release
carries and trusts the closure it seeds).

The plugin cases on this box ran with `MADARCH_PLUGIN_SANDBOX=off`, because it delegates no cgroup to confine a
plugin in. The confined run is CI's, where the variable is not set: on the reviewed head `8a5967193` the workflow
that delegates a cgroup (`scripts/plugin-sandbox-cgroup.sh`) ran `test/imports-read.test.ts`,
`test/imports-heartbeat.test.ts` and `test/plugin-closure-dependencies.test.ts` in **test shard 3**, 
`test/agent-fill-bundle.test.ts` in **test shard 1**, and the complete `test/imports-path.test.ts` in the
**slow file test/imports-path.test.ts** job — all green. **test shard 4**'s only failure was
`test/plugin-release-upgrade.test.ts`, the case this change updates.
