import assert from "node:assert/strict";
import { it } from "node:test";
import { loadEntitySchemas } from "../packages/entity-runtime/src/index.ts";
import { graph } from "../packages/contracts/graph/src/index.ts";
import { operations, type OperationContext } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createEntityComponent, entityComponent } from "../plugins/entity/component/src/index.ts";
import { createEntityDatabase, entityDatabase } from "../plugins/entity/database/src/index.ts";
import { createEntityDirectory, entityDirectory } from "../plugins/entity/directory/src/index.ts";
import { createEntityFile, entityFile } from "../plugins/entity/file/src/index.ts";
import { createEntityMilestone, entityMilestone } from "../plugins/entity/milestone/src/index.ts";
import { createEntityModule, entityModule } from "../plugins/entity/module/src/index.ts";
import { createEntityRepository, entityRepository } from "../plugins/entity/repository/src/index.ts";
import { createEntityRequirement, entityRequirement } from "../plugins/entity/requirement/src/index.ts";
import { createEntityService, entityService } from "../plugins/entity/service/src/index.ts";
import { createEntitySymbol, entitySymbol } from "../plugins/entity/symbol/src/index.ts";
import { createEntityTable, entityTable } from "../plugins/entity/table/src/index.ts";
import { createEntityUseCase, entityUseCase } from "../plugins/entity/use-case/src/index.ts";
import { schema as moduleSchema } from "../plugins/entity/module/src/schema.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraph, createTestHost } from "./dev-workspace-graph.ts";

const definitions = [
  ["component", entityComponent, createEntityComponent],
  ["database", entityDatabase, createEntityDatabase],
  ["directory", entityDirectory, createEntityDirectory],
  ["file", entityFile, createEntityFile],
  ["milestone", entityMilestone, createEntityMilestone],
  ["module", entityModule, createEntityModule],
  ["repository", entityRepository, createEntityRepository],
  ["requirement", entityRequirement, createEntityRequirement],
  ["service", entityService, createEntityService],
  ["symbol", entitySymbol, createEntitySymbol],
  ["table", entityTable, createEntityTable],
  ["use-case", entityUseCase, createEntityUseCase],
] as const;

function resolveScope(context: OperationContext) {
  return { graphId: context.workspaceId, revision: context.revision, subject: context.principal.id };
}

async function boot(harness = createMemoryGraph(), skip?: string) {
  const enabled = definitions.filter(([prefix]) => prefix !== skip);
  const providers = enabled.map(([prefix, token]) => ({ prefix, owner: prefix, token }));
  const host = createTestHost(
    "coordinator:O4-fixture",
    "wave-one",
    enabled.flatMap(([p]) => [`${p}.read`, `${p}.write`]),
  );
  const plugins = enabled.map(([, , create]) => create({ resolveScope }));
  const kernel = createKernel({
    plugins: [harness.plugin, ...plugins, createOperations({ host, providers })],
    grants: {
      "memory-graph": { read: [], provide: [graph.name] },
      operations: { read: providers.map(({ token }) => token.name), provide: [operations.name] },
      ...Object.fromEntries(
        providers.map(({ prefix, token }) => [
          `system.entity.${prefix}`,
          { read: [graph.name], provide: [token.name] },
        ]),
      ),
    },
  });
  await kernel.start();
  const call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (api) => api.invoke(name, input)) as Promise<T>;
  let request = 0;
  const write = (name: string, input: object) =>
    call<{ outcome: string; value: { entity: { id: string } } }>(name, { requestId: crypto.randomUUID(), ...input });
  const create = async (prefix: string, fields: object) => {
    const result = await write(`${prefix}.create`, fields);
    assert.equal(result.outcome, "committed");
    return result.value.entity.id;
  };
  const link = (prefix: string, relationType: string, fromId: string, toId: string, evidence: string) =>
    call(`${prefix}.relation.link`, { requestId: `link-${String(++request)}`, relationType, fromId, toId, evidence });
  return { kernel, call, create, link, write };
}

type Env = Awaited<ReturnType<typeof boot>>;
interface EdgeView {
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
  readonly updatedBy: string;
  readonly evidence: string | null;
}

async function scopedKeys(env: Env, kind: string, owner: string, fields: object, relation: string, incoming = false) {
  const fieldsForOwner = owner === "database" ? { migrations: "" } : {};
  const first = await env.create(owner, { name: "one", ...fieldsForOwner });
  const second = await env.create(owner, { name: "two", ...fieldsForOwner });
  const one = await env.create(kind, { ...fields, ownerId: first });
  const two = await env.create(kind, { ...fields, ownerId: second });
  assert.notEqual(one, two);
  const view = await env.call<{ incoming: EdgeView[]; outgoing: EdgeView[] }>(`${kind}.get`, { id: one });
  const [edge] = incoming ? view.incoming : view.outgoing;
  assert.deepEqual(
    [edge?.relationType, edge?.fromId, edge?.toId],
    [relation, ...(incoming ? [first, one] : [one, first])],
  );
  await assert.rejects(() => env.create(kind, { ...fields, ownerId: first }), /Operation failed/);
  await assert.rejects(() => env.create(kind, fields), /Operation failed/);
  await assert.rejects(() => env.create(kind, { ...fields, ownerId: two }), /Operation failed/);
}

void it("keys files, tables and C4 components by catalog field and directed owner edge", async () => {
  const env = await boot();
  try {
    await scopedKeys(env, "file", "repository", { path: "src/shared.ts" }, "code.file-repository");
    await scopedKeys(env, "table", "database", { name: "node" }, "code.table-database");
    await scopedKeys(
      env,
      "component",
      "service",
      { title: "Shared", name: "shared", componentKind: "plugin" },
      "container.contains-component",
      true,
    );
  } finally {
    await env.kernel.stop();
  }
});

async function addO4Fixture(env: Env) {
  const repo = await env.create("repository", { name: "madarch" });
  const database = await env.create("database", { name: "graph", migrations: "", ownerId: repo });
  const table = await env.create("table", { name: "node", ownerId: database });
  const directory = await env.create("directory", { path: "src/adapters", ownerId: repo });
  const file = await env.create("file", { path: "src/adapters/authored-import.ts", ownerId: repo });
  const module = await env.create("module", { name: "adapters" });
  const symbol = await env.create("symbol", {
    name: "authoredImportTarget",
    ownerId: file,
    ownerEvidence: "src/adapters/authored-import.ts:29",
  });
  await env.link("module", "code.module-folder", module, directory, "Fixture boundary: src/adapters");
  await env.link("directory", "code.contains", directory, file, "src/adapters/authored-import.ts");
  await env.link("symbol", "code.reads-table", symbol, table, "src/adapters/authored-import.ts:34");
  const wd = await env.create("directory", { path: "fixture/writer", ownerId: repo });
  const wf = await env.create("file", { path: "fixture/writer/write.ts", ownerId: repo });
  const wm = await env.create("module", { name: "fixture-writer" });
  await env.link("module", "code.module-folder", wm, wd, "Synthetic writer");
  await env.link("directory", "code.contains", wd, wf, "Synthetic writer");
  await env.link("file", "code.writes-table", wf, table, "Synthetic write-only control");
  return table;
}

async function expectReaders(env: Env, id: string) {
  const result = await env.call<{ items: { module: { name: string }; witnesses: { edges: EdgeView[] }[] }[] }>(
    "table.readers",
    { id },
  );
  assert.deepEqual(
    result.items.map(({ module }) => module.name),
    ["adapters"],
  );
  const edges = result.items[0]?.witnesses[0]?.edges ?? [];
  assert.deepEqual(
    edges.map((edge) => edge.relationType),
    ["code.module-folder", "code.contains", "code.symbol-file", "code.reads-table"],
  );
  assert.ok(edges.every((edge) => edge.updatedBy === "coordinator:O4-fixture" && edge.evidence));
  assert.equal(edges.at(-1)?.evidence, "src/adapters/authored-import.ts:34");
}

void it("answers O4 with authored evidence and keeps stored links after disabling the symbol plugin", async () => {
  const harness = createMemoryGraph();
  const first = await boot(harness);
  let table: string;
  try {
    table = await addO4Fixture(first);
    await expectReaders(first, table);
  } finally {
    await first.kernel.stop();
  }
  const second = await boot(harness, "symbol");
  try {
    const names = await second.kernel.use(operations, (api) => api.list());
    assert.equal(
      names.some((name) => name.startsWith("symbol.")),
      false,
    );
    assert.ok(names.includes("file.get") && names.includes("milestone.create"));
    await expectReaders(second, table);
  } finally {
    await second.kernel.stop();
  }
});

void it("loads declarative types once and rejects duplicate catalog identifiers and aliases", () => {
  assert.equal(loadEntitySchemas([moduleSchema])[0]?.token.name, "entity.module.v1");
  assert.throws(() => loadEntitySchemas([moduleSchema, { ...moduleSchema, prefix: "other" }]), /Duplicate/);
  assert.throws(() => loadEntitySchemas([moduleSchema, { ...moduleSchema, catalogId: "other" }]), /Duplicate/);
});
