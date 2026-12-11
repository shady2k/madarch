/**
 * The architecture's import rules (decision 0033, item 4): dependency rules over
 * the import graph. `bun run check` runs them through
 * scripts/check-architecture.ts (src/check/architecture/dependency-rules.ts) and
 * every violation they report must be listed in .architecture/violations.json,
 * a list that only shrinks.
 *
 * A rule is named for what a reader has to be able to say about the code. The
 * rules name modules, packages and APIs — configuration, not parsing: nothing
 * here reads source text, and the source is read by swc and by dependency-cruiser
 * themselves.
 *
 * Type-only imports count as dependencies. A module that imports a connection's
 * type can run a statement through it, and the decisions that keep one writer and
 * one storage layer are about what a module can do, not about what survives
 * transpilation.
 *
 * What the rules govern is the product: the modules of src/ and the programs of
 * scripts/, and the browser app's own sources (wiki/app/src) where a rule names
 * them — the HTTP surface and the wiki app may not reach the storage layer's
 * database owner, and the app is a second front end over the same stores. They do
 * not govern test/ (a test holds a database and starts a fill to exercise the
 * product, so it stands beside the architecture, not in it) or .shady2k/ (the
 * tracker's tooling). Reachability (knip, src/check/architecture/reachability.ts)
 * covers all of them, because dead code is waste wherever it lies.
 */
export default {
  forbidden: [
    {
      name: 'read-no-judgements',
      severity: 'error',
      comment:
        'Decision 0039 amendment, items 17, 25, 27 and 31: every judgement is made by the writer at write time. Knowledge and graph readers apply the per-stream and newest rules only; they never import dispute judgement or assertion selection code.',
      from: { path: '^(src/(knowledge|graphql)/|src/graph/(graphql-(read|execute)|dispute-read|assertion-read|records|shared-read-data|shared-reads)\\.ts$)' },
      to: { path: '^src/graph/(disputes|assertion-selection)\\.ts$' },
    },
    {
      name: 'read-no-judgements',
      severity: 'error',
      comment:
        'Record hydration reads persisted assertions, not evidence applicability or manifest judgement. Evidence display outside this reader may still evaluate evidence.',
      from: { path: '^src/knowledge/graph-read\\.ts$' },
      to: { path: '^src/graph/(evidence-read|evidence-support|manifest-publication)\\.ts$' },
    },
    {
      name: 'graph-single-writer',
      severity: 'error',
      comment:
        "The graph's writer (src/graph/write.ts) is the one writer of the graph store (decision 0033, item 3: one writer per store; decision 0035, item 6: a plugin's answer is published by it). Only the graph store's own modules (src/graph) and the storage layer (src/adapters) may import it; every other module reads through the store's interface and hands its draft to the store, which publishes it.",
      from: { pathNot: '^(src/graph|src/adapters)/' },
      to: { path: '^src/graph/write\\.ts$' },
    },
    {
      name: 'no-retired-surfaces',
      severity: 'error',
      comment:
        'Decision 0033, item 6, and ALX-3153: the extract driver (src/extract), the old fact store\'s history and query surfaces (src/history, src/query) and the writer\'s contracts folder (src/writer, moved into src/knowledge) are replaced and deleted, never left for later and never imported again. No module imports them: the fill reads git through the record passes (src/fill/stages/repository-facts.ts), publishes through the record store (src/graph/records.ts), and the agent\'s journal and units are src/knowledge\'s. A command the engine no longer answers is guarded by the closed command list (one-command-list), not by this rule.',
      from: { pathNot: '^$' },
      to: { path: '^(src/extract|src/history|src/query|src/writer|src/mcp|node_modules/@modelcontextprotocol/sdk)(/|$)' },
    },
    {
      name: 'sql-only-in-storage-layer',
      severity: 'error',
      comment:
        'Only the storage layer holds a connection or runs a query (decision 0033, item 3). Read from src/adapters/database-owner.ts and its users, what runs a query is: the database connection itself (the owner), the query interface an executor answers (src/sql-driver.ts, whose SqlExecutor.query is the statement a module runs), and the database clients (the PostgreSQL driver and the queue). Only src/graph (the graph store) and src/adapters (the storage layer) may import any of them; every other module asks a store.',
      from: { pathNot: '^(src/graph|src/adapters)/' },
      to: {
        path: '^(src/adapters/database-owner\.ts|src/sql-driver\.ts|pg|pg-boss)(/|$)',
      },
    },
    {
      name: 'storage-no-stage-registration',
      severity: 'error',
      comment:
        'madarch-56a80: the storage layer states the graph, and the fill\'s stages are the fill\'s own. A module of src/graph (or src/adapters) that imported the stage registration closed the import graph over the fill — the orchestrator, the agent\'s MCP server and the graph\'s writer — so a process importing a reader died on a binding the cycle had not initialized. A stage reads a manifest and writes through the store; the store never reads a stage. The contract a stage is described in (the manifest\'s own table contract, src/fill/stages/plugin-contract.ts) is not a registration and stays readable.',
      from: { path: '^src/(graph|adapters)/' },
      to: { path: '^src/fill/(stages/(engine|index|plugin-turn-declaration)|plugin-turns|orchestrator)\.ts$' },
    },
    {
      name: 'http-no-storage-owner',
      severity: 'error',
      comment:
        'Only the graph store and the storage layer hold a connection (decision 0033, item 3). The HTTP surface and the wiki app ask a store; neither opens, owns or closes the process\'s one database, and neither runs a statement of its own outside a store\'s transaction. The whole module boundary is the rule — every program of src/server and every source of the browser app — rather than a list of functions that would grow with every new route (madarch-56a80, ALX-3188).',
      from: { path: '^(src/server/|wiki/app/src/)' },
      to: { path: '^src/adapters/database-owner\.ts$' },
    },
  ],
  options: {
    // TypeScript 7 has no JavaScript API (AGENTS.md), so dependency-cruiser's
    // tsc parser cannot read this repository: swc parses the same files and
    // marks the same type-only imports. @swc/core is a dev dependency for it.
    parser: 'swc',
    tsPreCompilationDeps: true,
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)node_modules/|^wiki/app/dist/|^vendor/|^build/' },
  },
};
