import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { resolveFixtureSource } from "./fill-source-fixture.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import type { FillProducer } from "../packages/contracts/fill/src/index.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operationRegistry, operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { adrKind, createEntityAdr, entityAdr } from "../plugins/entity/adr/src/index.ts";
import { createEntityDatabase, databaseKind, entityDatabase } from "../plugins/entity/database/src/index.ts";
import { createEntityDirectory, directoryKind, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityDocument, documentKind, entityDocument } from "../plugins/entity/document/src/index.ts";
import { createEntityFile, entityFile, fileKind } from "../plugins/entity/file/src/index.ts";
import { createEntityGlossaryTerm, entityGlossaryTerm } from "../plugins/entity/glossary-term/src/index.ts";
import { createEntityModule, entityModule, moduleKind } from "../plugins/entity/module/src/index.ts";
import { accountKind, createEntityAccount, entityAccount } from "../plugins/entity/account/src/index.ts";
import { commitKind, createEntityCommit, entityCommit } from "../plugins/entity/commit/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createEntityRepository, entityRepository, repositoryKind } from "../plugins/entity/repository/src/index.ts";
import { createEntitySymbol, entitySymbol, symbolKind } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable, tableKind } from "../plugins/entity/table/src/index.ts";
import { createFillDbSchema, fillDbSchema } from "../plugins/fill/db-schema/src/index.ts";
import { createFillMarkdown, fillMarkdown } from "../plugins/fill/markdown/src/index.ts";
import { createFillRepo, fillRepo } from "../plugins/fill/repo/src/index.ts";
import { createFill } from "../plugins/platform/fill/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
type Env = { outcome: string; value: { status: string; skippedKinds: string[] } };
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
const MK = { document: documentKind, adr: adrKind, repository: repositoryKind, file: fileKind };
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
  ["document", entityDocument, createEntityDocument],
  ["adr", entityAdr, createEntityAdr],
  ["glossary-term", entityGlossaryTerm, createEntityGlossaryTerm],
  ["database", entityDatabase, createEntityDatabase],
  ["table", entityTable, createEntityTable],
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
  "fill.db-schema": { read: [], provide: [fillDbSchema] },
  "platform.fill": {
    read: [operations, operationRegistry, fillRepo, fillMarkdown, fillDbSchema],
    provide: [{ name: "fill", version: "1.0.0" }],
  },
  operations: { read: act.map(([, t]) => t), provide: [operations, operationRegistry] },
});
function fixtureHost(act: readonly (typeof ENT)[number][]) {
  const perms = ["graph.read", "fill.read", "fill.write", ...act.flatMap(([p]) => [`${p}.read`, `${p}.write`])];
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
function makeK(opts: { skip?: string[]; extra?: FillProducer[]; document?: string } = {}) {
  const act = ENT.filter(([p]) => !opts.skip?.includes(p));
  const host = fixtureHost(act);
  const now = () => "2026-12-20T00:00:00.000Z";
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
        kinds: opts.document ? { ...MK, document: opts.document } : MK,
        relations: MARKDOWN_RELATIONS,
        adrRules: ADR_MATCH_RULES,
        docKindRules: documentKindRules,
      }),
      createFillDbSchema({ kinds: DK, relations: DB_SCHEMA_RELATIONS, tableFields: DB_SCHEMA_TABLE_FIELDS }),
      createFill({
        resolveSource: resolveFixtureSource,
        producerTokens: [fillRepo, fillMarkdown, fillDbSchema],
        producers: opts.extra ?? [],
        now,
      }),
    ],
    grants: grantsOf(act, entPlugins),
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
}
function makeMdFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-md-"));
  const put = (r: string, c: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, r)), { recursive: true });
    fs.writeFileSync(path.join(dir, r), c, "utf8");
  };
  put("README.md", "# App\n");
  put("docs/adr/adr-0001.md", "---\nstatus: accepted\n---\n# ADR-0001\n\n## Context\nC.\n\n## Decision\nD.\n");
  put("docs/glossary.md", "# Glossary\n\n- **Graph**: Nodes.\n");
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  git("init");
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  git("add", ".");
  git("commit", "-m", "fx");
  return {
    dir,
    cleanup: () => {
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
void test("fill.producers exposes canonical kinds matching active schemas and owner overrides", async () => {
  const k = makeK();
  await k.start();
  try {
    const res = (await k.use(operations, (o) => o.invoke("fill.producers", {}))) as {
      items: Array<{ produces: string[] }>;
    };
    const kinds = new Set<string>();
    for (const [p] of ENT) {
      if (p === "glossary-term" || p === "person") continue;
      kinds.add(((await k.use(operations, (o) => o.invoke(`${p}.schema`, {}))) as { kind: string }).kind);
    }
    assert.deepEqual(new Set(res.items.flatMap((p) => p.produces)), kinds);
  } finally {
    await k.stop();
  }
  const k2 = makeK({ document: "knowledge.document" });
  await k2.start();
  try {
    const res = (await k2.use(operations, (o) => o.invoke("fill.producers", {}))) as {
      items: Array<{ id: string; produces: string[] }>;
    };
    assert.ok(res.items.find((p) => p.id === "markdown")?.produces.includes("knowledge.document"));
  } finally {
    await k2.stop();
  }
});
void test("fill.plan builds unified DAG plan with AI requirement and skips missing producers", async () => {
  const agent: FillProducer = {
    id: "agent",
    name: "Agent",
    coverage: "gaps",
    capabilities: ["ai", "graph.read"],
    requiresAi: true,
    produces: "*",
    run: () => Promise.resolve({ producerId: "agent", commitSha: "abc", intents: [] }),
  };
  const k = makeK({ extra: [agent] });
  await k.start();
  try {
    const defaultPlan = (await k.use(operations, (o) => o.invoke("fill.plan", undefined))) as {
      nodes: Array<{ id: string; pluginId: string }>;
      producers: Array<{ id: string }>;
      blockedByAi?: { nodeIds: string[]; message: string };
    };
    assert.ok(defaultPlan.nodes.length > 0);
    assert.equal(defaultPlan.blockedByAi, undefined);
    const p = (await k.use(operations, (o) =>
      o.invoke("fill.plan", { producers: ["agent", "repo", "markdown", "missing"] }),
    )) as {
      nodes: Array<{ id: string; pluginId: string; dependsOn: string[]; requiresAi?: boolean }>;
      producers: Array<{ id: string }>;
      skipped: string[];
      blockedByAi?: { nodeIds: string[]; message: string };
    };
    assert.deepEqual(p.skipped, ["missing"]);
    assert.ok(p.nodes.some((n) => n.pluginId === "markdown" && n.dependsOn.some((d) => d.startsWith("repo:"))));
    assert.ok(p.blockedByAi && p.blockedByAi.nodeIds.length > 0);
    assert.match(p.blockedByAi.message, /CLI\/MCP/);
  } finally {
    await k.stop();
  }
});
void test("fill.run accepts source.kind null as default git-repo", async () => {
  const fx = makeMdFixture();
  const k = makeK();
  await k.start();
  try {
    const resNull = (await k.use(operations, (o) =>
      o.invoke("fill.run", { source: { kind: null, path: fx.dir }, producers: ["markdown"], requestId: "null-kind" }),
    )) as Env;
    assert.equal(resNull.outcome, "committed");
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
void test("fill.run skips disabled entity plugins fail-closed without orphan nodes", async () => {
  const fx = makeMdFixture();
  const k = makeK({ skip: ["adr"] });
  await k.start();
  try {
    const res = (await k.use(operations, (o) =>
      o.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        producers: ["markdown"],
        requestId: "no-adr",
      }),
    )) as Env;
    assert.deepEqual([res.outcome, res.value.status, res.value.skippedKinds], ["committed", "partial", [adrKind]]);
    const items = await k.use(
      graph,
      async (s) =>
        (await s.read({ graphId: "g-fill", subject: "alice", revision: "1" }, {}, new AbortController().signal))
          .items as Array<{ kind: string; value: Record<string, unknown> }>,
    );
    assert.ok(
      !items.some(
        (i) =>
          (i.kind === "node" && i.value.entityType === "adr") ||
          (i.kind === "edge" && i.value.relationType === "documents"),
      ),
    );
    assert.ok(
      items.some((i) => i.kind === "node" && i.value.entityType === "document") &&
        !items.some((i) => i.kind === "node" && i.value.entityType === "glossary-term"),
    );
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
function makeSchemaFixture(name: string, ddl = "CREATE TABLE widgets (id INT PRIMARY KEY, name TEXT);\n") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "madarch-schema-"));
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(dir, "db"), { recursive: true });
  fs.writeFileSync(path.join(dir, "db/schema.sql"), ddl);
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { stdio: "ignore" });
  git("init");
  git("config", "user.name", "Alice");
  git("config", "user.email", "alice@example.com");
  git("add", ".");
  git("commit", "-m", "schema");
  return {
    dir,
    name,
    cleanup: () => {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
type GItem = { kind: string; value: Record<string, unknown> };
async function graphItems(k: ReturnType<typeof makeK>): Promise<GItem[]> {
  return k.use(
    graph,
    async (s) =>
      (await s.read({ graphId: "g-fill", subject: "alice", revision: "1" }, {}, new AbortController().signal))
        .items as GItem[],
  );
}
const nodeOf = (items: readonly GItem[], type: string) =>
  items.find((i) => i.kind === "node" && i.value.entityType === type)?.value as
    | { id: string; name?: string }
    | undefined;
const nodesOf = (items: readonly GItem[], type: string) =>
  items
    .filter((i) => i.kind === "node" && i.value.entityType === type)
    .map((i) => ({ id: String(i.value.id), name: i.value.name as string | undefined }));
const hasEdge = (items: readonly GItem[], rel: string, fromId: string, toId: string) =>
  items.some(
    (i) => i.kind === "edge" && i.value.relationType === rel && i.value.fromId === fromId && i.value.toId === toId,
  );
void test("fill kinds=[table] expands repository -> database -> table chain without a pre-existing repository", async () => {
  const fx = makeSchemaFixture("schema-chain-repo");
  const k = makeK();
  await k.start();
  try {
    const res = (await k.use(operations, (o) =>
      o.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        kinds: [tableKind],
        requestId: "db-chain",
      }),
    )) as { outcome: string; value: { status: string; problems: unknown[]; skippedKinds: string[] } };
    assert.deepEqual(
      [res.outcome, res.value.status, res.value.problems, res.value.skippedKinds],
      ["committed", "completed", [], []],
    );
    const items = await graphItems(k);
    const [repo, db, table] = ["repository", "database", "table"].map((t) => nodeOf(items, t));
    assert.ok(repo && db && table, `expected repository, database and table nodes: ${JSON.stringify(items)}`);
    assert.ok(items.some((i) => i.kind === "node" && i.value.entityType === "database" && i.value.name === fx.name));
    assert.ok(
      hasEdge(items, "code.database-repository", db.id, repo.id),
      "database must be linked to expanded owner repository",
    );
    assert.ok(hasEdge(items, "code.table-database", table.id, db.id), "table must be linked to database");
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
void test("fill kinds=[table] with db-schema only and no repository reports missing owner without orphan database", async () => {
  const fx = makeSchemaFixture("schema-no-repo");
  const k = makeK();
  await k.start();
  try {
    const res = (await k.use(operations, (o) =>
      o.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        producers: ["db-schema"],
        kinds: [tableKind],
        requestId: "db-no-repo",
      }),
    )) as {
      outcome: string;
      value: { status: string; problems: Array<{ message: string }>; diagnostics?: unknown[] };
    };
    const items = await graphItems(k);
    assert.ok(
      !items.some((i) => i.kind === "node" && (i.value.entityType === "database" || i.value.entityType === "table")),
      "must not create database or table without its repository owner",
    );
    assert.notEqual(res.value.status, "completed");
    assert.ok(
      res.value.problems.some((p) => p.message.includes(`Missing owner for ${databaseKind}`)),
      `expected honest missing owner diagnostic: ${JSON.stringify(res)}`,
    );
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
void test("fill kinds=[table] with db-schema only and an existing repository attaches database and table to it", async () => {
  const fx = makeSchemaFixture("schema-ready-repo");
  const k = makeK();
  await k.start();
  try {
    await k.use(operations, (o) =>
      o.invoke("repository.upsert", { requestId: "ready-repo-1", name: fx.name, url: null, default_branch: null }),
    );
    const res = (await k.use(operations, (o) =>
      o.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        producers: ["db-schema"],
        kinds: [tableKind],
        requestId: "db-ready-repo",
      }),
    )) as { outcome: string; value: { status: string; problems: unknown[]; skippedKinds: string[] } };
    assert.deepEqual(
      [res.outcome, res.value.status, res.value.problems, res.value.skippedKinds],
      ["committed", "completed", [], []],
    );
    const items = await graphItems(k);
    const repos = nodesOf(items, "repository");
    const dbs = nodesOf(items, "database");
    const tables = nodesOf(items, "table");
    const [repo, db, table] = [repos[0], dbs[0], tables[0]];
    assert.equal(repos.length, 1);
    assert.equal(dbs.length, 1);
    assert.equal(tables.length, 1);
    assert.ok(repo && db && table, "expected existing repository plus database and table");
    assert.ok(
      hasEdge(items, "code.database-repository", db.id, repo.id),
      "database must attach to existing repository",
    );
    assert.ok(hasEdge(items, "code.table-database", table.id, db.id), "table must attach to the database");
  } finally {
    await k.stop();
    fx.cleanup();
  }
});

void test("fill persists same-name tables in distinct SQL schemas with their own columns", async () => {
  const fx = makeSchemaFixture(
    "qualified-schema-repo",
    "CREATE TABLE app.users (email TEXT); CREATE TABLE audit.users (event_id INT);",
  );
  const k = makeK();
  await k.start();
  try {
    await k.use(operations, (o) =>
      o.invoke("fill.run", {
        source: { kind: "git-repo", path: fx.dir },
        kinds: [tableKind],
        requestId: "qualified-schema",
      }),
    );
    const tables = (await graphItems(k)).filter((i) => i.kind === "node" && i.value.entityType === "table");
    assert.deepEqual(tables.map(({ value }) => value.name).sort(), ["app.users", "audit.users"]);
    assert.equal(new Set(tables.map(({ value }) => value.id)).size, 2);
    for (const { value } of tables) {
      const expected = value.name === "app.users" ? "email" : "event_id";
      assert.deepEqual(
        (value.columns as { name: string }[]).map((column) => column.name),
        [expected],
      );
    }
  } finally {
    await k.stop();
    fx.cleanup();
  }
});
