import { z } from "zod";
import { defineOperation } from "../packages/contracts/operations/src/index.ts";
import { fillRun } from "../test-support/fill-test-operations.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import { resolveFixtureSource } from "./fill-source-fixture.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import {
  decodeGraphReadRow,
  graph,
  graphRow,
  graphStorage,
  GRAPH_EVENTS,
  type GraphRow,
} from "../packages/contracts/graph/src/index.ts";
import { operationRegistry, operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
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

type ItemRow = NonNullable<ReturnType<typeof decodeGraphReadRow>>["fact"];
const producerRunReply = graphRow.and(
  z.object({
    outcome: z.string(),
    value: z.object({
      status: z.string(),
      producers: z.array(z.object({ producerId: z.string(), status: z.string() })),
    }),
  }),
);
const runWithProducerStatus = defineOperation<GraphRow, z.infer<typeof producerRunReply>>(fillRun.name, (raw) =>
  producerRunReply.parse(raw),
);
const BROKEN: FillProducer = {
  id: "broken",
  name: "Broken",
  capabilities: ["snapshot"],
  coverage: "full",
  produces: ["org.person"],
  run: () => Promise.reject(new Error("boom")),
};
const ENTITIES = [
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
const scopeOf = (c: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: c.workspaceId,
  subject: c.principal.id,
  revision: c.revision,
});
function fillGrants(tokens: readonly { name: string; version: string }[], entPlugins: readonly Plugin[]) {
  return {
    "graph-storage-memory": { read: [], provide: [graphStorage] },
    "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
    ...Object.fromEntries(entPlugins.map((pl) => [pl.manifest.id, { read: [graph], provide: pl.manifest.provides }])),
    "fill.repo": { read: [], provide: [fillRepo] },
    "fill.db-schema": { read: [], provide: [fillDbSchema] },
    "platform.fill": {
      read: [operations, operationRegistry, ...tokens],
      provide: [{ name: "fill", version: "1.0.0" }],
    },
    operations: { read: ENTITIES.map(([, t]) => t), provide: [operations, operationRegistry] },
  };
}
const fillOperations = (host: Parameters<typeof createOperations>[0]["host"]) =>
  createOperations({
    validator: createContractValidator(),
    host,
    providers: ENTITIES.map(([p, token]) => ({ token, owner: p, prefix: p })),
    allowRegistration: true,
  });
function makeKernel() {
  const perms = ["graph.read", "fill.read", "fill.write", ...ENTITIES.flatMap(([p]) => [`${p}.read`, `${p}.write`])];
  const host = {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "g-iso",
      revision: "1",
      permissions: perms,
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
  const [now, tokens] = [() => "2026-12-20T00:00:00.000Z", [fillRepo, fillDbSchema]];
  const entPlugins = ENTITIES.map(([, , cr]) => cr({ resolveScope: scopeOf, now }));
  const rk = {
    repository: repositoryKind,
    directory: directoryKind,
    file: fileKind,
    module: moduleKind,
    symbol: symbolKind,
    account: accountKind,
    commit: commitKind,
  };
  const dk = { repository: repositoryKind, file: fileKind, database: databaseKind, table: tableKind };
  return createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      ...entPlugins,
      fillOperations(host),
      createFillRepo({ kinds: rk, relations: REPO_RELATIONS }),
      createFillDbSchema({ kinds: dk, relations: DB_SCHEMA_RELATIONS, tableFields: DB_SCHEMA_TABLE_FIELDS }),
      createFill({ resolveSource: resolveFixtureSource, producerTokens: tokens, producers: [BROKEN], now }),
    ],
    grants: fillGrants(tokens, entPlugins),
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
}
const strField = (obj: GraphRow, key: string): string => (typeof obj[key] === "string" ? obj[key] : "");
async function readItems(kernel: ReturnType<typeof createKernel>): Promise<ItemRow[]> {
  return kernel.use(graph, async (svc) => {
    const page = await svc.read(
      { graphId: "g-iso", subject: "alice", revision: "1" },
      { includeJustifications: true },
      new AbortController().signal,
    );
    return page.items.map((item) => {
      const row = decodeGraphReadRow(item);
      assert.ok(row, "Expected a graph fact");
      return row.fact;
    });
  });
}
void test("fill.run isolates failing producers, handles abort, and extracts real madarch tables", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-fill-iso-"));
  fs.writeFileSync(path.join(dir, "index.ts"), "export const answer = 42;\n", "utf8");
  const kernel = makeKernel();
  await kernel.start();
  try {
    const res = await kernel.use(operations, (ops) =>
      runWithProducerStatus.call(ops, { source: { kind: "directory", path: dir } }),
    );
    assert.equal(res.value.status, "partial");
    assert.equal(res.value.producers.find((p) => p.producerId === "broken")?.status, "failed");
    assert.equal(res.value.producers.find((p) => p.producerId === "repo")?.status, "completed");
    const real = await kernel.use(operations, (ops) =>
      runWithProducerStatus.call(ops, {
        source: { kind: "git-repo", path: path.resolve("."), include: ["plugins/storage/graph"] },
        producers: ["repo", "db-schema"],
      }),
    );
    assert.equal(real.outcome, "committed");
    const tables = (await readItems(kernel)).filter((i) => i.kind === "node" && i.value.entityType === "table");
    const names = new Set(tables.map((t) => strField(t.value, "name")));
    assert.ok(names.has("madarch_graph_justifications") && names.has("madarch_graph_receipts"));
    const ac = new AbortController();
    ac.abort(new Error("cancel"));
    await assert.rejects(() =>
      kernel.use(operations, (ops) =>
        runWithProducerStatus.call(ops, { source: { kind: "directory", path: dir } }, ac.signal),
      ),
    );
  } finally {
    await kernel.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
