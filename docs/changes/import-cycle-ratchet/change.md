# Break the storage-publication-fill import cycle and ratchet the import graph's static cycles

Change: import-cycle-ratchet
Base: d159fe7179eaeaa0f7dc3f663fea51a3d00f4c62
Tasks: madarch-56a80
Kind: no-behavior

## Intent
The audit of 2026-12-07 (`madarch-architecture-audit.md`, finding 3) found one runtime import cycle of 41 modules over the graph store, the fill, the plugin host, the knowledge layer and GraphQL. Initialization order inside a cycle decides what a module reads: a fresh Bun process that imported `src/knowledge/product.ts` first died with `Cannot access 'AGENT_QUESTION_TEXT' before initialization`, and one that imported `src/graph/agent-journal.ts` first died the same way about `AGENT_JOURNAL_PERMISSIONS`. A reader, a CLI or a test that imported one of those modules first could not start at all.

After this change the storage layer (the graph store and the publication) and the fill are no longer one cyclic group: the journal's vocabulary and permission data are contract data on a leaf of the import graph, the split bounds a stage reads are the stage contract's, and the engine's stage *declaration* is apart from the registration of the executable stages. What remains — one group of 11 modules inside the graph store, and five pairs, two of them in the wiki app — is written down as a ratchet, so no new cycle can be added to the engine, the plugins or the wiki without the change failing `bun run check`, and no cycle edge can join the list without CI's base guard refusing it.

## Rationale
This is a no-behavior change: every value that moved is the same value, and every rule the code obeyed before it obeys after. The defect is an initialization order, not a requirement, so the work is measured by the same things the requirements name — the fill's stage registry, the workflow's derived stage graph and the run's split bounds — plus a new build-time gate. The remaining 11-module cycle inside `src/graph` — and the pairs the graph's literal deferred edges and the wiki app's own aliased edges close — is debt the ratchet writes down rather than runtime behaviour this change would need to change.

## Out of scope
- Rewriting the remaining 11-module cycle inside `src/graph` (it needs the graph store's own module split: `write`, `fill-state`, `fill-orchestration`, `manifest-publication`, `disputes`). The ratchet records it as debt that only shrinks.
- Changing any user-visible behaviour, configuration value, stage list, journal permission or question text.
- Paying off the debt that `sql-only-in-storage-layer` lists for `src/knowledge/product.ts`: the new rule forbids the HTTP surface a direct database owner, while the knowledge layer's own listed access is left to the task that owns that boundary.

## Changes to requirements
None. Every value that moved is the same value: the same two question texts, the same six protocol kinds and the grant over them, the same split bounds (fan-out 8, depth 3), the same stage id, version, capabilities, finalizing barrier unit and default concurrency, and the same code repositories among a run's pins.

## Preserved contracts
- fill-stages/registry: `createStageRegistry({ plugins })` still registers the plugin turn's executable stage, and the engine's declaration registry still holds exactly `plugin-turns` and is never driven.
- fill-stages/graph: a workflow's stage graph is the same derivation over the same registry, so an unknown stage id, a starved input and a cyclic workflow are refused by the same words, and the publication states the same dependency vertices.
- fill-orchestrator/split: the run's split bounds are the same numbers; the stage reads them from the stage contract and the orchestrator's own limits take the same value from there.

## Coverage
- fill-stages/registry: test mutation
- fill-stages/graph: test
- fill-orchestrator/split: test

## Where it is seen
Kind: internal
Place: the build: `bun run check` and `bun run check:architecture`, which every change of the engine, the plugins or the wiki app runs
Reason: Nothing a reader, a client or a command reaches changes. The change removes an initialization order that could make a process die at import time, and adds a build-time gate; the pages, the GraphQL answers, the fill's plan and its published facts stay as they were.

1. Run `bun run check` in a checkout: the architecture check passes and `.architecture/import-cycles.json` holds the edges today's runtime cycles have; adding a static cycle in `src`, `plugins` or `wiki/app/src` makes the same command fail and name the edge.

## Blocking questions
None.

## Design and decisions
- `src/graph/agent-journal-contract.ts` holds the kind names, the question texts and the grant; `agent-journal.ts` imports and re-exports them, and the two modules that read them at initialization (`src/fill/agent-graph.ts`, `src/graph/operation-host.ts`) import the contract module directly. A leaf cannot stand in a cycle, and `test/agent-journal-contract.test.ts` says it imports nothing.
- `DEFAULT_SPLIT_BOUNDS` stands in `src/fill/stage.ts` (the stage contract) and `DEFAULT_ORCHESTRATOR_LIMITS` takes its two numbers from it, so the stage reads the contract and no longer imports the orchestrator.
- `src/fill/stages/plugin-turn-declaration.ts` states what the stage declares about itself; `src/fill/stages/engine.ts` builds the declaration-only registry from it, and `src/fill/stages/index.ts` keeps the executable registration the product's composition root builds. `WORKFLOWS_FILE` moved to `src/product/manifest/paths.ts` so the fill's configuration reader does not import the workflow reader for a path.
- `.architecture/import-cycles.json` holds the accepted edges inside today's cycles, keyed by `from → to` and by kind (`runtime` for a static import, `deferred` for a literal `import()`/`require()`); the rule reports an edge inside a cycle the list does not hold and an entry the graph no longer holds, so the list only shrinks. It is rewritten only by `bun scripts/check-architecture.ts --update-import-cycles`, never as a side effect of `--update`, and CI's base guard (`--base-guard`) refuses an edge the merge base's list does not hold, so the rewrite cannot accept a new cycle either.
- The graph is dependency-cruiser's, with the project's own resolution (each tsconfig's `paths` as aliases, a `.js` spell standing for the `.ts` file beside it, `src`, `plugins` and `wiki/app/src` as the roots); the rule resolves nothing itself. What it asks that graph is where its cycles are, over the two kinds it tracks: a type-only dependency is not an edge (it is erased before anything runs, and dependency-cruiser 18.7.1 keeps it in the graph with the swc parser, so the walk runs over its edges with the type-only ones left out). A cycle that only deferred edges close is caught like a static one, so moving a cycle behind `import()` does not hide it.
- The stage contract's product scope word is `PRODUCT_FACT_SCOPE` in `src/fill/stage.ts` rather than a literal in the declaration: the word is also the name of a starter-catalogue kind, and the `no-product-data` gate reads a literal of it as product data. The gate's existing `src/fill/stage.ts` branch — the module that declares `CapabilityScope` — is the one that admits it.
- The two fresh-process imports the audit reproduced are a test of their own (`test/import-cycle-fresh-process.test.ts`): a new Bun process imports each module alone and both together, in either order.

## Acceptance evidence
Left to the task `madarch-56a80` and the review card ALX-3163: `bun run check` and `bun run check:architecture` green in the box, the named tests green, the two fresh-process imports green in both orders, the ratchet red on the pre-fix tree (108 edges) and green after (44: 40 runtime, 4 deferred), the largest group 41 → 11, the three negative cases of the analysis (a wiki `@/` cycle, a module importing itself, two groups joined into one), the base guard refusing a cycle edge the base's list lacks, and the mutation runs of the changed lines.

## DONE WHEN
`bun run check` passes with `.architecture/violations.json` unchanged and `.architecture/import-cycles.json` holding today's cycle edges; a new static cycle in `src`, `plugins` or `wiki/app/src` fails it, a cycle edge the merge base's list does not hold fails CI's `--base-guard`, and the wiki app's sources are held to `http-no-storage-owner`; and a fresh process can import `src/knowledge/product.ts` and `src/graph/agent-journal.ts`, alone or together, in either order.
