import assert from "node:assert/strict";
import { test } from "node:test";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { entityId } from "../packages/entity-runtime/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityStatement, entityStatement } from "../plugins/entity/statement/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createPostgresGraphStorage } from "../plugins/storage/graph/src/index.ts";
import { createPostgres } from "../plugins/storage/postgres/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

const pgUrl = process.env["MADARCH_TEST_PG_URL"];
const draft = {
  name: "shared",
  page: "home",
  order: 1,
  text: "Shared statement",
  language: "en",
  author: "fixture",
  authorKind: "person",
  availability: "available",
  support: "supported",
  acceptance: "proposed",
  freshness: "fresh",
};
type Value = { entity: { id: string; version: number } };
const resolveScope = ({ principal, workspaceId, revision }: OperationContext) => ({
  graphId: workspaceId,
  subject: principal.id,
  revision,
});
type Invoke = (name: string, input: unknown) => Promise<unknown>;
type Seed = (kind: "node" | "edge", value: Record<string, unknown>) => Promise<void>;
async function withStatements(run: (invoke: Invoke, seed: Seed) => Promise<void>) {
  const graphId = `statement-${crypto.randomUUID()}`;
  const host = createTestHost("fixture", graphId, ["statement.read", "statement.write"]);
  const registry = createOperations({
    host,
    providers: [{ token: entityStatement, owner: "statement", prefix: "statement" }],
  });
  const storage = pgUrl
    ? [createPostgres({ connectionString: pgUrl }), createPostgresGraphStorage()]
    : [createMemoryGraphStorage()];
  const plugins = [...storage, createGraph(), createEntityStatement({ resolveScope }), registry];
  const grants = Object.fromEntries(
    plugins.map(({ manifest: m }) => [m.id, { read: m.requires, provide: m.provides }]),
  );
  const kernel = createKernel({ plugins, grants });
  await kernel.start();
  try {
    const invoke: Invoke = (name, input) => kernel.use(operations, (o) => o.invoke(`statement.${name}`, input));
    const seed: Seed = (kind, value) =>
      kernel.use(graph, async (g) => {
        const scope = { graphId, subject: "fixture", revision: "r1" };
        const result = await g.apply(scope, crypto.randomUUID(), [{ kind, value }], new AbortController().signal);
        assert.equal(result.outcome, "committed");
      });
    await run(invoke, seed);
  } finally {
    await kernel.stop();
  }
}

void test("statement identity is independent of the legacy page", () =>
  withStatements(async (invoke) => {
    const first = (await invoke("upsert", { ...draft, requestId: "one" })) as { value: Value };
    const second = (await invoke("upsert", { ...draft, page: "adr", requestId: "two" })) as { value: Value };
    assert.equal(first.value.entity.id, second.value.entity.id);
    assert.deepEqual(await invoke("resolve", { name: draft.name }), { entity: second.value.entity });
  }));

void test("an existing legacy name never acquires a second identity", () =>
  withStatements(async (invoke, seed) => {
    const id = await entityId("statement", ["archived", "legacy", null]);
    await seed("node", { ...draft, id, entityType: "statement", name: "legacy", page: "archived" });
    await assert.rejects(invoke("upsert", { ...draft, name: "legacy", requestId: "duplicate" }), /operation failed/i);
    const list = (await invoke("list", {})) as { total: number };
    assert.equal(list.total, 1);
  }));

void test("statement delete requires the current version and no live relations, even if hidden", () =>
  withStatements(async (invoke, seed) => {
    const {
      value: { entity },
    } = (await invoke("upsert", { ...draft, requestId: "create" })) as { value: Value };
    const remove = (expectedVersion: number) =>
      invoke("delete", { id: entity.id, expectedVersion, requestId: `delete:${String(expectedVersion)}` });
    assert.deepEqual(await remove(entity.version + 1), { outcome: "rolled_back", conflict: "version" });
    const edge = { id: "hidden-edge", relationType: "has-statement", fromId: "hidden-block", toId: entity.id };
    await seed("node", { id: edge.fromId, entityType: "block", version: 1 });
    await seed("edge", { ...edge, version: 1, active: true });
    assert.deepEqual(await remove(entity.version), { outcome: "rolled_back", conflict: "relations" });
    await seed("edge", { ...edge, version: 2, active: false });
    assert.deepEqual(await remove(entity.version), { outcome: "committed" });
    assert.equal(await invoke("get", { id: entity.id }), null);
  }));
