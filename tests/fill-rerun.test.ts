import { resolveFixtureSource } from "./fill-source-fixture.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS, type GraphStorage } from "../packages/contracts/graph/src/index.ts";
import { operationRegistry, operations } from "../packages/contracts/operations/src/index.ts";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { adrKind, createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityDatabase, databaseKind, entityDatabase } from "../plugins/entity/database/src/index.ts";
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
import { createEntityPerson, entityPerson, personKind } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository, repositoryKind } from "../plugins/entity/repository/src/index.ts";
import { createEntitySymbol, entitySymbol, symbolKind } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable, tableKind } from "../plugins/entity/table/src/index.ts";
import { createFillDbSchema, fillDbSchema } from "../plugins/fill/db-schema/src/index.ts";
import { createFillMarkdown, fillMarkdown } from "../plugins/fill/markdown/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
type Row = { kind: "node" | "edge"; value: Record<string, unknown> };
type Env = {
  outcome: string;
  value: { status: string; commitSha: string; nodesWritten: number; edgesWritten: number };
};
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
  DB_SCHEMA_TABLE_FIELDS,
  DB_SCHEMA_RELATIONS,
  MARKDOWN_RELATIONS,
  REPO_RELATIONS,
  documentKindRules,
} from "../apps/madarch/src/fill-kinds.ts";
const MK = { document: documentKind, adr: adrKind };
const DK = { repository: repositoryKind, file: fileKind, database: databaseKind, table: tableKind };
const ENT = [
  ["repository", repositoryKind, entityRepository, createEntityRepository],
  ["directory", directoryKind, entityDirectory, createEntityDirectory],
  ["file", fileKind, entityFile, createEntityFile],
  ["module", moduleKind, entityModule, createEntityModule],
  ["symbol", symbolKind, entitySymbol, createEntitySymbol],
  ["account", accountKind, entityAccount, createEntityAccount],
  ["commit", commitKind, entityCommit, createEntityCommit],
  ["person", personKind, entityPerson, createEntityPerson],
  ["document", documentKind, entityDocument, createEntityDocument],
  ["adr", adrKind, entityAdr, createEntityAdr],
  ["glossary-term", glossaryTermKind, entityGlossaryTerm, createEntityGlossaryTerm],
  ["database", databaseKind, entityDatabase, createEntityDatabase],
  ["table", tableKind, entityTable, createEntityTable],
] as const;
const deterministicImportScope = new AsyncLocalStorage<boolean>();
const runDeterministic = <T>(fn: () => Promise<T>): Promise<T> => deterministicImportScope.run(true, fn);
const scopeOf = (c: {
  workspaceId: string;
  principal: { id: string };
  revision: string;
  audit?: import("../packages/contracts/operations/src/index.ts").OperationContext["audit"];
}) => {
  const trusted = deterministicImportScope.getStore() === true;
  const audit =
    c.audit && trusted
      ? {
          ...c.audit,
          actor: { id: "system", kind: "system" as const, name: "System" },
          via: "system" as const,
          causedBy: c.audit.causedBy ?? {
            eventId: c.audit.runId ?? "fill.run",
            actor: c.audit.actor,
            via: c.audit.via,
          },
        }
      : c.audit;
  return {
    graphId: c.workspaceId,
    ...(audit && { audit }),
    ...(trusted && audit ? { trustedDeterministicImport: true } : {}),
    subject: c.principal.id,
    revision: c.revision,
  };
};
const activeOwner = new AsyncLocalStorage<string>();
function spyStorage() {
  const stats = { tx: 0, reads: 0, byOwner: new Map<string, number>() };
  const inner = createMemoryGraphStorage();
  const plugin: Plugin = {
    manifest: inner.manifest,
    setup(ctx) {
      const cap = Object.create(ctx) as typeof ctx;
      cap.provide = ((t: unknown, s: GraphStorage) => {
        const listEvents = s.listEvents?.bind(s);
        ctx.provide(t as typeof graphStorage, {
          transaction: (sc, sg, w) => {
            stats.tx += 1;
            const owner = activeOwner.getStore() ?? "other";
            stats.byOwner.set(owner, (stats.byOwner.get(owner) ?? 0) + 1);
            return s.transaction(sc, sg, w);
          },
          read: (sc, sg) => {
            stats.reads += 1;
            return s.read(sc, sg);
          },
          ...(listEvents && { listEvents }),
          getByIds: (sc, ids, sg) => (s.getByIds ? s.getByIds(sc, ids, sg) : s.read(sc, sg)),
        });
      }) as typeof ctx.provide;
      return inner.setup(cap);
    },
  };
  return { plugin, stats };
}
function trackOwner(owner: string, inner: Plugin): Plugin {
  return {
    manifest: inner.manifest,
    setup(ctx) {
      const cap = Object.create(ctx) as typeof ctx;
      cap.provide = ((token: unknown, service: unknown) => {
        if (service && typeof service === "object" && "operations" in service) {
          const prov = service as { operations: ReadonlyArray<{ handler: (...a: unknown[]) => unknown }> };
          const operations = Object.freeze(
            prov.operations.map((op) =>
              Object.freeze({
                ...op,
                handler: (...args: unknown[]) => activeOwner.run(owner, () => op.handler(...args)),
              }),
            ),
          );
          ctx.provide(token as typeof graphStorage, Object.freeze({ ...prov, operations }) as never);
          return;
        }
        ctx.provide(token as typeof graphStorage, service as never);
      }) as typeof ctx.provide;
      return inner.setup(cap);
    },
  };
}
function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-fill-r-"));
  const put = (r: string, c: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, r)), { recursive: true });
    fs.writeFileSync(path.join(dir, r), c, "utf8");
  };
  put(".gitignore", "ignored.ts\n");
  put("ignored.ts", "export const secret = 1;\n");
  put("node_modules/pkg/index.js", "export const d = 1;\n");
  put("package.json", '{"name":"sample-app"}');
  put("src/math.ts", "export function add(a: number, b: number) { return a + b; }\n");
  put("src/app.ts", 'import { add } from "./math.ts";\nexport class Calc { run() { return add(1, 2); } }\n');
  put("README.md", "# Sample App\n");
  put("docs/adr/adr-0001.md", "---\nstatus: accepted\n---\n# ADR-0001\n\n## Context\nC.\n\n## Decision\nD.\n");
  put("docs/glossary.md", "# Glossary\n\n- **Graph**: Nodes.\n");
  put("db/schema.sql", "CREATE TABLE items (id TEXT PRIMARY KEY);\nCREATE TEMP TABLE tmp_work (id INT);\n");
  put("db/drizzle.ts", 'export const orders = pgTable("orders", { id: text("id") });\n');
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  git("init");
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  git("add", ".");
  git("commit", "-m", "fx");
  return {
    dir,
    sha: execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
const grants = {
  "graph-storage-memory": { read: [], provide: [graphStorage] },
  "system.graph": { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] },
  ...Object.fromEntries(
    ENT.map(([p, kind, t]) => [
      `system.entity.${p}`,
      { read: [graph], provide: [{ ...t, extensions: [{ slot: "entity", id: kind }] }] },
    ]),
  ),
  "fill.repo": { read: [], provide: [fillRepo] },
  "fill.markdown": { read: [], provide: [fillMarkdown] },
  "fill.db-schema": { read: [], provide: [fillDbSchema] },
  "platform.fill": {
    read: [operations, operationRegistry, fillRepo, fillMarkdown, fillDbSchema],
    provide: [{ name: "fill", version: "1.0.0" }],
  },
  operations: { read: ENT.map(([, , t]) => t), provide: [operations, operationRegistry] },
};
function makeHost() {
  const perms = ["graph.read", "fill.read", "fill.write", ...ENT.flatMap(([p]) => [`${p}.read`, `${p}.write`])];
  return {
    current: () => ({
      principal: { id: "alice" },
      workspaceId: "g-fill",
      revision: "1",
      permissions: perms,
      opaque: undefined,
      signal: new AbortController().signal,
    }),
    subscribe: () => () => {},
  };
}
function makeK(now: () => string) {
  const host = makeHost();
  const spy = spyStorage();
  const plugins = [
    spy.plugin,
    createGraph(),
    ...ENT.map(([p, , , cr]) => trackOwner(p, cr({ resolveScope: scopeOf, now }))),
    createOperations({
      validator: createContractValidator(),
      host,
      providers: ENT.map(([p, , token]) => ({ token, owner: p, prefix: p })),
      allowRegistration: true,
    }),
    createFillRepo({ kinds: RK, relations: REPO_RELATIONS }),
    createFillMarkdown({
      kinds: MK,
      relations: MARKDOWN_RELATIONS,
      adrRules: ADR_MATCH_RULES,
      docKindRules: documentKindRules,
    }),
    createFillDbSchema({ kinds: DK, relations: DB_SCHEMA_RELATIONS, tableFields: DB_SCHEMA_TABLE_FIELDS }),
    createFill({
      resolveSource: resolveFixtureSource,
      producerTokens: [fillRepo, fillMarkdown, fillDbSchema],
      now,
      runDeterministic,
    }),
  ];
  return {
    kernel: createKernel({
      plugins,
      grants,
      inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
    }),
    stats: spy.stats,
  };
}
const str = (o: Record<string, unknown>, k: string) => (typeof o[k] === "string" ? o[k] : "");
const readAll = (k: ReturnType<typeof createKernel>) =>
  k.use(graph, async (s) =>
    (
      (
        await s.read(
          { graphId: "g-fill", subject: "alice", revision: "1" },
          { includeJustifications: true },
          new AbortController().signal,
        )
      ).items as Array<{ fact: Row }>
    ).map((r) => r.fact),
  );
const vers = (items: Row[]) => new Map(items.map((i) => [`${i.kind}:${str(i.value, "id")}`, i.value.version]));
async function assertChunkHistory(k: ReturnType<typeof createKernel>, items1: Row[]) {
  const scope = { graphId: "g-fill", subject: "alice", revision: "1" };
  const page = await k.use(graph, (g) =>
    g.listEvents?.(scope, { topic: "fill.chunk.completed", limit: 200 }, new AbortController().signal),
  );
  const events = page?.items.filter((event) => (event.payload as { runId: string }).runId === "r2") ?? [];
  assert.ok(events.length > 0 && events.length < 20);
  assert.equal(new Set(events.map((event) => event.id)).size, events.length);
  for (const event of events) {
    await k.use(graph, async (g) => {
      const requestId = event.id.slice(0, -":progress".length);
      const targets = await g.listBatchTranslationTargets?.(scope, requestId, 0, 1, new AbortController().signal);
      assert.deepEqual(targets, { items: [] });
    });
  }

  const dirs = items1.filter((row) => row.value["entityType"] === "directory");
  assert.ok(dirs.length > 0);
  const ids = new Set(items1.filter((row) => row.kind === "node").map((row) => row.value["id"]));
  assert.ok(
    items1
      .filter((row) => row.kind === "edge")
      .every(({ value }) => ids.has(value["fromId"]) && ids.has(value["toId"])),
  );
  assert.equal(items1.filter(({ value }) => value["relationType"] === "code.directory-repository").length, dirs.length);
  assert.deepEqual(vers(await readAll(k)), vers(items1));
}
function assertOwnerChunks(counts: ReadonlyMap<string, number>) {
  const other = [...counts].filter(([owner]) => owner !== "account" && owner !== "commit");
  assert.ok(other.reduce((sum, [, count]) => sum + count, 0) < 20);
  for (const owner of ["account", "commit"]) {
    const count = counts.get(owner) ?? 0;
    assert.ok(count > 0 && count <= 2, `${owner}: expected 1–2 chunks, got ${String(count)}`);
  }
}
void test("fill.run writes via entity ops and rerun has zero fact writes and version bumps", async () => {
  const fx = makeFixture();
  let tick = 0;
  const { kernel: k, stats } = makeK(() => `2026-12-20T00:00:${String(tick++).padStart(2, "0")}.000Z`);
  await k.start();
  try {
    const src = { kind: "git-repo", path: fx.dir };
    const r1 = (await k.use(operations, (o) => o.invoke("fill.run", { source: src, requestId: "r1" }))) as Env;
    assert.deepEqual(
      [r1.outcome, r1.value.status, r1.value.commitSha, stats.reads],
      ["committed", "completed", fx.sha, 0],
    );
    const r1Owners = new Map(stats.byOwner);
    assertOwnerChunks(r1Owners);
    const items1 = await readAll(k);
    const readsBefore = stats.reads;
    const r2 = (await k.use(operations, (o) => o.invoke("fill.run", { source: src, requestId: "r2" }))) as Env;
    assert.deepEqual(
      [r2.outcome, r2.value.nodesWritten, r2.value.edgesWritten, stats.reads],
      ["committed", 0, 0, readsBefore],
    );
    const r2Owners = new Map([...stats.byOwner].map(([owner, count]) => [owner, count - (r1Owners.get(owner) ?? 0)]));
    assertOwnerChunks(r2Owners);
    const r3 = (await k.use(operations, (o) => o.invoke("fill.run", { source: src, requestId: "r2" }))) as Env;
    assert.deepEqual([r3.outcome, r3.value.nodesWritten, r3.value.edgesWritten], ["committed", 0, 0]);
    assert.deepEqual(vers(await readAll(k)), vers(items1));
    await assertChunkHistory(k, items1);
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
