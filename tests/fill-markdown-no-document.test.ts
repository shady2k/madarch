import { graphRow, type GraphRow } from "../packages/contracts/graph/src/index.ts";
import { z } from "zod";
import { defineEntityTestOperation } from "../test-support/entity-test-operations.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operationRegistry, operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { adrKind, createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityDirectory, directoryKind, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityDocument, documentKind, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createEntityFile, entityFile, fileKind } from "../plugins/entity/file/src/index.ts";
import {
  createEntityGlossaryTerm,
  entityGlossaryTerm,
  glossaryTermKind,
} from "../plugins/entity/glossary-term/src/index.ts";
import { createEntityModule, entityModule, moduleKind } from "../plugins/entity/module/src/index.ts";
import { accountKind, createEntityAccount, entityAccount } from "../plugins/entity/account/src/index.ts";
import { commitKind, createEntityCommit, entityCommit } from "../plugins/entity/commit/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository, repositoryKind } from "../plugins/entity/repository/src/index.ts";
import { createEntitySymbol, entitySymbol, symbolKind } from "../plugins/entity/symbol/src/index.ts";
import { createFillMarkdown, fillMarkdown } from "../plugins/fill/markdown/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { makeMdFixture } from "./fill-md-fixture.ts";
import { resolveFixtureSource } from "./fill-source-fixture.ts";

type Row = { kind: string; value: GraphRow };
const problem = graphRow.and(
  z.object({ path: z.string().optional(), line: z.number().optional(), message: z.string() }),
);
const markdownFill = defineEntityTestOperation(
  fillRun.name,
  z.object({
    outcome: z.string(),
    value: z.object({ status: z.string(), skippedKinds: z.array(z.string()), problems: z.array(problem) }),
  }),
);
const RK = {
  repository: repositoryKind,
  directory: directoryKind,
  file: fileKind,
  module: moduleKind,
  symbol: symbolKind,
  account: accountKind,
  commit: commitKind,
};
import {
  ADR_MATCH_RULES,
  MARKDOWN_RELATIONS,
  REPO_RELATIONS,
  documentKindRules,
} from "../apps/madarch/src/fill-kinds.ts";
const MK = {
  document: documentKind,
  adr: adrKind,
  file: fileKind,
  repository: repositoryKind,
};
const ENT = [
  ["repository", entityRepository, createEntityRepository],
  ["directory", entityDirectory, createEntityDirectory],
  ["file", entityFile, createEntityFile],
  ["module", entityModule, createEntityModule],
  ["symbol", entitySymbol, createEntitySymbol],
  ["account", entityAccount, createEntityAccount],
  ["commit", entityCommit, createEntityCommit],
  ["person", entityPerson, createEntityPerson],
  ["document", entityDocument, createEntityDocument],
  ["adr", entityAdr, createEntityAdr],
  ["glossary-term", entityGlossaryTerm, createEntityGlossaryTerm],
] as const;
const scopeOf = (c: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
const grantsOf = (act: (typeof ENT)[number][], entPlugins: readonly Plugin[]) => ({
  "graph-storage-memory": { read: [], provide: [graphStorage] },
  "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
  ...Object.fromEntries(entPlugins.map((pl) => [pl.manifest.id, { read: [graph], provide: pl.manifest.provides }])),
  "fill.repo": { read: [], provide: [fillRepo] },
  "fill.markdown": { read: [], provide: [fillMarkdown] },
  "platform.fill": {
    read: [operations, operationRegistry, fillRepo, fillMarkdown],
    provide: [{ name: "fill", version: "1.0.0" }],
  },
  operations: { read: act.map(([, t]) => t), provide: [operations, operationRegistry] },
});
function makeKernel(only: readonly string[], extra: FillProducer[] = []) {
  const act = ENT.filter(([p]) => only.includes(p));
  const perms = ["graph.read", "fill.read", "fill.write", ...act.flatMap(([p]) => [`${p}.read`, `${p}.write`])];
  const host = {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "g-md",
      revision: "1",
      permissions: perms,
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
  const now = () => "2026-12-22T00:00:00.000Z";
  const entPlugins = act.map(([, , cr]) => cr({ resolveScope: scopeOf, now }));
  return createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      ...entPlugins,
      createOperations({
        validator: createContractValidator(),
        host,
        providers: act.map(([p, token]) => ({ token, owner: p, prefix: p })),
        allowRegistration: true,
      }),
      createFillRepo({ kinds: RK, relations: REPO_RELATIONS }),
      createFillMarkdown({
        kinds: MK,
        relations: MARKDOWN_RELATIONS,
        adrRules: ADR_MATCH_RULES,
        docKindRules: documentKindRules,
      }),
      createFill({
        resolveSource: resolveFixtureSource,
        producerTokens: [fillRepo, fillMarkdown],
        producers: extra,
        now,
      }),
    ],
    grants: grantsOf(act, entPlugins),
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
}
const evOf = (row?: Row) => graphRow.optional().parse(row?.value.evidence);
async function runCase(only: readonly string[], producers: string[], req: string, extra: FillProducer[] = []) {
  const [fx, k] = [makeMdFixture(), makeKernel(only, extra)];
  const sha = execFileSync("git", ["-C", fx.dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  await k.start();
  try {
    const res = await k.use(operations, (o) =>
      markdownFill.call(o, { source: { kind: "git-repo", path: fx.dir }, producers, requestId: req }),
    );
    const items = await k.use(
      graph,
      async (s) =>
        (await s.read({ graphId: "g-md", subject: "alice", revision: "1" }, {}, new AbortController().signal))
          .items as Row[],
    );
    return { res, items, sha };
  } finally {
    await k.stop();
    fx.cleanup();
  }
}
const BROKEN_EV = {
  source: "r",
  path: "docs/glossary.md",
  lineStart: 3,
  lineEnd: 3,
  commitSha: "abc123",
  digest: "d1",
  verifiedAt: "2026-12-22T00:00:00.000Z",
};
const brokenProducer = (): FillProducer => ({
  id: "broken",
  name: "Broken",
  capabilities: ["snapshot"],
  coverage: "full",
  produces: [glossaryTermKind],
  run: () =>
    Promise.resolve({
      producerId: "broken",
      commitSha: "abc123",
      intents: [
        {
          intent: "entity",
          ref: "doc.term:graph",
          entityKind: glossaryTermKind,
          fields: { identifier: "graph", name: "Graph", definition: "Nodes", status: "active" },
          evidence: BROKEN_EV,
          validFrom: BROKEN_EV.verifiedAt,
        },
        {
          intent: "relation",
          relationType: "defines",
          fromRef: "doc.document:missing",
          fromKind: documentKind,
          toRef: "doc.term:graph",
          toKind: glossaryTermKind,
          evidence: BROKEN_EV,
          validFrom: BROKEN_EV.verifiedAt,
        },
      ],
    }),
});

void test("markdown fill without document or file attaches direct source evidence to ADR and emits no terms", async () => {
  const { res, items, sha } = await runCase(["adr", "glossary-term"], ["markdown"], "no-doc");
  assert.deepEqual(
    [res.outcome, res.value.status, res.value.skippedKinds, res.value.problems],
    ["committed", "completed", [], []],
  );
  assert.ok(!items.some((i) => i.kind === "node" && i.value.entityType === "document"));
  assert.ok(!items.some((i) => i.kind === "node" && i.value.entityType === "glossary-term"));
  const adrEv = evOf(items.find((i) => i.kind === "node" && i.value.entityType === "adr"));
  assert.deepEqual([adrEv?.path, adrEv?.commitSha, adrEv?.lineStart], ["docs/adr/adr-0001.md", sha, 1]);
});
void test("markdown fill without document links ADR directly to file when enabled and emits no terms", async () => {
  const only = [
    "repository",
    "directory",
    "file",
    "module",
    "symbol",
    "account",
    "commit",
    "person",
    "adr",
    "glossary-term",
  ];
  const { res, items } = await runCase(only, ["repo", "markdown"], "file-link");
  assert.deepEqual(
    [res.outcome, res.value.status, res.value.skippedKinds, res.value.problems],
    ["committed", "completed", [], []],
  );
  assert.ok(!items.some((i) => i.kind === "node" && i.value.entityType === "document"));
  assert.ok(!items.some((i) => i.kind === "node" && i.value.entityType === "glossary-term"));
  assert.equal(
    evOf(items.find((i) => i.kind === "edge" && i.value.relationType === "describes"))?.path,
    "docs/adr/adr-0001.md",
  );
});
void test("markdown fill with document enabled keeps document entities and relations without terms", async () => {
  const { res, items } = await runCase(["document", "adr", "glossary-term"], ["markdown"], "with-doc");
  assert.deepEqual(
    [res.outcome, res.value.status, res.value.skippedKinds, res.value.problems],
    ["committed", "completed", [], []],
  );
  assert.ok(items.some((i) => i.kind === "node" && i.value.entityType === "document"));
  assert.ok(items.some((i) => i.kind === "edge" && i.value.relationType === "documents"));
  assert.ok(!items.some((i) => i.kind === "node" && i.value.entityType === "glossary-term"));
});
void test("fill executor explicitly reports skipped entity kinds and broken deterministic relations", async () => {
  const { res } = await runCase(["glossary-term"], ["broken"], "broken-rel", [brokenProducer()]);
  assert.deepEqual([res.outcome, res.value.status, res.value.skippedKinds], ["committed", "partial", [documentKind]]);
  assert.ok(
    res.value.problems.some(
      (p) => p.path === "docs/glossary.md" && p.line === 3 && p.message.includes(`from:${documentKind}`),
    ),
  );
});
