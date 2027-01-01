import { deterministicFillRun, fillPlan, fixtureFillOperations } from "../test-support/fill-test-operations.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { resolveFixtureSource } from "./fill-source-fixture.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  decodeGraphReadRow,
  graph,
  graphStorage,
  type GraphStorage,
  GRAPH_EVENTS,
} from "../packages/contracts/graph/src/index.ts";
import { operationRegistry, operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { DB_SCHEMA_RELATIONS, DB_SCHEMA_TABLE_FIELDS, REPO_RELATIONS } from "../apps/madarch/src/fill-kinds.ts";
import { createEntityDatabase, databaseKind, entityDatabase } from "../plugins/entity/database/src/index.ts";
import { createEntityDirectory, directoryKind, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityFile, entityFile, fileKind } from "../plugins/entity/file/src/index.ts";
import { createEntityModule, entityModule, moduleKind } from "../plugins/entity/module/src/index.ts";
import { accountKind, createEntityAccount, entityAccount } from "../plugins/entity/account/src/index.ts";
import { commitKind, createEntityCommit, entityCommit } from "../plugins/entity/commit/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository, repositoryKind } from "../plugins/entity/repository/src/index.ts";
import { createEntitySymbol, entitySymbol, symbolKind } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable, tableKind } from "../plugins/entity/table/src/index.ts";
import { createFillDbSchema, fillDbSchema } from "../plugins/fill/db-schema/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
const repositoryUpsert = fixtureFillOperations("repository").upsert;
const RK = {
  repository: repositoryKind,
  directory: directoryKind,
  file: fileKind,
  module: moduleKind,
  symbol: symbolKind,
  account: accountKind,
  commit: commitKind,
};
const DK = { repository: repositoryKind, file: fileKind, database: databaseKind, table: tableKind };
const ENT = [
  ["repository", entityRepository, createEntityRepository],
  ["directory", entityDirectory, createEntityDirectory],
  ["file", entityFile, createEntityFile],
  ["module", entityModule, createEntityModule],
  ["symbol", entitySymbol, createEntitySymbol],
  ["account", entityAccount, createEntityAccount],
  ["commit", entityCommit, createEntityCommit],
  ["person", entityPerson, createEntityPerson],
  ["database", entityDatabase, createEntityDatabase],
  ["table", entityTable, createEntityTable],
] as const;
const SCOPE = { graphId: "g-reg", subject: "alice", revision: "1" };
const scopeOf = (c: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
const grants = {
  "graph-storage-memory": { read: [], provide: [graphStorage] },
  "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
  "fill.repo": { read: [], provide: [fillRepo] },
  "fill.db-schema": { read: [], provide: [fillDbSchema] },
  "platform.fill": {
    read: [operations, operationRegistry, fillRepo, fillDbSchema],
    provide: [{ name: "fill", version: "1.0.0" }],
  },
  operations: { read: ENT.map(([, t]) => t), provide: [operations, operationRegistry] },
};
function wrapStore(seedCount: number) {
  const seed = seedCount
    ? {
        graphId: SCOPE.graphId,
        items: Array.from({ length: seedCount }, (_, i) => ({
          id: `node:f-${String(i)}`,
          fact: { kind: "node", value: { id: `f-${String(i)}`, entityType: "filler", version: 1 } },
          validFrom: "2026-01-01T00:00:00.000Z",
        })),
      }
    : undefined;
  let reads = 0;
  const inner = createMemoryGraphStorage(seed);
  const plugin: Plugin = {
    manifest: inner.manifest,
    setup(ctx) {
      const cap = Object.create(ctx) as typeof ctx;
      cap.provide = (token, service, forConsumer) => {
        if (token.name !== graphStorage.name) return ctx.provide(token, service, forConsumer);
        const s = service as GraphStorage;
        return ctx.provide(graphStorage, {
          transaction: s.transaction.bind(s),
          read: (sc, sg) => {
            reads += 1;
            return s.read(sc, sg);
          },
          getByIds: (sc, ids, sg) => (s.getByIds ? s.getByIds(sc, ids, sg) : s.read(sc, sg)),
        });
      };
      return inner.setup(cap);
    },
  };
  return { plugin, getReads: () => reads };
}
function makeRepo(name: string, files: Record<string, string>) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "madarch-reg-")), name);
  for (const [rel, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), c, "utf8");
  }
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  git("init");
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  git("add", ".");
  git("commit", "-m", "i");
  return {
    dir,
    cleanup: () => {
      fs.rmSync(path.dirname(dir), { recursive: true, force: true });
    },
  };
}
const entityGrants = (plugins: readonly Plugin[]) =>
  Object.fromEntries(plugins.map((p) => [p.manifest.id, { read: [graph], provide: p.manifest.provides }]));
function makeEnv(opts: { perms?: string[]; seed?: number } = {}) {
  const perms = opts.perms ?? [
    "graph.read",
    "fill.read",
    "fill.write",
    ...ENT.flatMap(([p]) => [`${p}.read`, `${p}.write`]),
  ];
  const host = {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: SCOPE.graphId,
      revision: "1",
      permissions: perms,
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
  const [store, now] = [wrapStore(opts.seed ?? 0), () => "2026-12-20T00:00:00.000Z"];
  const entityPlugins = ENT.map(([, , cr]) => cr({ resolveScope: scopeOf, now }));
  const plugins = [
    store.plugin,
    createGraph(),
    ...entityPlugins,
    createOperations({
      validator: createContractValidator(),
      host,
      providers: ENT.map(([p, token]) => ({ token, owner: p, prefix: p })),
      allowRegistration: true,
    }),
    createFillRepo({ kinds: RK, relations: REPO_RELATIONS }),
    createFillDbSchema({ kinds: DK, relations: DB_SCHEMA_RELATIONS, tableFields: DB_SCHEMA_TABLE_FIELDS }),
    createFill({ resolveSource: resolveFixtureSource, producerTokens: [fillRepo, fillDbSchema], now }),
  ];
  const kernel = createFixtureKernel(plugins, entityPlugins);
  return { kernel, getReads: store.getReads };
}
function createFixtureKernel(plugins: readonly Plugin[], entityPlugins: readonly Plugin[]) {
  return createKernel({
    plugins,
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    grants: { ...grants, ...entityGrants(entityPlugins) },
  });
}
void test("finding #1: fill.run succeeds on >40k rows with zero full-graph scans", async () => {
  const repo = makeRepo("big", { "src/a.ts": "export const x = 1;\n", "db/schema.sql": "CREATE TABLE t1 (id INT);\n" });
  const env = makeEnv({ seed: 40200 });
  await env.kernel.start();
  try {
    const r = await env.kernel.use(operations, (o) =>
      deterministicFillRun.call(o, { source: { kind: "git-repo", path: repo.dir }, requestId: "big-1" }),
    );
    assert.deepEqual([r.outcome, r.value.status, env.getReads()], ["committed", "completed", 0]);
    assert.ok(r.value.nodesWritten > 0);
  } finally {
    await env.kernel.stop();
    repo.cleanup();
  }
});
void test("finding #3: file.write without file.read skips code.file without failing repo", async () => {
  const repo = makeRepo("perm", { "package.json": '{"name":"p1"}', "src/a.ts": "export const x = 1;\n" });
  const perms = [
    "graph.read",
    "fill.read",
    "fill.write",
    "file.write",
    ...ENT.filter(([p]) => p !== "file").flatMap(([p]) => [`${p}.read`, `${p}.write`]),
  ];
  const env = makeEnv({ perms });
  await env.kernel.start();
  try {
    const plan = await env.kernel.use(operations, (o) => fillPlan.call(o, { producers: ["repo"] }));
    const r = await env.kernel.use(operations, (o) =>
      deterministicFillRun.call(o, {
        source: { kind: "git-repo", path: repo.dir },
        producers: ["repo"],
        requestId: "p-1",
      }),
    );
    assert.ok(
      plan.disabledKinds.includes(fileKind) && r.value.skippedKinds.includes(fileKind) && r.value.nodesWritten > 0,
    );
    assert.deepEqual([r.outcome, r.value.status], ["committed", "partial"]);
  } finally {
    await env.kernel.stop();
    repo.cleanup();
  }
});
void test("finding #4: db-schema scopes file lookup by repository owner", async () => {
  const [repoA, repoB, env] = [
    makeRepo("repo-a", { "db/schema.sql": "CREATE TABLE alpha (id INT);\n" }),
    makeRepo("repo-b", { "db/schema.sql": "CREATE TABLE beta (id INT);\n" }),
    makeEnv(),
  ];
  await env.kernel.start();
  try {
    const run = (d: string, r: string, pr: string[], req: string) =>
      env.kernel.use(operations, (o) =>
        deterministicFillRun.call(o, {
          source: { kind: "git-repo", path: d, repository: r },
          producers: pr,
          requestId: req,
        }),
      );
    await run(repoA.dir, "repo-a", ["repo"], "a-1");
    await env.kernel.use(operations, (o) => repositoryUpsert.call(o, { requestId: "rb-1", name: "repo-b" }));
    await run(repoB.dir, "repo-b", ["db-schema"], "b-1");
    const items = await env.kernel.use(graph, async (g) => {
      const page = await g.read(SCOPE, {}, new AbortController().signal);
      return page.items.map((item) => {
        const row = decodeGraphReadRow(item);
        assert.ok(row, "Expected a graph fact");
        return row.fact;
      });
    });
    const beta = items.find((i) => i.kind === "node" && i.value.entityType === "table" && i.value.name === "beta");
    assert.ok(
      beta &&
        !items.some(
          (i) => i.kind === "edge" && i.value.relationType === "code.writes-table" && i.value.toId === beta.value.id,
        ),
    );
  } finally {
    await env.kernel.stop();
    repoA.cleanup();
    repoB.cleanup();
  }
});
