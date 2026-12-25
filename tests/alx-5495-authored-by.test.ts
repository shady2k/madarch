import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { entityExtensions } from "../packages/entity-runtime/src/index.ts";
import { createContractValidator } from "../plugins/platform/contract-validator/src/index.ts";
import type { Plugin } from "../packages/plugin-api/src/index.ts";
import { graph, graphStorage, GRAPH_EVENTS } from "../packages/contracts/graph/src/index.ts";
import { operations, type Operations } from "../packages/contracts/operations/src/index.ts";
import { createKernel } from "../packages/kernel/src/bootstrap.ts";
import { createGraph } from "../plugins/data/graph/src/index.ts";
import { createEntityAccount, entityAccount } from "../plugins/entity/account/src/index.ts";
import { createEntityCommit, entityCommit } from "../plugins/entity/commit/src/index.ts";
import { createEntityPerson, entityPerson } from "../plugins/entity/person/src/index.ts";
import { createOperations } from "../plugins/platform/operations/src/index.ts";
import { createMemoryGraphStorage } from "../plugins/storage/graph-memory/src/index.ts";
import { createTestHost } from "./dev-workspace-graph.ts";

type Call = <T>(name: string, input: unknown) => Promise<T>;
type Grant = { read: Plugin["manifest"]["provides"]; provide: Plugin["manifest"]["provides"] };
type EntityResponse = { outcome: string; value?: { entity: { id: string } } };
type LinkResponse = { outcome: string; value?: { unchanged?: boolean; relation?: { active: boolean } } };
type Seed = { accountId: string; commitId: string; personId: string };

const ENTITIES = [
  ["account", entityAccount, createEntityAccount],
  ["commit", entityCommit, createEntityCommit],
  ["person", entityPerson, createEntityPerson],
] as const;
const PERMS = ENTITIES.flatMap(([prefix]) => [`${prefix}.read`, `${prefix}.write`]);
const resolveScope = (context: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: context.workspaceId,
  subject: context.principal.id,
  revision: context.revision,
});

async function boot() {
  const host = createTestHost("alice", "graph-alx5495", PERMS);
  const entityPlugins = ENTITIES.map(([, , create]) => create({ resolveScope }));
  const grants: Array<readonly [string, Grant]> = [
    ["graph-storage-memory", { read: [], provide: [graphStorage] }],
    ["system.graph", { read: [graphStorage], provide: [{ ...graph, extensions: GRAPH_EVENTS }] }],
    ...entityPlugins.map(({ manifest }) => [manifest.id, { read: [graph], provide: manifest.provides }] as const),
    ["operations", { read: ENTITIES.map(([, token]) => token), provide: [operations] }],
  ];
  const kernel = createKernel({
    plugins: [
      createMemoryGraphStorage(),
      createGraph(),
      ...entityPlugins,
      createOperations({
        validator: createContractValidator(),
        host,
        providers: ENTITIES.map(([prefix, token]) => ({ token, owner: prefix, prefix })),
      }),
    ],
    grants: Object.fromEntries(grants),
    inspectExtensions: ({ name }) => (name.startsWith("entity.") ? entityExtensions : undefined),
  });
  await kernel.start();
  const call: Call = <T>(name: string, input: unknown) =>
    kernel.use(operations, (ops: Operations) => ops.invoke(name, input)) as Promise<T>;
  return { kernel, call };
}

async function create(call: Call, prefix: string, body: Record<string, unknown>): Promise<string> {
  const response = await call<EntityResponse>(`${prefix}.create`, { requestId: `create-${prefix}`, ...body });
  expect(response.outcome).toBe("committed");
  if (!response.value) throw new Error(`Missing ${prefix} create value`);
  return response.value.entity.id;
}

async function seed(call: Call): Promise<Seed> {
  const accountId = await create(call, "account", { uid: "alice", name: "Alice", kind: "user" });
  const commitId = await create(call, "commit", { hash: "aaaa1111", commitSubject: "Initial" });
  const personId = await create(call, "person", { uid: "alice-person", name: "Alice" });
  return { accountId, commitId, personId };
}

function link(call: Call, prefix: string, fromId: string, toId: string, requestId: string): Promise<LinkResponse> {
  return call<LinkResponse>(`${prefix}.relation.link`, {
    requestId,
    relationType: "authoredBy",
    fromId,
    toId,
  });
}

function linkBatch(call: Call, prefix: string, fromId: string, toId: string, requestId: string): Promise<LinkResponse> {
  return call<LinkResponse>(`${prefix}.relation.link-batch`, {
    requestId,
    items: [{ relationType: "authoredBy", fromId, toId }],
    progress: { runId: `run-${requestId}`, producerId: "test", processed: 1, total: 1 },
  });
}

test("ALX-5495 both providers reject wrong target and source types for authoredBy", async () => {
  const { kernel, call } = await boot();
  try {
    const entity = await seed(call);
    await assert.rejects(link(call, "commit", entity.commitId, entity.personId, "target-1"), /Operation failed/);
    await assert.rejects(link(call, "account", entity.commitId, entity.personId, "target-2"), /Operation failed/);
    await assert.rejects(link(call, "account", entity.personId, entity.accountId, "source-1"), /Operation failed/);
    await assert.rejects(link(call, "commit", entity.personId, entity.accountId, "source-2"), /Operation failed/);
  } finally {
    await kernel.stop();
  }
});

test("ALX-5495 both providers and batches reject wrong types while commit to account passes", async () => {
  const { kernel, call } = await boot();
  try {
    const entity = await seed(call);
    const badCommitBatch = await linkBatch(call, "commit", entity.commitId, entity.personId, "batch-target");
    expect(badCommitBatch.outcome).not.toBe("committed");
    const badAccountBatch = await linkBatch(call, "account", entity.personId, entity.accountId, "batch-source");
    expect(badAccountBatch.outcome).not.toBe("committed");

    const linked = await link(call, "commit", entity.commitId, entity.accountId, "ok-commit");
    expect(linked.outcome).toBe("committed");
    const duplicate = await link(call, "account", entity.commitId, entity.accountId, "ok-account");
    expect(duplicate.outcome).toBe("committed");
    expect(duplicate.value?.unchanged).toBe(true);

    const detail = await call<{ outgoing: Array<{ relationType: string; toId: string }> }>("commit.get", {
      id: entity.commitId,
    });
    expect(detail.outgoing.some((e) => e.relationType === "authoredBy" && e.toId === entity.accountId)).toBe(true);
  } finally {
    await kernel.stop();
  }
});

test("ALX-5495 batch accepts a valid commit to account link", async () => {
  const { kernel, call } = await boot();
  try {
    const entity = await seed(call);
    const result = await linkBatch(call, "commit", entity.commitId, entity.accountId, "ok-batch");
    expect(result.outcome).toBe("committed");
  } finally {
    await kernel.stop();
  }
});
